# Pane-buffer fixtures

Byte-faithful captures of real pane buffers as returned by the bridge
(`GET /api/pane/:id?lines=N`, i.e. Herdr `pane.read` with `format:"ansi"`). They contain **real
ESC bytes** (SGR styling only — Herdr's contract) and are the ground truth for the block-renderer
grammars (tracker M1): line splitting, chrome detection, prompt-select extraction, and the
Claude Code transcript grammar are all developed and tested against these files.

Capture a new one on the deployment host with:

```sh
scripts/capture-fixture.sh <paneId> <name> [lines]   # paneIds: /api/snapshot
```

**⚠ This repo is public.** Pane buffers are real terminal output. Review every capture
(`less -R <file>`) for private content before `git add` — prefer generating states in a sandbox
pane over capturing real work sessions.

## OmO 5.1.30 corpus (captured 2026-10-12, Herdr 0.9.3)

`pi--omo-v5130-*.txt` comes from a disposable 113-column Herdr pane running OmO
5.1.30 (Senpi 2026.10.11), which Herdr identifies as `pi`. Captured with
`herdr pane read --source visible --format ansi --raw`, cut to the first rule of
the question/editor frame. SGR bytes and row padding are preserved; transport
CRLF is normalized to LF. No secrets were present. The discarded transcript
contained sandbox prompts and local task-board text, not parser evidence.
This cohort is OmO's built-in question UI, not stock pi's optional question extensions.

| Fixture suffix | State |
| --- | --- |
| `single-described` | One unanswered single-select, descriptions and Red pointed; lifts, a tap sends the digit |
| `single-described-moved` | Same question after Down, Green pointed |
| `single-other-focused` | Unnumbered Other row pointed; raw, Escape card |
| `answer-editor` | Other editor open, `> ` input and changed footer; raw-only |
| `multi` | Multi-select's toggle footer; raw-only |
| `idle` | Empty rule/`❯`/rule composer with three styled status rows |
| `draft` | Literal `collie composer draft probe` typed without submission |

`pi--v0851-idle.txt` and `pi--v0851-draft.txt` are stock pi 0.85.1, same date, a disposable
225-column pane in `/tmp/stock-pi-cwd` with no login: the empty editor and the literal draft
`collie stock pi draft probe`. They pin that stock pi's editor still reads as a composer.

Keystroke probes, and what each pi screen reads as: [`pi/ASK_NOTES.md`](../../lib/harness/pi/ASK_NOTES.md).

## OmO 5.1.30 default install, pickers and side panel (captured 2026-10-12, Herdr 0.9.3, issues 416 and 412)

OmO 5.1.30 (Senpi 2026.10.11) as installed, with no extension of its own, and stock pi 1.1.0, in an
isolated Herdr session with its own bridge, read through `GET /api/pane/:id?lines=60` as the phone
reads it. Model `anthropic/claude-haiku-4.5` on OpenRouter, thinking off. Three pane shapes: 113
columns; 125 columns in fullscreen mode (`--tui-mode fullscreen`) split down to 18 rows, so OmO's
side panel runs beside the editor; and 125 by 40 rows. `panel-phantom` comes from the same 18-row
pane with a lab extension that adds a coloured `│ Board 3` status segment, as the #416 reporter's
setup does. The OmO files use LF line ends, the pi 1.1.0 files CRLF as read.

The 113-column files are cut to the first rule of the frame (the banner's first row for
`question-banner`); the 18-row files are whole screens; `panel-picker-tree` starts at the picker's
header rule. Privacy: the lab's working directory was replaced with
`/home/demo/sandbox/collie-pi-labs/omo-lab/work`, a path of the same length, and every `…`-shortened
copy of it with the same characters, so rule widths and the panel's column are unchanged. No user,
host, key or token remains; `/tmp/pi110-lab/work` is the stock pi sandbox.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--omo-v5130-plain-idle.txt` | Empty editor; the last status row, OmO's badge and memory, has no colour | composer |
| `pi--omo-v5130-plain-draft.txt` | `hello collie draft` typed | composer, draft read back |
| `pi--omo-v5130-plain-running.txt` | A turn running, `── • Working …` on the top rule | composer |
| `pi--omo-v5130-slash-model.txt` | `/model` typed: three completion rows, `  → model` then four-space rows | composer, bound |
| `pi--omo-v5130-slash-compact.txt` | `/compact` typed: one completion row | composer, bound |
| `pi--omo-v5130-picker-model.txt` | `/model` picker, hint row `enter select ctrl+s select as default ctrl+f favorite` | Escape card |
| `pi--omo-v5130-picker-tree.txt` | `/tree` picker, hints over an inner rule | Escape card |
| `pi--omo-v5130-picker-resume.txt` | `/resume` picker, `tab scope · …` and `ctrl+s sort · …` | Escape card |
| `pi--omo-v5130-plain-question.txt` | OmO's ask, one question, Red and Green | digit |
| `pi--omo-v5130-question-banner.txt` | `? Question pending …` banner over a ready editor | composer (a send answers the question, see ASK_NOTES) |
| `pi--omo-v5130-panel-idle.txt` | 18 rows, the panel still above the editor | composer, bound |
| `pi--omo-v5130-panel-draft.txt` | The panel beside the editor, a rule running into `MEMORY` | composer, cropped, unbound |
| `pi--omo-v5130-panel-running.txt` | The running turn's labelled rule running into the panel | composer, cropped, unbound |
| `pi--omo-v5130-panel-slash-model.txt` | `/model` typed beside the panel | composer, cropped, unbound |
| `pi--omo-v5130-panel-phantom.txt` | Clean rules, the panel's path beside an empty `❯` | composer, cropped, no draft |
| `pi--omo-v5130-panel-question.txt` | OmO's ask beside the panel | lifts, a tap sends the digit, bound to columns 0 to 91 |
| `pi--omo-v5130-panel-picker-tree.txt` | 40 rows, `/tree` with the panel beside its header | Escape card |
| `pi--v110-stock-picker-resume.txt` | Stock pi 1.1.0 `/resume` picker | Escape card |
| `pi--v110-stock-picker-tree.txt` | Stock pi 1.1.0 `/tree` picker | Escape card |
| `pi--trust-prompt.txt` | pi 1.2.0 started in an untrusted folder holding a project skill: `Trust project folder?`, the folder, the explanation, five unnumbered options with `→` on Trust (the parent folder wrapped under its option) and `↑↓ navigate  enter select  escape/ctrl+c cancel`, between two rules. Read with a throwaway `PI_CODING_AGENT_DIR`; both paths became one invented sandbox path of the same length, split where the real one wrapped | lifts (pi/trust.ts), a walked trust card plus Cancel (Escape) |
| `pi--trust-prompt-moved.txt` | The same prompt after one Down: `→` on Trust parent folder. Its walk pair | lifts |

### Derived, not captured: a dialog taller than the pane (2026-10-15)

Three files are CUT from the captures above, not captured. On a short pane OmO's fullscreen mode
draws a dialog from the top down, so its bottom rule and status rows fall off the screen (probed live
2026-10-12 at 18 and 20 rows, not saved). Each file keeps the first rows of a whole capture, bytes
unchanged, and drops the rest, the way a shorter pane shows the same screen. What proves the modal
there is in `pi/ASK_NOTES.md`, "A dialog taller than the pane".

| Fixture | Cut from | Rows kept | Reads as |
| --- | --- | --- | --- |
| `pi--omo-v5130-panel-question-cut.txt` | `pi--omo-v5130-panel-question.txt` | 15: through the footer and the blank row under it | lifts, a tap sends the digit, bound to columns 0 to 91 |
| `pi--omo-v5130-panel-question-cut-footer.txt` | `pi--omo-v5130-panel-question.txt` | 12: through the free-text row, no trailer, no footer | Escape card |
| `pi--omo-v5130-panel-picker-tree-cut.txt` | `pi--omo-v5130-panel-picker-tree.txt` | 18: the header, the inner rule and twelve list rows | Escape card |

## pi 1.1.0 corpus, PR 397 (captured 2026-10-10 by @raffaelenatale, pi 1.1.0 with a pi question extension, Linux sandbox panes)

Byte-faithful `format:ansi` captures of **pi 1.1.0** with a pi question extension loaded (the
contributor's own, not published; it looks like a modified copy of pi's stock `questionnaire` example),
captured through an isolated second Collie bridge instance running on port 8788
(`COLLIE_PORT=8788 COLLIE_STATE_DIR=<mktemp> HERDR_PLUGIN_CONFIG_DIR=<mktemp> COLLIE_INSTANCE=test COLLIE_SKIP_SERVE=1 bun run bridge/index.ts`).
Pane buffers were captured through the bridge's `GET /api/pane/:id?lines=300` API (bearer authenticated with the
bridge's `local-secret`) via `curl` and `bun` for JSON extraction, identical to `scripts/capture-fixture.sh`.
Keypresses and prompts were driven strictly in dedicated sandbox panes.

Privacy: the raw 300-row captures carried the shell prompt (user@host), launch commands with home paths,
the operator's skill/extension inventory, extension warnings with home paths and the package-update box.
Each file is therefore **cut to the tail**: it starts at the final frame (the composer's top rule, the
dialog's top rule, the `/model` selector's top rule, or the last user message for `working`), whole rows
only, and those kept rows parse to the same styled segments as in the full capture. In the kept rows, three
strings were replaced with neutral text, ANSI styling unchanged: the private provider profile name
(powerbar footer and `/model` list) became `proxy-1` and the proxy's abbreviation in the model description
became `API`, both at the same width; the default footer's working directory became `~/projects/pi-demo`,
on a left-aligned row with no padding after it. No user, host, home path, handle, private package name, key
or token remains; a grep for those strings finds nothing.

The Pi composer is framed by horizontal rule rows (`────`, U+2500) above and below the draft row(s),
with a status/footer at the tail: either the operator's custom powerbar 1-row footer or the built-in 2-row
footer (`~/... (main)` and `0.0%/0 (auto)`). The pi question dialogs replace
the composer at the buffer tail with an accent-rule frame, question title, option rows, and a key-hint footer
(`↑↓ navigate • Enter to select • Tab to add note • type a number or an answer • Esc to cancel`). Multi-select
dialogs feature checkboxes (`[ ]` / `[x]`), and questionnaire dialogs feature a tab bar (`▢` open, `▣` answered,
`✓ Review`, or compact `▢ 1 ▢ 2 ...` when width is constrained). Free-answer editing opens an inline Editor
with footer `Enter to submit • Esc to go back`.

| Fixture | State / what's in it | Herdr status |
| --- | --- | --- |
| `pi--v110-idle.txt` | Idle composer with powerbar operator footer and horizontal rule borders | `idle` |
| `pi--v110-idle-default-footer.txt` | Idle composer launched with `pi --no-extensions -e <question-extension>`, showing Pi's default 2-row footer | `idle` |
| `pi--v110-draft.txt` | Single-line draft (`Add unit tests for the parser`) inside the composer frame | `idle` |
| `pi--v110-draft-multiline.txt` | Two-line draft separated by a newline inside the composer frame | `idle` |
| `pi--v110-slash-palette.txt` | Slash command palette popup open above the composer after typing `/` | `idle` |
| `pi--v110-working.txt` | Model turn active, showing `⠸ Working` spinner above composer rule | `working` |
| `pi--v110-narrow-idle.txt` | Idle composer in a narrow (~50 columns) terminal viewport | `idle` |
| `pi--v110-core-selector.txt` | Pi core modal selector (`/model`) with key hints `Enter to select · Ctrl+S to set as default · Escape/Ctrl+C to cancel` | `blocked` |
| `pi--v110-single.txt` | Standalone single-select question dialog, 4 options plus `5. Type something.`, pointer on option 1 | `blocked` |
| `pi--v110-single-desc.txt` | Single-select question dialog with multi-line option descriptions, pointer on option 1 | `blocked` |
| `pi--v110-single-moved.txt` | Single-select question dialog with pointer moved to option 2 (`> 2. SQLite`) | `blocked` |
| `pi--v110-single-editor-open.txt` | Single-select dialog with free-answer editor open, footer `Enter to submit • Esc to go back` | `blocked` |
| `pi--v110-single-narrow.txt` | Single-select question dialog rendered in a ~50-column terminal | `blocked` |
| `pi--v110-multi.txt` | Standalone multi-select dialog (`multiple: true`), checkboxes `> [ ] 1. ESLint`, footer `Space to tick • Enter to confirm` | `blocked` |
| `pi--v110-multi-ticked.txt` | Multi-select dialog with option 1 ticked (`> [x] 1. ESLint`) | `blocked` |
| `pi--v110-multi-moved.txt` | Multi-select dialog with option 1 ticked and pointer moved to option 2 (`> [ ] 2. Prettier`) | `blocked` |
| `pi--v110-multi-pointer-other.txt` | Multi-select dialog with pointer on `> 5. Type something.` | `blocked` |
| `pi--v110-multi-editor-open.txt` | Multi-select dialog with free-answer editor open on `5. Type something. ✎` | `blocked` |
| `pi--v110-tabs-single.txt` | Questionnaire on single-choice tab `Auth`, tab bar `← ▢ Auth ▢ Features ▢ Deploy ✓ Review →`, pointer on option 1 | `blocked` |
| `pi--v110-tabs-single-recorded.txt` | Questionnaire on tab `Auth` after recording answer, showing `1. OAuth 2.0 / OIDC ✓` and tab bar `▣ Auth` | `blocked` |
| `pi--v110-tabs-multi.txt` | Questionnaire on multi-choice tab `Features`, checkboxes `> [ ] 1. Audit logs`, tab bar `▣ Auth ▢ Features ▢ Deploy` | `blocked` |
| `pi--v110-tabs-compact.txt` | Questionnaire with compact numeric tab bar (`← ▢ 1 ▢ 2 ... ✓ →`) due to constrained width | `blocked` |
| `pi--v110-tabs-editor-open.txt` | Questionnaire tab page with free-answer editor open, footer `Enter to submit • Esc to go back` | `blocked` |
| `pi--v110-review-incomplete.txt` | Questionnaire on `Review` tab with incomplete answers, showing `Unanswered: Features, Deploy` and footer `Enter goes to the first unanswered` | `blocked` |
| `pi--v110-review-complete.txt` | Questionnaire on `Review` tab with all tabs answered, showing `✓ All answered — Enter to submit` and footer `Enter submit` | `blocked` |

## Stock pi 0.87.1 and 1.1.0 question corpus (captured 2026-10-12, Herdr 0.9.3, throwaway Herdr session)

Stock pi with pi's own example extensions, `examples/extensions/question.ts` or `questionnaire.ts`
(`pi -e <path>`), in a disposable `/tmp` project, run in the harness canary's own Herdr session. pi
0.87.1 is the installed `pi`; 1.1.0 ran from its npm package. The model (`google/gemini-3.5-flash-lite`
on OpenRouter, thinking off) was asked to call the tool with fixed arguments, so every dialog is the
tool's own, opened by a real model turn. Read through the bridge's `readPane`, the way the phone reads
it, at 120 columns, and at 50 for the `narrow` files. The 1.1.0 files are cut to their last 40 rows,
whole rows only, after a check that the kept rows parse the same as in the full read; the cut drops
pi's changelog. CRLF line ends as read. No key, user, host or home path is in any file; the only
path is `/tmp/pi-cap-cwd`.

`<v>` is `v0871` or `v110`. The idle and draft files of 1.1.0 are `pi--v110-stock-*`, so they do not
collide with the PR 397 corpus above.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v0871-idle.txt`, `pi--v110-stock-idle.txt` | Empty editor, two status rows | composer |
| `pi--v0871-draft.txt`, `pi--v110-stock-draft.txt` | `collie stock pi draft probe` typed, not sent | composer, draft read back |
| `pi--v0871-narrow-idle.txt`, `pi--v110-stock-narrow-idle.txt` | Empty editor at 50 columns | composer |
| `pi--<v>-question-single.txt` | `question`: three options with descriptions, `4. Type something.`, `>` on 1 | walk |
| `pi--<v>-question-single-moved.txt` | Same after Down, `>` on 2 | walk, pair |
| `pi--<v>-question-plain.txt`, `-plain-moved.txt` | Three options with no descriptions, `>` on 1, then on 3 | walk, pair |
| `pi--<v>-question-narrow.txt`, `-narrow-moved.txt` | The described question at 50 columns, `>` on 1, then on 2 | walk, pair |
| `pi--<v>-question-other-focused.txt` | `>` on `4. Type something.` | raw, Escape card |
| `pi--<v>-question-answer-editor.txt` | Enter on that row: `Your answer:`, an indented editor, `Enter to submit • Esc to go back` | raw, Escape card |
| `pi--<v>-question-answer-editor-typed.txt` | Same, with `teal` typed | raw, Escape card |
| `pi--<v>-question-answered.txt` | After Enter on an option: the tool result and the empty editor | composer |
| `pi--<v>-questionnaire-single.txt`, `-single-moved.txt` | `questionnaire`, one question, no tab strip, `>` on 1, then on 2 | walk, pair |
| `pi--<v>-questionnaire-tabs.txt`, `-tabs-moved.txt` | Two questions: the `Color` tab, `>` on 1, then on 2 | walk, captioned, pair |
| `pi--<v>-questionnaire-tabs-second.txt`, `-tabs-second-moved.txt` | The `Size` tab after Tab, `>` on 1, then on 2 | walk, captioned, pair |
| `pi--<v>-questionnaire-tabs-answered.txt` | Back on `Color` with both questions answered (`■ Color   ■ Size`) | walk, captioned |
| `pi--<v>-questionnaire-submit-incomplete.txt` | The `Submit` tab with `Unanswered: Size` | raw, Escape card |
| `pi--<v>-questionnaire-submit-ready.txt` | The `Submit` tab with both answers and `Press Enter to submit` | wizard review |
| `pi--<v>-questionnaire-answer-editor.txt` | The free-text editor of a tab page | raw, Escape card |

What each footer means, and the source lines behind it: [`pi/ASK_NOTES.md`](../../lib/harness/pi/ASK_NOTES.md).

## Stock pi 1.2.0 editor padding (issue 442, captured 2026-10-14, Herdr 0.9.4)

pi's `editorPaddingX` setting (pi-tui `components/editor.js`) pads every editor row it draws, the draft
rows and the slash palette rows, with that many spaces on each side. These are real reads of stock pi
1.2.0 (model `moonshotai/kimi-k2.6`) in a throwaway Herdr pane at 119 columns, through the socket's
`pane.read` with `source:"recent"` and `format:"ansi"`, the way the bridge reads a pane. CRLF line ends
and the trailing padding spaces are as read. Each file is cut to the final frame: it starts at the
editor's top rule, so the welcome banner above is gone. The footer is pi 1.2.0's two rows, the cwd row
(`/tmp/collie-pi-padding-probe/work`) and the stats row. No key, user, host or home path is in any file.

| Fixture | State | Padding | Reads as |
| --- | --- | --- | --- |
| `pi--v120-idle-padded.txt` | Empty editor, the cursor cell after the padding | 1 | composer |
| `pi--v120-draft-padded.txt` | `hello from the probe` typed, not sent | 1 | composer, draft read back |
| `pi--v120-draft-padded-multiline.txt` | `line one` and `line two` on two rows | 2 | composer, draft read back |
| `pi--v120-slash-palette-padded.txt` | `/` typed: the palette of six rows under the bottom rule | 1 | composer with palette, draft `/` |
| `pi--v120-draft-unpadded.txt` | `hello from the probe` typed | 0 | composer, the control |
| `pi--v120-settings-padded2.txt` | `/settings`, main list: a `> ` search row, `→ Auto-compact` option rows, a `(1/34)` counter, the hint `Type to search · Enter/Space to change · Esc to cancel` | 2 | raw modal, holds the send (`listDialogHint`) |
| `pi--v120-scoped-models-padded2.txt` | `/scoped-models`: the `Model Configuration` title, a `> ` search row, `✓` model rows, a `(1/393)` counter, the hint `Enter toggle · Ctrl+A all · ... · all enabled` | 2 | raw modal, holds the send (`listDialogHint`) |

The last two are real pi 1.2.0 captures too (Herdr 0.9.4, padding 2, the dialog named in the table), cut
to the top rule like the rest. Before 1.21.3 both read as a ready composer; their search row looks like
an editor. They are unread dialogs: nothing on the phone answers them.

## pi and OmO with NO_COLOR=1 (captured 2026-10-15, Herdr 0.9.4, the tap rig)

Stock pi 0.87.1 (with pi's `examples/extensions/question.ts`) and OmO 5.1.30, each started with
`NO_COLOR=1` in its environment, in the isolated tap rig (`experiments/collie-rig/`: its own Herdr
session and bridge), read through `GET /api/pane/:id?lines=60` the way the phone reads it, at 120
columns. Models on OpenRouter: `google/gemini-3.5-flash-lite` for pi and `anthropic/claude-haiku-4.5`
for OmO, each asked to call its question tool with fixed arguments. `/proc/<pid>/environ` showed
`NO_COLOR=1` in both processes, and **both painted every row as before**: 24-bit colours on the
rules, the status rows, the footer and the options. Neither honours the variable, so there is no
monochrome pi screen to capture. Each file is cut to the final frame, from the frame's top rule;
CRLF line ends as read. The only paths are the lab folders `/tmp/pi-nocolor-cwd` and
`/tmp/omo-nocolor-cwd`; no key, user, host or home path is in any file.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v0871-nocolor-draft.txt` | `collie stock pi draft probe` typed, not sent | composer, draft read back |
| `pi--v0871-nocolor-question.txt` | `question`: Red, Green, Blue, `4. Type something.`, `>` on 1 | walk |
| `pi--omo-v5130-nocolor-idle.txt` | Empty `❯` editor, status rows | composer |
| `pi--omo-v5130-nocolor-question.txt` | OmO's ask, one question, Red and Green | digit |
## gentle-pi `ask_user_choice` on pi 1.3.0 (issue 455, captured 2026-10-16, Herdr 0.9.5)

gentle-pi 4.2.0's `ask_user_choice` on pi 1.3.0 under Gentle Shell, which replaces pi's footer, so
nothing stands under the dialog's bottom rule. A 200-column Herdr pane, read with `herdr pane read
--source visible --format ansi` and cut to the dialog's top rule. CRLF line ends and the trailing
padding are as read. The question and options are a probe (`Pick a color for the Collie probe`); no
user, host or path is in either file.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-gentle-choice.txt` | Three unnumbered options with descriptions, ` → Red` pointed | walk |
| `pi--v130-gentle-choice-moved.txt` | The same dialog after `herdr pane send-keys <pane> Down`, ` → Green` | walk (the pair in `walk-pairs.ts`) |
| `pi--v130-gentle-review-consent.txt` | gentle-pi 4.2.0 on pi 1.3.0, the review-consent screen: NO rule frame and no editor or status row, a bold title, two prose rows, three numbered options with `→` at column 0 on option 1, an `Effect:` paragraph, and `↑↓ choose · Enter confirm · Esc cancel · D details` as the screen's last row | walk |
| `pi--v130-gentle-review-consent-moved.txt` | The same screen after `herdr pane send-keys <pane> Down`: `→` on option 2, and the `Effect:` paragraph describes option 2 | walk (the pair in `walk-pairs.ts`) |
| `pi--v150-gentle-review-consent--w119.txt` | gentle-pi 4.6.0 on pi 1.5.0 (issue 712, reporter's capture): the same screen, the `Effect:` paragraph wrapped with an 8-space hanging indent, and the git and context status row straight under the footer | walk |
| `pi--v150-gentle-review-consent-moved--w119.txt` | **Derived**: the capture above with `→` on option 2 (the `Effect:` text is not re-captured; the note rows are blanked in the core signature) | walk (the pair in `walk-pairs.ts`) |
| `pi--v150-gentle-review-consent-fullscreen--w129.txt`, `-fullscreen--w198.txt` | Gentle Shell fullscreen: one blank row under the footer, then a right-aligned `branch │ mode … ctx … $` row | walk |
| `pi--v150-gentle-review-consent-regular--w69.txt` | Gentle Shell regular mode: a `✿ gentle shell ⟡ …` row under the footer, and an indented widget row straight over the title. The reporter's user name is cut to `someuse` | walk |
| `pi--v150-gentle-review-consent-rail-tall--w198.txt` | Gentle Shell's side rail over the top rows, the dialog under it, no status row | walk |
| `pi--v150-gentle-review-consent-rail-beside--w198.txt` | The dialog's rows beside the rail's boxes: pi's content 136 columns wide, columns 136 and 137 blank, the boxes in columns 138 to 196 with their edges in one grey, the footer row under the rail | walk, from the rows cut at column 136, bound to columns 0 to 136 (issue 710, `pi/rail.ts`) |

### Gentle Shell's side rail beside pi's dialogs (issues 710, 778, 779, derived 2026-11-26)

**Derived**, not captured: no capture of a framed dialog beside the rail was posted. Each file is 198
columns and 26 rows, LF line ends, no trailing newline, written with neutral text of our own. The rail
copies the structure of `pi--v150-gentle-review-consent-rail-beside--w198.txt`: a tab row from column
138 on row 0, then a `╶───╴` header and three stacked boxes `┌───┐`, `│ … │`, `└───┘` on rows 1 to 24,
59 columns wide in columns 138 to 196, edges in `38;2;149;149;149`, column 197 a space. pi's content
stands in the first 136 columns, padded to column 138; a framed dialog's rules are 136 columns, as
issue 710 measured them at 198x26, and the rail's row on its top rule reads `─` x 136, two spaces,
`│ … │`. The `norail` files are the same left rows with nothing in the rail's columns.
`pi--v130-gentle-review-consent-moved.txt` (gentle-pi 4.2.0, 199 columns) holds a rail too: one Todos
box in columns 139 to 198, so W is 137 there; the dialog stands under it and reads as before.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v150-gentle-rail-choice--w198.txt` | An `ask_user_choice` shape (` → Grid`, `   List`, `   Stack`, each with a description row), framed, the rail beside its top rule and every row to the hint row | walk, bound to columns 0 to 136 |
| `pi--v150-gentle-rail-confirm--w198.txt` | pi's own `ctx.ui.confirm` shape (` → Yes`, `   No`, `↑↓ navigate  enter select  escape/ctrl+c cancel`), framed, the rail beside it | walk, bound to columns 0 to 136 |
| `pi--v150-gentle-rail-review-consent--w198.txt` | The review consent, no frame, the rail beside every row but the footer | walk, bound to columns 0 to 136 |
| `pi--v150-gentle-rail-choice-moved--w198.txt`, `-rail-confirm-moved--w198.txt`, `-rail-review-consent-moved--w198.txt` | The three dialogs beside the rail with the pointer on option 2 (the consent's `Effect:` text is not changed) | walk (the pairs in `walk-pairs.ts`) |
| `pi--v150-gentle-norail-choice--w198.txt`, `-norail-confirm--w198.txt`, `-norail-review-consent--w198.txt` | The same three dialogs with no rail | walk, whole rows, the same options and signature |
| `pi--v150-gentle-rail-no-dialog--w198.txt` | The rail beside prose that quotes numbered rows and a key hint, no dialog | raw, no modal |
| `pi--v150-gentle-rail-choice-cut--w198.txt` | The choice dialog with its marked row running into the rail's columns, the rail over its end | raw: the band is not proven, the screen reads as it is |

## gentle-pi soft-wrapped draft on pi 1.3.0 (issue 553, captured 2026-10-21, Herdr 0.9.5)

pi 1.3.0 with gentle-pi 4.3.0, which replaces pi's footer, so nothing stands under the editor's bottom
rule. A 201-column Herdr pane in a scratch directory, `/tmp/collie-pi-wrap-probe`, read with
`herdr pane read <pane> --source visible --format ansi --raw`. A long English probe draft is typed and
Enter is not pressed: it wraps over five rows, `❯ ` on the prompt row and the continuation rows indented
two columns, with the right-aligned `claude-opus-5-5 · high` label two rows over the top rule. The `❯`
and the aligned rows read as a pointed list between two rules, so the frame was dropped and Send
stopped at "Enter was not pressed". CRLF line ends and the trailing padding are as read. No user or host
is in the file; the only path is the scratch directory's name in gentle-pi's header row.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-gentle-draft-wrapped.txt` | A five-row soft-wrapped draft, not sent | composer, draft read back, no modal |

## Stock pi 1.3.0 with an extension's own footer (issue 485, captured 2026-10-17, Herdr 0.9.5)

Stock pi 1.3.0 (`@earendil-works/pi-coding-agent`, no model, a scratch `PI_CODING_AGENT_DIR`) run with
the example pi ships, `examples/extensions/custom-footer.ts`, turned on with `/footer`. The extension
replaces pi's footer (`ctx.ui.setFooter`) with one dim row, `↑0 ↓0 $0.000` and the model id, so the row
under the editor is not pi's cwd row. Collie 1.22.0 to 1.22.4 refused every send to such a pane ("could
not find the input box"); the profile's `idle.frame.underPainted` takes the painted row, as a footer
only: straight under the editor and one short run to the screen's end. Read with
`herdr pane read --source recent --format ansi` and cut to the editor's top rule. CRLF line ends and the
trailing padding are as read. No user, host or path is in either file.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-custom-footer-idle.txt` | Empty editor, the cursor cell, the extension's footer | composer, empty |
| `pi--v130-custom-footer-draft.txt` | `hello from the probe` typed, not sent | composer, draft read back |

## pi 1.3.0 under pi-powerline-footer's editor (issue 544, reported 2026-10-20, Herdr 0.9.5)

**Sanitized**, from the reporter's own capture attached to issue 544 (`herdr pane read --source recent
--lines 200 --format ansi`, 254 columns, LF line ends, no trailing newline). pi 1.3.0 with several
extensions. One of them, pi-powerline-footer, replaces pi's editor (`ctx.ui.setEditorComponent`) with
a wrapper whose `editor.render` draws both rules ` ─…` and the prompt ` > ` one column in, two cells
short of the screen, and continuation rows three spaces in. Its `powerline-last-prompt` widget
(`setWidget`, below the editor) puts ` ↳ ` and the last prompt straight under the bottom rule. Its
`powerline-status` widget above the editor is the ` GPT-6.1 Sol | think:low | …` row. Under the widget
stand five footer rows: three match pi's own cwd, stats and joined `setStatus` rows (ponytail's `🐴`
status is in the last), and two more sit between them, so an extension footer (`setFooter`) draws
them; which extension is not known. The turn is running, so pi embeds `⠸ Working` in
the top rule. Cut to the last 23 rows of the read, from the blank row over the last agent turn. The pane
id, the reporter's German reply and the session name were replaced by strings of the same width;
`litellm/[REDACTED]` is the reporter's own redaction.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-powerline-editor-running--w254.txt` | Empty inset editor, a running turn, widget row and five-row footer | running, modal none, composer empty (the profile's `frameAlternates`); the pi reader's `inset` layout, unbound (the tail is past the six-row window) |

**Reporter's idle and draft captures**, the same setup, two captures taken 2026-10-20 and 2026-10-21 (`herdr pane read --source recent
--lines 200 --format ansi`, 254 columns, CRLF in the read, here LF, no trailing newline). The turn is
done, so the top rule has no `Working` label and the box stands over the widget row and the five-row
footer. Cut to the tail (the last agent turn's final rows, then the status row, the box, the widget
and the footer). Replaced by text of the same width, SGR bytes unchanged: the German reply and the
German prompts in the widget row and in the cwd row (the widget's second line wraps onto the cwd row,
105 columns), the Windows share path (`\\wsl.localhost\<user>\tmp\<folder>\...`, user and folder
names), and the `auth:` profile name (`demo-profile`). The typed draft in the second file is the
reporter's own test text.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-powerline-editor-idle-footer--w254.txt` | Empty inset box over a long widget row (cut by an ellipsis) and the five-row footer | free (idle, modal none, empty) |
| `pi--v130-powerline-editor-two-row-draft-footer--w254.txt` | Two typed rows, `Collie test draft line one` and `... two`, over the widget row and footer | draft read back as the two rows joined, modal none, not free |

**Live**, from the lab run of 2026-10-20: pi 1.3.0 with pi-powerline-footer 0.20.2 alone, 120 columns
and 40 rows, LF line ends, no trailing newline. pi ran under tmux, so its extended-keys warning stands
at the top. With no other extension's footer the inset box ends the screen, or its ` ↳ ` widget row
does; the powerline status row stands over the top rule. Nothing personal was on screen. One file is
**derived**: the walky talky draft is the two-row draft with its two rows replaced by a walky talky
header row and a body row, as the bridge types a message (a newline between them).

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-powerline-editor-idle-widget--w120.txt` | Empty inset box after a turn, the ` ↳ ` row under it | free (idle, modal none, empty); the pi reader's `inset` layout with no status row |
| `pi--v130-powerline-editor-two-row-draft--w120.txt` | A typed prompt that wraps to a second row, three spaces in | draft, modal none, the two rows read as one text (the alternate's `rows` and `ownPrompt`) |
| `pi--v130-powerline-editor-walky-draft--w120.txt` | Derived: a walky talky header row and its body row | draft, modal none, header and body as one text |
| `pi--v130-powerline-editor-slash-model--w120.txt` | `/model` typed, pi's command list under the box | draft `/model`, modal none, the list is the command's own (the profile's `commandList`) |
| `pi--v130-powerline-model-selector--w120.txt` | pi's `/model` selector, which takes the editor's place in column zero | modal unreadable, never free; the pi reader's modal |

**Issue 594, live**, from the rig run of 2026-10-25: pi 1.3.0 with pi-powerline-footer 0.20.2,
@baggiiiie/pi-context-chart 0.0.5 and a lab goal widget (a stand-in for the reporter's, drawn with
`setWidget` over the editor as `🎯 active · … · turns N/∞ · Ns`, its seconds ticking once a second), 254
columns, CRLF line ends as the bridge reads them, no trailing newline. The scratch project path in the
cwd row was replaced by `~/project`. A fresh session draws pi's welcome splash at the top; the first key
clears it.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v130-powerline-goal-widget-idle--w254.txt` | Fresh session, idle: the splash, the goal widget row over the inset box, four rows under it | free (idle, modal none, empty) |
| `pi--v130-powerline-goal-widget-running--w254.txt` | A running turn (`⠹ Working` in the top rule), the goal widget, five rows under the box (the prompt widget row and the context chart's four) | running, modal none, composer empty |
| `pi--v130-powerline-welcome-idle--w254.txt` | Another fresh session before its first key, the splash at the top | free |
| `pi--v130-powerline-welcome-gone--w254.txt` | The same pane after the probe character and its Backspace: the splash rows are blank | free; against the one before it the rows above only lost text (`idle.volatile.above.losesText`) |

## pi 1.5.0 under pi-zentui's rail editor (issue 747, captured 2026-11-09, tmux)

**Live**, from a lab run: pi 1.5.0 (`@earendil-works/pi-coding-agent`) with pi-zentui 0.34.0 alone and
its defaults (Opencode Editor, Starship Footer), installed in a throwaway npm prefix under
`~/.cache/collie-lab/` and started as the reporter did, `pi -ne -e <prefix>/node_modules/pi-zentui/extensions/zentui/index.ts
--no-session`, with a scratch `PI_CODING_AGENT_DIR`, a scratch git folder `proj` and a placeholder
OpenRouter key, so pi picks a model and draws the model row. pi ran in a private tmux server
(`tmux -L`), read with `capture-pane -e -p`: LF line ends, tmux cuts trailing spaces, cut here to the rows
over the box, no trailing newline. tmux sets no `TERM_PROGRAM`, so zentui's icon mode is ASCII and its
rail is `|`, as in the issue; the `nerd` files ran with `ZENTUI_NERD_FONTS=1`, rail `│`. The
`native-footer` files ran with `{"components":{"footer":{"style":"native"}}}` in zentui's
`zentui.json`, so pi's own cwd and stats rows stand under the box. The Opencode Editor draws pi's two
rules and between them a rail on every row: a pad row, the editor rows (the cursor cell on the last), a
pad row, and the model row `| <model>  <provider>  <thinking>`. The Starship footer opens with a space
and the folder name. The echo file followed one send with the placeholder key: OpenRouter answered 401,
no model turn ran and nothing was spent; zentui frames the sent prompt in the transcript with the same
rails, and pi's error rows stand between it and the live box. Nothing personal was on screen.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v150-zentui-idle--w120.txt`, `-idle--w80.txt` | Empty rail box over the Starship footer | free (the profile's rail layout, the last `frameAlternates` entry); plain read: no frame, never free (`fold.plain.allow.json`) |
| `pi--v150-zentui-nerd-idle--w120.txt` | The same with the `│` rail | free |
| `pi--v150-zentui-echo-idle--w120.txt` | Empty rail box under the framed echo of `say hi` and the 401 rows | free; the screen cut over the live box finds no box |
| `pi--v150-zentui-draft--w120.txt`, `-draft--w80.txt`, `-nerd-draft--w120.txt` | `hello from the probe` typed, not sent | draft `hello from the probe` |
| `pi--v150-zentui-multiline-draft--w120.txt`, `-multiline-draft--w80.txt` | A second line typed after Ctrl+J | draft, the two lines joined by one space |
| `pi--v150-zentui-wrapped-draft--w120.txt` | One long line that wraps inside the rail | draft, the two rows joined |
| `pi--v150-zentui-pipe-draft--w80.txt` | `|` typed: the row reads `| |` | draft `|` |
| `pi--v150-zentui-model-selector--w120.txt`, `-model-selector--w80.txt` | pi's `/model` selector, drawn in the editor's place with no rail | modal unreadable, never free |
| `pi--v150-zentui-native-footer-idle--w120.txt`, `-native-footer-draft--w120.txt` | The rail box over pi's native footer | free, and draft `hello from the probe`; a plain read gives the same |

## pi 1.10.0 under pi-open-tui's framed editor (issue 957, captured 2026-12-21, tmux)

**Live**, from a lab run: pi 1.10.0 (`@earendil-works/pi-coding-agent`) with `pi-open-tui` 0.4.10
(`OldSuns/pi-open-tui`) loaded in an isolated private tmux server (`tmux -L`) with a scratch `HOME`,
a scratch `PI_CODING_AGENT_DIR`, a scratch git folder `~/proj`, and a placeholder OpenRouter key
(zero model turns). Read with `capture-pane -e -p`: LF line ends, no trailing newline. `pi-open-tui`
wraps pi's editor in a full rounded box (`╭─...─╮`, `│ <content> │`, `╰─...─╯`). With
`inlineFooter: true`, the top and bottom borders carry the footer segments and zero rows (or only
extension status rows) sit below `╰...╯`. With `inlineFooter: false`, the borders are bare (except
for `[Copy]` when `copyButtons: true` and a draft is non-empty, or scroll/working marks) and
`pi-open-tui`'s two-row footer sits below `╰...╯`. Nothing personal was on screen.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v1100-opentui-inline-idle--w120.txt`, `-idle--w80.txt` | Empty `inlineFooter: true` box, welcome header above, zero rows below | free (idle, modal none, empty); plain read gives the same |
| `pi--v1100-opentui-inline-ascii-idle--w120.txt` | Same with `icons.mode: "ascii"` | free |
| `pi--v1100-opentui-inline-extstatus-idle--w120.txt` | Empty `inlineFooter: true` box with one extension status row (` LSP Inactive \| 12 mem`) below | free |
| `pi--v1100-opentui-inline-draft--w120.txt`, `-draft--w80.txt` | `hello from the probe` typed (`[Copy]` in bottom border) | draft `hello from the probe` |
| `pi--v1100-opentui-inline-multiline-draft--w120.txt` | Two lines typed with Ctrl+J | draft `hello from the probe second line of the draft` |
| `pi--v1100-opentui-inline-wrapped-draft--w120.txt` | Long single line soft-wrapped inside the frame | draft, the two rows joined |
| `pi--v1100-opentui-inline-rail-draft--w120.txt` | `a │` typed inside the framed box | draft `a │` (the box's right rail stripped, the typed `│` kept) |
| `pi--v1100-opentui-inline-slash-model--w120.txt` | `/model` typed, pi's command list below `╰...╯` | draft `/model`, modal none, list pointed at `/model` |
| `pi--v1100-opentui-inline-model-selector--w120.txt` | pi's `/model` selector replacing the editor | modal unreadable, never free |
| `pi--v1100-opentui-inline-settings--w120.txt` | pi's `/settings` dialog replacing the editor | modal unreadable, never free |
| `pi--v1100-opentui-settings-overlay--w120.txt` | `/open-tui` settings overlay drawn above the still-visible framed editor | modal unreadable, composer unknown (`overlayRows`), never free |
| `pi--v1100-opentui-footer-idle--w120.txt`, `-idle--w80.txt` | Empty `inlineFooter: false` bare rounded box over open-tui's two-row footer | free |
| `pi--v1100-opentui-footer-draft--w120.txt` | `hello from the probe` typed with `copyButtons: false` (bare bottom border) | draft `hello from the probe` |
| `pi--v1100-opentui-footer-copy-draft--w120.txt` | `hello from the probe` typed with `copyButtons: true` (`[Copy]` in bottom border) | draft `hello from the probe` |
| `pi--v1100-opentui-footer-multiline-draft--w120.txt` | Two lines typed with Ctrl+J over the two-row footer | draft `hello from the probe second line of the draft` |
| `pi--v1100-opentui-footer-slash-model--w120.txt` | `/model` typed, pi's command list and two-row footer below `╰...╯` | draft `/model`, modal none, list pointed at `/model` |

## pi's permission gate on pi 0.87.1 (captured 2026-10-17, Herdr 0.9.4)

Stock pi 0.87.1 with the example pi ships, `examples/extensions/permission-gate.ts` (`pi -e <path>`), in
an isolated Herdr session with its own bridge, a scratch `PI_CODING_AGENT_DIR` and a scratch home whose
`project` folder held one file, `gate-probe.txt`. Model `anthropic/claude-haiku-4.5` on OpenRouter,
thinking off. A real model turn ran `chmod 777 gate-probe.txt`, and the gate opened pi's own selector
(`ctx.ui.select`) with a title of five rows: `⚠️ Dangerous command:`, a blank row, the command two
columns in, a blank row, `Allow?`. Read through the bridge's `GET /api/pane/:id?lines=60`, the way the
phone reads it. The 120-column files are cut to their last 24 rows, from the prompt box down, whole rows
only; the 80-column files are the whole read, since pi drew the screen again when the client shrank the
pane. CRLF line ends and the trailing padding are as read. No key, user, host or home path is in any
file; the only path is pi's `~/project`. Collie 1.22.0 to 1.22.4 read the command row as the first
option, found no pointer and showed the unread-dialog card (`modal: unreadable`); 1.21.x read no
unnumbered pi dialog at all.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v0871-permission-gate.txt` | 120 columns, ` → Yes` pointed | walk: Yes, No, Cancel (Escape) |
| `pi--v0871-permission-gate-moved.txt` | The same dialog after `herdr pane send-keys <pane> Down`, ` → No` | walk (the pair in `walk-pairs.ts`) |
| `pi--v0871-permission-gate-narrow-moved.txt` | The same dialog at 80 columns, ` → No` | walk |
| `pi--v0871-permission-gate-narrow.txt` | The 80-column dialog after `herdr pane send-keys <pane> Up`, ` → Yes` | walk (the pair in `walk-pairs.ts`) |

## pi-permission-system's dialog on pi 1.10.0 (captured 2026-12-12, Herdr 0.9.x)

Pi 1.10.0 with `@gotgenes/pi-permission-system` 51.0.0. A real model turn ran
`ssh -o BatchMode=yes -o ConnectTimeout=3 127.0.0.1 true`, which the policy's `ssh *` rule sends to the
dialog. Read with `herdr pane read <pane> --source visible --ansi`. The file keeps the tool row and the
dialog as read, from the tool block down to the hint row; the transcript above was replaced by one
neutral prompt row and the footer by pi's stock two rows, so no user, host, home path or model name
is in it. With the extension's `doublePressToConfirm` off, one `n` denied at once and a second `n`
landed in the editor, so pi/permission.ts walks the pointer and confirms with Enter. Collie 1.32.2
read this screen as no dialog at all.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v1100-permission-dialog.txt` | `▶ (y) Yes` pointed, four options | walk: Yes, Yes for the session, No, No with a reason |
| `pi--v1100-permission-dialog-moved.txt` | The same dialog after `herdr pane send-keys <pane> Down`, `▶ (s)`; the countdown left the hint row on the first key | walk (the pair in `walk-pairs.ts`) |

## pi quoted-dialog negatives (built 2026-10-12 from the captures above)

Agent prose can quote a whole question dialog. These four files are BUILT, not captured: a real
dialog's own rows, bytes as captured (`pi--v0871-question-single.txt`, or
`pi--omo-v5130-single-described.txt` for the OmO one), placed where pi draws agent prose or a tool
result, with a real editor and status rows below (`pi--v0871-idle.txt`, `pi--omo-v5130-idle.txt`)
or with no editor at all. The builder kept every row whole. Every file must stay raw.

| Fixture | What is quoted, and what is below it | Reads as |
| --- | --- | --- |
| `pi--prose-quoted-dialog-above-editor.txt` | The stock dialog with its two rules and its footer, in a reply; the idle editor below | raw, composer ready, no card |
| `pi--prose-quoted-omo-dialog-above-editor.txt` | OmO's dialog (`→` pointer, `1-9 select` footer), in a reply; OmO's idle editor below | raw, composer ready, no card |
| `pi--prose-quoted-dialog-in-tool-result.txt` | The stock dialog's text inside a tool result (one column in, result background); the idle editor below | raw, composer ready, no card |
| `pi--prose-quoted-dialog-then-shell.txt` | The stock dialog as the last rows after pi exited, then a plain `$ ` shell prompt | raw, no card |

The same block with nothing under its bottom rule is built inside `pi/ask.test.ts`, not kept as a
file: agy's generic menu claims that screen, and the agy suite fails on any foreign fixture it lifts.
The pi reader refuses it, because pi always paints a status row under a dialog.

## Kiro CLI 2.33.0 workspace trust (captured 2026-10-21)

The `kiro--v3-workspace-trust-*` captures show the startup trust prompt in a new, empty temporary folder under Herdr 0.9.5 on x86_64 Linux. They came from `kiro-cli chat --v3` and Herdr's visible ANSI grid at 120, 60 and 40 columns by 60 rows. Each starts at the dialog's top divider; rows above it were removed. The user name, temporary suffix and workspace-root hash were replaced with equal-length aliases, preserving the wrapped path fragments and ANSI styling.

The captures themselves accept no trust choice. Up/Down move the pointer, the edge captures prove the arrows clamp, and Escape exits. A separate live phone test verified both native buttons through the scratch bridge's real Ask route, accepting trust only for an empty disposable folder. Keys, binding, results and the retained local screenshots are documented in [`kiro/WORKSPACE_TRUST_NOTES.md`](../../lib/harness/kiro/WORKSPACE_TRUST_NOTES.md).

| Fixture | Cols | State / what's in it | Label |
| --- | --- | --- | --- |
| `kiro--v3-workspace-trust-continue-w120.txt` | 120 | Default Trust row; complete subject and revocation note | `dialog` |
| `kiro--v3-workspace-trust-exit-w120.txt` | 120 | Don't trust row after one Down | `dialog` |
| `kiro--v3-workspace-trust-continue-w60.txt` | 60 | Trust row; wrapped workspace and revocation paths | `dialog` |
| `kiro--v3-workspace-trust-exit-w60.txt` | 60 | Don't trust row; same wrapped dialog | `dialog` |
| `kiro--v3-workspace-trust-continue-w40.txt` | 40 | Trust row; both warnings and key hints wrap | `dialog` |
| `kiro--v3-workspace-trust-exit-w40.txt` | 40 | Don't trust row; same narrow dialog | `dialog` |
| `kiro--v3-workspace-trust-continue-up-edge-w40.txt` | 40 | Extra Up at the first row leaves Trust selected | `dialog` |
| `kiro--v3-workspace-trust-exit-down-edge-w40.txt` | 40 | Extra Down at the last row leaves Don't trust selected | `dialog` |

## Kiro CLI 2.32.0 corpus (captured 2026-10-17, Herdr 0.9.5, throwaway Herdr session)

`kiro-cli 2.32.0` on x86_64 Linux, run directly with `chat --v3` under Herdr 0.9.5. Each `kiro--*` file is `herdr pane read <pane> --source visible --format ansi --raw`, the same `pane.read` answer the bridge serves, with LF line ends. Each is cut from the composer divider or an approval panel's `↓` preview row down; transcript rows above it were removed and blank viewport rows remain. The `running-*` and `write-viewport-*` files keep the whole visible grid.

Two runs on the same day made all but the `slash-*` files. Most files come from scratch agents started with `--v3 --trust-tools=''` and the model `qwen3-coder-next`, in a throwaway Herdr session whose terminal was resized between captures so the pane was exactly 120, 60 or 40 columns by 40 rows; the panel or draft stayed open while it was resized. They asked for harmless shell, file and local stdio MCP echo calls, and the shell probes asked for a fixed tool description, so the panel titles (`Print the probe message`, `Print the deny probe message`, `Print the cancel probe message`) are the same in every run. These replace an earlier set made from the same screens through an xterm grid instead of Herdr: the text of all 55 matched row for row, and only the escape encoding changed. The `-trusted-`, `idle-oneline`, `draft-cwd-wrapped` and `kiro--v2-` files come from an earlier live run, also through Herdr, with the default agent configuration (no `--trust-tools`) in a disposable `/tmp/kiro-fixture/demo` folder. They are 120 columns wide, except `kiro--v2-idle-w119.txt` at 119. The `slash-*` files come from a run on 2026-10-18, also through Herdr, with the default agent configuration and an empty scratch `KIRO_HOME`, so the menu lists only built-in commands. The `shell-*` files come from a run on 2026-10-21, also through Herdr, with `--v3 --trust-tools=''`, `qwen3-coder-next` and an empty scratch `KIRO_HOME`; their probes asked for `cwd`, `timeout` and `run_in_background`, a long command, or the command alone. On that day the `approval-*` shell files were cut again from their original captures to start at the `↓ Shell` preview row; the rows below it did not change.

For publication, the user name and the scratch folder were replaced with equal-length aliases, following the path across row breaks where it wraps, and the login-expiry label in the status rows with the equal-length word `Status`; its time value is unchanged. In the earlier run's files the model name was also replaced with the equal-length `qwen3-coder`. Every row keeps its columns. Request markers, option labels, pointers, dividers, footers and diff contents were not changed, and no credentials or real conversation content are included. Workspace trust, permissions and user settings were not edited, no persistent tool-approval option was confirmed, and every scratch process was stopped.

Herdr's agent status was not recorded for these captures, so the table gives the hand-checked label from `surface-labels.json` instead. "Lifts" is the native card with Allow, Deny and the printed Close; "card" is the unread-dialog card with Escape. The keys pressed between captures and the terminal-only limits: [`kiro/APPROVAL_NOTES.md`](../../lib/harness/kiro/APPROVAL_NOTES.md).

| Fixture | Cols | State / what's in it, and what it reads as | Label |
| --- | --- | --- | --- |
| `kiro--v2-idle-w119.txt` | 119 | V2 engine (`chat --v2`) idle composer, only the `/copy to clipboard` hint under it; composer | `idle` |
| `kiro--v3-approval-allow-w120.txt` | 120 | Shell panel (`printf collie_approve_once_probe`), four options, Allow pointed; lifts | `dialog` |
| `kiro--v3-approval-allow-w60.txt` | 60 | Shell panel (`printf collie_approve_once_probe`), four options, Allow pointed; lifts | `dialog` |
| `kiro--v3-approval-always-w120.txt` | 120 | Shell panel (`printf collie_approve_once_probe`), four options, Always allow pointed (trust footer); lifts | `dialog` |
| `kiro--v3-approval-clipped-w40.txt` | 40 | Shell panel at 40 columns, its footer wrapped by column; card | `dialog` |
| `kiro--v3-approval-denied-request-allow-w120.txt` | 120 | Shell panel of the request the probe denies (`printf collie_deny_probe`), Allow pointed; lifts | `dialog` |
| `kiro--v3-approval-denied-request-deny-w120.txt` | 120 | Shell panel of the request the probe denies (`printf collie_deny_probe`), Deny pointed; lifts | `dialog` |
| `kiro--v3-approval-deny-w120.txt` | 120 | Shell panel (`printf collie_approve_once_probe`), four options, Deny pointed; lifts | `dialog` |
| `kiro--v3-approval-deny-w60.txt` | 60 | Shell panel (`printf collie_approve_once_probe`), four options, Deny pointed; lifts | `dialog` |
| `kiro--v3-approval-edit-w120.txt` | 120 | Shell panel's `Modify request` editor, a `›` feedback row over `esc to close`; card | `dialog` |
| `kiro--v3-draft-cwd-wrapped-w120.txt` | 120 | Typed draft while the right-aligned cwd wraps mid-path onto the next row; composer, draft read back | `draft` |
| `kiro--v3-draft-w120.txt` | 120 | `collie normal draft probe` typed, not sent; composer, draft read back | `draft` |
| `kiro--v3-draft-w60.txt` | 60 | `collie normal draft probe` typed, not sent; composer, draft read back | `draft` |
| `kiro--v3-draft-wrapped-w60.txt` | 60 | Single-line draft word-wrapped onto two-space continuation rows; composer, draft read back | `draft` |
| `kiro--v3-idle-oneline-w120.txt` | 120 | Idle composer, the cwd right-aligned on the status bar's own row; composer | `idle` |
| `kiro--v3-idle-w120.txt` | 120 | Idle composer: divider, status bar, cwd row, `›` placeholder, footer; composer | `idle` |
| `kiro--v3-idle-w60.txt` | 60 | Idle composer: divider, status bar, cwd row, `›` placeholder, footer; composer | `idle` |
| `kiro--v3-mcp-allow-w120.txt` | 120 | Local stdio MCP echo (`collie_echo/echo`), its `↓` argument preview above, Allow pointed; card | `dialog` |
| `kiro--v3-mcp-allow-w60.txt` | 60 | Local stdio MCP echo (`collie_echo/echo`), its `↓` argument preview above, Allow pointed; card | `dialog` |
| `kiro--v3-mcp-denied-request-allow-w120.txt` | 120 | Local stdio MCP echo of the request the probe denies, Allow pointed; card | `dialog` |
| `kiro--v3-mcp-denied-request-deny-w120.txt` | 120 | Local stdio MCP echo of the request the probe denies, Deny pointed; card | `dialog` |
| `kiro--v3-mcp-deny-w120.txt` | 120 | Local stdio MCP echo (`collie_echo/echo`), its `↓` argument preview above, Deny pointed; card | `dialog` |
| `kiro--v3-mcp-deny-w60.txt` | 60 | Local stdio MCP echo (`collie_echo/echo`), its `↓` argument preview above, Deny pointed; card | `dialog` |
| `kiro--v3-mcp-wrapped-allow-w120.txt` | 120 | Local stdio MCP echo with a long tool name and argument, Allow pointed; card | `dialog` |
| `kiro--v3-mcp-wrapped-allow-w60.txt` | 60 | Local stdio MCP echo with a long tool name and argument, Allow pointed; card | `dialog` |
| `kiro--v3-mcp-wrapped-clipped-w40.txt` | 40 | Long MCP echo panel at 40 columns, title, resource and footer wrapped; card | `dialog` |
| `kiro--v3-mcp-wrapped-deny-w120.txt` | 120 | Local stdio MCP echo with a long tool name and argument, Deny pointed; card | `dialog` |
| `kiro--v3-mcp-wrapped-deny-w60.txt` | 60 | Local stdio MCP echo with a long tool name and argument, Deny pointed; card | `dialog` |
| `kiro--v3-read-allow-w120.txt` | 120 | Read panel under its `↓ Read … (L1-1)` preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-read-allow-w60.txt` | 60 | Read panel under its `↓ Read … (L1-1)` preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-read-denied-request-allow-w120.txt` | 120 | Read panel of the request the probe denies (`read-deny.txt`), Allow pointed; lifts | `dialog` |
| `kiro--v3-read-denied-request-deny-w120.txt` | 120 | Read panel of the request the probe denies (`read-deny.txt`), Deny pointed; lifts | `dialog` |
| `kiro--v3-read-deny-w120.txt` | 120 | Read panel under its `↓ Read … (L1-1)` preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-read-deny-w60.txt` | 60 | Read panel under its `↓ Read … (L1-1)` preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-read-wrapped-allow-w120.txt` | 120 | Read panel whose path wraps in its `↓ Read` preview, Allow pointed; lifts | `dialog` |
| `kiro--v3-read-wrapped-allow-w60.txt` | 60 | Read panel whose path wraps in its `↓ Read` preview, Allow pointed; lifts | `dialog` |
| `kiro--v3-read-wrapped-deny-w120.txt` | 120 | Read panel whose path wraps in its `↓ Read` preview, Deny pointed; lifts | `dialog` |
| `kiro--v3-read-wrapped-deny-w60.txt` | 60 | Read panel whose path wraps in its `↓ Read` preview, Deny pointed; lifts | `dialog` |
| `kiro--v3-replace-allow-w120.txt` | 120 | Replace panel under its one-line diff preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-replace-allow-w60.txt` | 60 | Replace panel under its one-line diff preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-replace-denied-request-allow-w120.txt` | 120 | Successor replace of the same file, same panel text and another diff, Allow pointed; lifts | `dialog` |
| `kiro--v3-replace-denied-request-deny-w120.txt` | 120 | Successor replace of the same file, same panel text and another diff, Deny pointed; lifts | `dialog` |
| `kiro--v3-replace-deny-w120.txt` | 120 | Replace panel under its one-line diff preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-replace-deny-w60.txt` | 60 | Replace panel under its one-line diff preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-replace-edit-w120.txt` | 120 | Replace panel's `Modify request` editor under its diff; card | `dialog` |
| `kiro--v3-replace-trusted-allow-w120.txt` | 120 | Default agent configuration: replace panel with four options, a bare-number context row in its diff, Allow pointed; lifts | `dialog` |
| `kiro--v3-replace-trusted-deny-w120.txt` | 120 | Default agent configuration: replace panel with four options, a bare-number context row in its diff, Deny pointed; lifts | `dialog` |
| `kiro--v3-running-steered-w120.txt` | 120 | Running turn after a steer: `› collie steer probe` in the transcript, the busy prompt row; composer, turn running | `running` |
| `kiro--v3-running-w120.txt` | 120 | Running turn, whole grid: `›  Kiro is working · 1s · …` on the prompt row; composer, turn running | `running` |
| `kiro--v3-shell-args-allow-w120.txt` | 120 | Shell panel whose `↓ Shell` preview lists `cwd=sub`, `run_in_background=true` and `timeout=5000`, Allow pointed; lifts | `dialog` |
| `kiro--v3-shell-args-allow-w60.txt` | 60 | Shell panel whose `↓ Shell` preview lists `cwd=sub`, `run_in_background=true` and `timeout=5000` over two rows, Allow pointed; lifts | `dialog` |
| `kiro--v3-shell-args-deny-w120.txt` | 120 | Shell panel whose `↓ Shell` preview lists `cwd=sub`, `run_in_background=true` and `timeout=5000`, Deny pointed; lifts | `dialog` |
| `kiro--v3-shell-args-deny-w60.txt` | 60 | Shell panel whose `↓ Shell` preview lists `cwd=sub`, `run_in_background=true` and `timeout=5000` over two rows, Deny pointed; lifts | `dialog` |
| `kiro--v3-shell-args-no-timeout-allow-w120.txt` | 120 | The same panel as `shell-args-allow-w120` for a call with no `timeout`: only the preview differs; lifts | `dialog` |
| `kiro--v3-shell-bare-allow-w120.txt` | 120 | Shell call that set only `command`: the preview still lists `run_in_background=false`, Allow pointed; lifts | `dialog` |
| `kiro--v3-shell-bare-deny-w120.txt` | 120 | Shell call that set only `command`: the preview still lists `run_in_background=false`, Deny pointed; lifts | `dialog` |
| `kiro--v3-shell-wrapped-allow-w120.txt` | 120 | Long `printf` command wrapped onto a second row in the preview and in the panel, Allow pointed; lifts | `dialog` |
| `kiro--v3-shell-wrapped-allow-w60.txt` | 60 | Long `printf` command wrapped onto three rows in the preview and in the panel, Allow pointed; lifts | `dialog` |
| `kiro--v3-shell-wrapped-deny-w120.txt` | 120 | Long `printf` command wrapped onto a second row in the preview and in the panel, Deny pointed; lifts | `dialog` |
| `kiro--v3-shell-wrapped-deny-w60.txt` | 60 | Long `printf` command wrapped onto three rows in the preview and in the panel, Deny pointed; lifts | `dialog` |
| `kiro--v3-slash-help-w120.txt` | 120 | `/help` typed: the `/` menu filtered to its one row; popup | `popup` |
| `kiro--v3-slash-menu-w120.txt` | 120 | `/` typed: the command menu's first eight rows and `(+35 more)`; popup | `popup` |
| `kiro--v3-slash-model-w120.txt` | 120 | `/model` typed: the `/` menu filtered to its one row; popup | `popup` |
| `kiro--v3-slash-quit-w120.txt` | 120 | `/quit` typed: the `/` menu filtered to its one row; popup | `popup` |
| `kiro--v3-write-allow-w120.txt` | 120 | Write panel under its one-line diff preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-write-allow-w60.txt` | 60 | Write panel under its one-line diff preview, three options, Allow pointed; lifts | `dialog` |
| `kiro--v3-write-denied-request-allow-w120.txt` | 120 | Write panel of the request the probe denies, Allow pointed; lifts | `dialog` |
| `kiro--v3-write-denied-request-deny-w120.txt` | 120 | Write panel of the request the probe denies, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-deny-w120.txt` | 120 | Write panel under its one-line diff preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-deny-w60.txt` | 60 | Write panel under its one-line diff preview, three options, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-lines-allow-w120.txt` | 120 | Complete 15-line write diff with one- and two-digit line numbers, Allow pointed; lifts | `dialog` |
| `kiro--v3-write-lines-deny-w120.txt` | 120 | Complete 15-line write diff with one- and two-digit line numbers, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-lines-deny-w60.txt` | 60 | Complete 15-line write diff with one- and two-digit line numbers, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-trusted-allow-w120.txt` | 120 | Default agent configuration: write panel with four options, indented and blank added lines, Allow pointed; lifts | `dialog` |
| `kiro--v3-write-trusted-always-w120.txt` | 120 | Default agent configuration: write panel with four options, indented and blank added lines, Always allow pointed (trust footer); lifts | `dialog` |
| `kiro--v3-write-trusted-deny-w120.txt` | 120 | Default agent configuration: write panel with four options, indented and blank added lines, Deny pointed; lifts | `dialog` |
| `kiro--v3-write-viewport-allow-w120.txt` | 120 | 50-line write proposal whose preview runs above the viewport, whole grid, Allow pointed; card | `dialog` |
| `kiro--v3-write-viewport-allow-w60.txt` | 60 | 50-line write proposal whose preview runs above the viewport, whole grid, Allow pointed; card | `dialog` |
| `kiro--v3-write-viewport-deny-w120.txt` | 120 | 50-line write proposal whose preview runs above the viewport, whole grid, Deny pointed; card | `dialog` |
| `kiro--v3-write-viewport-deny-w60.txt` | 60 | 50-line write proposal whose preview runs above the viewport, whole grid, Deny pointed; card | `dialog` |

## Codex corpus (captured 2026-08-22, Codex v0.149.0, sandbox panes)

Byte-faithful `format:ansi` captures with one sanitization pass, every substitution
LENGTH-PRESERVING so row padding stays byte-identical: the operator's username and hostname
(`collie-user`, `collies-macbook-pro-1` — painted in the shell prompt line and host config
path, which no sandbox can avoid), the Darwin per-user temp-dir token
(`sanitizedtempdirtoken000000000`), and the Codex session UUIDs from `codex resume` lines
(`00000000-0000-7000-8000-…`). Codex's chrome is boxless: a
`› ` prompt row (wrapping onto two-space-indented continuation rows) with a dot-separated status
row beneath (`<model> · <cwd> · Context N% left · weekly N% left`); every section of a screen is
separated by exactly one blank row. Approval dialogs need `-c approvals_reviewer=user` — with
`auto_review` (the capture host's default) eligible requests route through a reviewer subagent
and the observed commands were approved with no dialog painted.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--trust-prompt.txt` | First screen in an untrusted directory: trust paragraph, `› 1. Yes, continue / 2. No, quit`, `Press enter to continue`. Digit 2 live-probed: quit immediately | `blocked` |
| `codex--fresh-idle.txt` | Welcome banner box, tips, empty `› Ask Codex to do anything` composer, status row | `idle` |
| `codex--draft.txt` | One-line draft on the `› ` row | `idle` |
| `codex--draft-wrapped.txt` | Long draft word-wrapped onto a two-space-indented continuation row | `idle` |
| `codex--queue-context-inline.txt` | Queue hint and context percentage share one raw footer row while the composer remains visible | `working` |
| `codex--working.txt` | `• Working (3s • esc to interrupt)` above a still-visible composer (Codex queues mid-turn) | `working` |
| `codex--approval-exec.txt` | Exec approval: header, Environment/Reason, `$ command`, options `1. Yes, proceed (y)` / `2. …don't ask again… (p)` / `3. No… (esc)`, enter/esc footer. Digits 1 and 3 live-probed (1 ran the command, 3 rejected it — file verified absent); `y` probed too | `blocked` |
| `codex--ask-fruit.txt` | `request_user_input` card: `Question 1/1` header, options with descriptions plus the auto-added `None of the above`, notes footer. Digit live-probed: answers AND submits | `blocked` |
| `codex--ask-wizard-q1.txt` | Two-question set, `Question 1/2`; footer adds `←/→ to navigate questions`. Digit probed: answers and advances | `blocked` |
| `codex--ask-wizard-q2.txt` | Same set, `Question 2/2`; footer `enter to submit all`. Digit probed: submits the whole set | `blocked` |
| `codex--ask-notes-focused.txt` | Notes box open (`› Add notes`, footer `tab or esc to clear notes`): a digit would TYPE — the adapter refuses to raw | `blocked` |

## Codex 0.150.1 corpus (captured 2026-08-28, herdr 0.8.2, Linux sandbox panes)

Byte-faithful `format:ansi` captures from throwaway herdr tabs in `/tmp/collie-codex-sandbox`
(a `git init` repo on `main`) and `/tmp/collie-codex-nogit`. **No scrubbing was needed** — no
username, hostname or home path appears in any of the five files. Every session carries the
host's `codex_apps` MCP 401 startup warning in its transcript; that is real screen output, not
noise added here. **The headline: 0.150.1's DEFAULT status row is two fields,
`<model-with-reasoning> · <current-dir>`, with no `Context N% left` token** — so the
`Context`-bearing `STATUS_ROW` regex never matches. `isStatusRow` therefore also accepts the row
by its RENDERER PAINT (unstyled two-space indent, coloured non-dim fields, dim ` · ` separators),
which is what locates the composer on every capture below. Live-probed the same session with an explicit
`-c 'tui.status_line=["model-with-reasoning","current-dir","git-branch","context-remaining","weekly-limit"]'`:
`git-branch` renders `main` and `context-remaining` renders `Context 100% left`, so the Context
field is simply absent from the default list, not suppressed by a degraded login.
`codex--v0150-working` is MISSING: the capture host's ChatGPT auth could not refresh
(`Your access token could not be refreshed because your refresh token was already used`), so no
model turn could be run.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0150-idle.txt` | Git sandbox, trust and hooks dialogs answered, empty dim `› Ask Codex to do anything` composer over the two-field status row. Pins that the `Context`-bearing regex does NOT match here, and that the styled acceptor does | `idle` |
| `codex--v0150-draft-wrapped.txt` | A 571-character sentence typed into the same composer, word-wrapped onto two two-space-indented continuation rows (the pane is 216 columns, so ~350 chars would not have wrapped three ways) | `idle` |
| `codex--v0150-nogit-idle.txt` | Same idle screen in a directory with no git repo. The status row is the SAME two fields — no branch field to lose, because the default list has none | `idle` |
| `codex--v0150-custom-status.txt` | `-c 'tui.status_line=["model-with-reasoning","current-dir","git-branch"]'` (Context deliberately omitted) with a short draft on the `› ` row. Pins the styled custom-status design: per-field colours and dim ` · ` separators | `idle` |
| `codex--v0150-paste-placeholder.txt` | One `pane.send_text` of exactly 3000 non-newline ASCII characters lands as `[Pasted Content 1024 chars]` — **N is 1024, not 3000**. Codex's TUI keeps only the first 1024 characters of a single burst, so `draftCarriesSend("x".repeat(3000), draft)` is **false** (it is true for a 1024-character send). See `codex/paste.ts` | `idle` |

## Codex 0.151.0 capture (2026-08-29, herdr 0.8.2, Linux sandbox pane)

Byte-faithful `format:ansi` capture from a throwaway herdr tab in `/tmp/collie-codex-sandbox`, with
one length-preserving sanitization pass on the shell prompt the pane opened with (`user@sbox`, `$`).
Status row is 0.150.1's two-field default, so the styled acceptor is what locates the composer here
too. **The headline: a continuation row is NOT always two-space indented.** The gutter is two
spaces, but what follows it is the operator's own text — and a draft carrying a hard line break
whose next line begins with spaces (one shift+enter, trivial to type on a phone) paints a FOUR-space
row. That is an ordinary draft, not a dialog.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0151-draft-indented-line.txt` | Two-line draft: the `› ` row, then a hard line break whose text starts with two spaces, painted as a four-space-indented continuation above the two-field status row. `composerReady` must be TRUE — `/^ {2}\S/` refused it, `locateComposer` returned null, and the pane refused every send with "the agent's input box isn't on screen" until the draft was cleared | `idle` |
| `codex--v0154-submitted-fill.txt` | Codex 0.154.0, sandbox pane on 2026-09-15: one submitted user message, an assistant turn, a file edit with its unified diff, and the composer box. The message band and the composer are painted `rgb(240,240,240)` and run to the terminal edge; 0.154.0 paints its diff rows as plain text, with no fill at all. See *Codex light fills* below | `idle` |

## Codex 0.156.1 corpus (captured 2026-09-26, herdr, Linux sandbox panes)

Byte-faithful `format:ansi` captures from throwaway panes in `/tmp/collie-codex-debug`, each cut to
the rows its test needs, then scrubbed of the username and hostname (none survived the cut). Dialog
captures ran with `-a on-request -s read-only -c approvals_reviewer=user`. No key was pressed on
these screens while capturing. The new recipes (trust `Enter` / `Down, Enter`, patch `y` /
`Escape`, two-row exec `2`) were probed afterwards the same day in a fresh sandbox pane, see
`APPROVAL_NOTES.md` and `TRUST_NOTES.md`. **The
headline: 0.156.1's default status row drops SGR 2.** Its ` · ` separators carry the theme's
muted foreground (`38;2;135;140;164`), and there is still no `Context` field, so neither acceptor
matched. No default pane had a composer, and the unread-dialog card sat over a live input box. The
styled acceptor now takes either quiet paint, never by colour value (see `isStatusRow` in
`lib/harness/codex/markers.ts`). The composer band now sits on a `48;2;57;57;71` fill.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0156-idle.txt` | Empty dim `› Ask Codex to do anything` composer on its fill, over the two-field status row whose separator is a foreground, not SGR 2. `composerReady` must be TRUE | `idle` |
| `codex--v0156-idle-50.txt` | The same idle screen with the pane at 50 columns | `idle` |
| `codex--v0156-draft-multiline.txt` | Three-line draft typed with hard breaks. The status row carries a third field (`Ask one question`) and a right-aligned `⚠ 1 warning · f2 to view` notice after a run of spaces | `idle` |
| `codex--v0156-draft-blank-line.txt` | Two-paragraph draft with a blank row inside the composer | `idle` |
| `codex--v0156-paste-placeholder.txt` | A typed paragraph, a blank row, then `[Pasted Content 1024 chars]`. The draft reads as both; it is not paste evidence on its own | `idle` |
| `codex--v0156-trust.txt` | Rewritten trust prompt: `Folder access`, the folder, `Trust this folder? …`, `› 1. Trust and continue` / `2. Quit`, footer `enter continue · esc quit`. Read as a pointer walk plus Enter (ADR 0055), no digit | `blocked` |
| `codex--v0156-approval-exec-2opt.txt` | Exec approval for a heredoc: the full `$ cat <<'EOF'` block, then only two options, `1. Yes, proceed (y)` / `2. No, and tell Codex what to do differently (esc)` | `blocked` |
| `codex--v0156-approval-exec-wrapped.txt` | Exec approval for a long `echo`: the persistent row 2 wraps onto two rows indented to the label column | `blocked` |
| `codex--v0156-approval-exec-wrapped-50.txt` | Exec approval for `touch` at 50 columns: rows 2 and 3 both wrap, and `(p)` and `(esc)` land on rows of their own | `blocked` |
| `codex--v0156-approval-patch.txt` | Patch approval: `Would you like to make the following edits?`, `Description:` / `Destination:`, `1. Yes, proceed (y)` / `2. Yes, and don't ask again for these files (a)` / `3. No… (esc)`. Buttons send the printed `y` and Escape | `blocked` |

Three more 0.156.1 screens were captured and are NOT in the corpus yet: the update prompt
(`Update now` / `Skip` / `Skip until next version`, footer `enter continue · esc skip`) and the
`/model` and `/permissions` pickers (footer `enter select · esc back`). No grammar reads them, by
decision. The footer names only Enter and Esc. Enter acts on the pointed row, which on the update
prompt runs an installer, and what Esc skips is not stated. So the unread-dialog card, with its one
Escape, is their way out. As fixtures they would show that card, and `unread-dialog.test.ts` lists
every Codex screen that does, so they land together with that list. Their footers are pinned
byte-exact in `codex.test.ts` meanwhile.

## Codex 0.156.1 headless (captured 2026-09-26, herdr 0.9.0, no Herdr client attached, #294)

Byte-faithful `format:ansi` captures from a throwaway Herdr session whose server never had a client
attached, read the way the bridge reads a pane. Codex asks the terminal for its colours at start,
and with no client nothing answers. It then paints the status row's ` · ` separator with no SGR at
all and the composer with no `48;2;57;57;71` fill; the fields keep their colours, and the
placeholder is still SGR 2. Before #294 the acceptor refused a separator with no paint, so every
Codex started this way had no composer and the unread-dialog card sat over a live input box. A
client attached later does not repaint the row; a Codex started after a client has attached once
paints the 0.156.1 client shape above. Each file is cut to the rows from the header box down; the
update notice above it is left out. **No scrubbing was needed**: the sandbox folder is
`/tmp/i294-proj-codex`, and no username, hostname or session UUID is on the kept rows.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0156-headless-idle.txt` | Empty dim `› Ask Codex to do anything` with no fill, over `  GPT-6-Luna low · /tmp/i294-proj-codex` whose separator carries no paint. `composerReady` must be TRUE, the draft is null, and no unread-dialog card | `idle` |
| `codex--v0156-headless-draft.txt` | The same pane holding the typed draft `hello from the phone probe`. The draft reads back | `idle` |

## Codex 0.156.1 busy (captured 2026-09-26, herdr 0.9.0, harness canary)

Byte-faithful `format:ansi` captures from the harness canary's own Herdr session (M37/03, the `busy`
scenario), taken while Codex wrote a 500-word story. Each file is cut to the rows from the header
box down; the update notice above it is left out. **No scrubbing was needed**: the project folder is
`/tmp/collie-canary-project`, and no username, hostname or session UUID is on the kept rows.

While the first turn of a thread runs, the status row ends in one more ` · ` and a braille spinner
frame in a colour of its own. The canary saw `⠋` and `⠧`, two of the ten dots frames in the Codex
binary, and a different colour in each of three runs. The frame holds the place of the thread's
title: a few seconds later the same spot reads `Write a sheepdog story`, in the same colour. Before
this capture the frame was painted over as a starfield sparkle (see *Codex's Astra starfield*
below), the row then ended in a bare separator, and a busy Codex had no composer: the unread-dialog
card over the working pane, and a send refused as `blocked`. The spinner is now the row's tail, never
a field and never a sparkle, and only at the very end of a row that is already a whole status row
(`isStatusRow` in `lib/harness/codex/markers.ts`). With a draft in the box, Codex swaps the status row
for its queue hint.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0156-busy-streaming.txt` | The story mid-stream above the empty composer, over `  GPT-6-Luna low · /tmp/collie-canary-project · ⠧`. `composerReady` must be TRUE, the draft is null, no unread-dialog card, and the status strip keeps the spinner | `working` |
| `codex--v0156-busy-draft.txt` | Later in the same turn: the draft `a draft typed while codex works` in the box, and the status row replaced by `  tab to queue message … 100% context left`. The draft reads back as send evidence, the check the reply guard makes before it presses Enter | `working` |

## Codex 0.157.1 fullscreen (captured 2026-09-27, herdr 0.9.0, harness canary, #294)

Byte-faithful `format:ansi` captures from the harness canary's own Herdr session, running Codex
0.157.1 from a scratch npm prefix with a temporary `CODEX_HOME`. Each file is the whole screen the
canary saved, from the header box down. **No scrubbing was needed**: the project folder is
`/tmp/collie-canary-project`, and no username, hostname or session UUID is on the kept rows.

**The headline: 0.157.0 turned `tui.fullscreen_transcript` on by default.** In that layout the
status line gets a row of its own, and ONE key-hint row sits straight under it: `? for shortcuts`
with an empty box, `tab to queue message` with a draft while a turn runs, and a right-aligned
`⚠ 1 warning · f2 to view` notice when Codex has one. With a draft and no notice the hint row is
blank. When it was not blank, the status row was no longer the last row, so no default 0.157 pane
had a composer: the unread-dialog card over a live input box, and every send refused. The canary
failed every scenario (idle, drafts, sends, narrow) before the fix. The reader now takes one
indented row straight under the status row as the hint row (`isHintRow` in
`lib/harness/codex/markers.ts`). The dialogs keep the 0.156.1 shape: no status row, footer last.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0157-idle.txt` | Empty composer, the status row `  GPT-6-Luna low · /tmp/collie-canary-project`, and under it `  ? for shortcuts` plus the right-aligned notice. `composerReady` must be TRUE, no card | `idle` |
| `codex--v0157-idle-50.txt` | The same at 50 columns: the notice shortens to `⚠ 1 · f2` | `idle` |
| `codex--v0157-draft-notice.txt` | The two-line draft `Reply with only OK.` / `Second line of the message.`. The hint row holds only the notice, after a run of spaces. The draft reads back | `idle` |
| `codex--v0157-busy-streaming.txt` | The first turn of a thread mid-stream: the status row ends in the spinner frame `⠋`, the hint row under it | `working` |

## Codex 0.159.3 thread title (captured 2026-10-12, herdr 0.9.0, harness canary)

A `format:ansi` capture from the harness canary's own Herdr session, after the first reply of a
thread, cut to its last 33 rows. Once a thread has a title, Codex paints the status row as
`<path> ` in the path's colour, then `· ` unpainted, then the title: the space before the separator
carries the previous field's paint. Before the reader moved that space back onto the separator
(`rejoinSplitSeparators` in `lib/harness/codex/markers.ts`), the row was refused, so after the first
turn of every thread the pane had no composer, showed the unread-dialog card and refused every send.
The project folder is `/tmp/collie-canary-project`; the model name on the status row is set to
`gpt-5.6-sol`, as in the other Codex captures, and the bug does not depend on it. No username,
hostname or session id is on the kept rows.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0159-task-title.txt` | `Reply with only OK.` answered `OK`, the empty composer, and the status row `  gpt-5.6-sol low · /tmp/collie-canary-project · Generate task title`. `composerReady` must be TRUE | `idle` |
| `codex--resume-picker.txt` | Codex 0.159.3 `/resume`: `Resume a previous session`, filter rows, `  › 2d ago      Reply with OK` highlighted, the two-row `enter resume … esc exit …` / `… ↑/↓ browse` footer. Lifts as a menu: Up/Down, Resume (Enter), Exit (Escape). Visible-screen read 2026-10-15 in a throwaway Herdr session; the sessions listed are earlier canary runs | `blocked` |
| `codex--resume-picker-moved.txt` | Same picker after Down: the highlight on the second session, so the menu signature differs | `blocked` |

## Codex reporter capture (#294, 2026-09-27, macOS, Herdr 0.9.1, SCRUBBED)

The reporter's `herdr pane read <pane-id> --source recent --lines 200 --format ansi`, taken by
Codex from inside its own pane while it worked, so the screen is mid-turn. The Codex version is not
on the screen. It is the fullscreen layout above, and the hint row reads `← for agents · ? for
shortcuts`: Codex adds `← for agents` when the TUI is attached to a local Codex daemon (the
app-server socket under `CODEX_HOME`). **Scrubbed**: the chat between the first message and the
Working row is cut (it held a home path and a project name), and the project folder in the status
row now reads `~/Code/project`. The first message's echo band, the Working row, the composer band,
the status row and the hint row are byte-faithful, with the reporter's theme colours.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--reporter-294-busy-agents-hint.txt` | An echo `› herdr pane read …` band, `• Working (6s • esc to interrupt)`, the empty composer, `  GPT-6-Luna medium · ~/Code/project · Read recent pane output`, and `  ← for agents · ? for shortcuts` as the last row. `composerReady` must be TRUE, the lowest `›` row is the composer, no card | `working` |

## Codex reporter capture (#454, 2026-10-16, Fedora, Codex 0.163.0, Herdr 0.9.5, SCRUBBED)

A sanitized capture from the issue reporter's real Codex 0.163.0 pane under Herdr 0.9.5, an idle
composer with the status row last (no key-hint row under it). The session title is replaced by
`Example session`; no chat and no screenshot are in it. The status row carries the daemon hint on the
row itself, after the title field: `  GPT-6.1-Sol high · ~ · Example session · ← for agents`, the `←`
key bold and `for agents` in the separator's muted colour, then a right-aligned `⚠ 3 warnings · f2 to
view`. Collie 1.21.3 refused that row, so the pane had no composer and every send was refused as
"Type anyway?".

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0163-agents-hint-warnings.txt` | Codex 0.163.0, the reporter's pasted frame from issue 454 (not a `herdr pane read` of ours; session title replaced by `Example session`; the `idle` state is inferred from the empty composer). The empty composer band on a fill, then the status row as the last row. `composerReady` must be TRUE, the `›` row is the composer, no draft, no card | `idle` |

## Codex reporter capture (#317, 2026-09-28, macOS, Codex 0.158.0, Herdr 0.9.1, SCRUBBED)

The reporter's `herdr pane read <pane-id> --source recent --lines 200 --format ansi`, taken from
inside the Codex session while it worked, and redacted by the reporter (equal-display-width
placeholders, published in a gist with the exact bytes as Base64). **Cut further here**: only the
Working row and the composer band below it are kept, so none of the redacted chat is in the tree.
The kept rows are byte-faithful to the reporter's file, theme colours included.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--v0158-goal-notice.txt` | `• Working (5m 47s • esc to interrupt)`, the empty composer, and a status row whose third field carries the padding in its own purple before a right-aligned `Pursuing goal (17h 43m)` (a Codex `/goal`). `  ? for shortcuts` is the last row. Collie 1.14.x refused that row, so the pane had no composer: the unread-dialog card and every send refused. `composerReady` must be TRUE, no card | `working` |

## Codex mobile chrome (reconstructed 2026-09-03)

**Not a capture.** This one file is RECONSTRUCTED from the two rows reported in
[PR #144](https://github.com/AltanS/collie/pull/144), which were seen on a live Codex pane the
contributor could reach and this repo's capture hosts could not. It carries real ESC bytes in the
shape the report describes, and it is the ground truth for the labelled-rule clip only. It is still
the only file carrying a `─ Worked for … ───` row and Codex's old fill-painted diff rows, so it
stays until a capture shows both.

Two rows matter, and both are 100 columns wide:

- the **submitted user message**, padded to the terminal width and filled with the truecolor
  `48;2;240;240;240`. The mirror is authored in dark space and inverted under the light theme, so
  that fill lands near-black: a heavy full-width bar on a phone. The two diff rows beneath it carry
  their own backgrounds and must keep them.
- the **labelled separator** `─ Worked for 3m 12s ──…`, a short rule, a label, then a rule to the
  row's end. `blocks.ts` classifies that neutral structural row through shared `StyledLine.noWrap`
  and mutes only its decorative rule runs; the renderer clips it only while wrapping. Codex
  decoration remains fill-only.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `codex--submitted-fill-labelled-rule.txt` | Finished turn: the near-white submitted-message row, an assistant line, two coloured diff rows, the labelled `Worked for` rule, then the idle composer and the two-field status row | `idle` |

## Codex's Astra starfield

The same capture carries a second thing nobody asked it for: the model was `gpt-6-astra`, and Astra
paints a starfield over the composer band. It is braille glyphs (U+2800 to U+28FF), each one its own
segment with its own grey foreground, on the row above the prompt, after the placeholder, and on the
row under it. Before issue #245 the draft reader took those glyphs for typed text, so this idle
composer reported a stranded draft. The Codex chrome now paints any single braille glyph with its
own colour over with a space before it reads the composer; see `withoutSparkles` in
`lib/harness/codex/markers.ts`. One glyph is spared: a spinner frame that ends the status row after
a ` · ` (see *Codex 0.156.1 busy* above). The starfield in this capture draws only on the eight
single-dot glyphs `⠁⠂⠄⠈⠐⠠⡀⢀`, none of which is a spinner frame.

## Codex light fills (why the rule is luminance, not a value)

`codex--v0154-submitted-fill.txt` was captured to answer PR #144's open ask for a real buffer, and
it answered a second question on the way. The fill in it is `rgb(240,240,240)`, the value #144
reported — but a Codex 0.154.0 pane on the same host, same version, same `tui.theme`, same
workspace, paints `rgb(244,244,244)` on exactly these rows. That buffer is a real work session and
is not committed here; the four-level difference is pinned as a byte string in
[`codex.test.ts`](../../lib/harness/codex.test.ts) instead.

What makes one pane light on 240 and another on 244 is not established. That is the point: an exact
match is a list of the fills someone happened to see, and it fails silently. `lib/harness/light-fill.ts`
matches by luminance instead, and Codex's floor sits at 220 — every fill in this whole corpus is
either Codex's 240 band or 188 and below, so 220 stands in a 52-point gap. A capture that ever lands
inside that gap is the signal to argue the number again.

## Pi 0.85 working editor (reconstructed 2026-09-05)

**Synthetic/sanitized structural reconstruction, not a capture.** Derived from Pi 0.85.0
`CustomEditor`'s embedded `Working` top-border shape at 94 columns, its ANSI segmentation is
constructed. It contains no private transcript payload and claims no byte-faithful captured
provenance: it has a 94-column labelled rule, a 94-space editor row, and a 94-column bottom rule,
with no final newline. It pins the neutral structural clipping and decorative-rule refinement paths
under the raw fallback only; it is not evidence for an agent adapter or status grammar.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `pi--v085-working-editor.txt` | Working editor geometry: `── ⠴ Working ` followed by 81 rules, a padded blank editor row, and the bottom border | `working` |

## Grok corpus (live panes 2026-08-21–23)

Grok's composer is a rounded box at the tail: `╭─…─╮` / `│ ❯ … │` / `╰─ <status> ─╯`, then a blank and a key-hint row. The status run is opaque (display name, optional effort, optional permission mode). User-message bubbles use **square** corners (`┌ ┐ └ ┘`) and must never be read as the composer. **All identifying content genericized** per the repo's public-repo rule.

`grok--fresh-idle` and `grok--draft-single` are byte-faithful `pane.read format:ansi` captures from a sandbox pane on 2026-08-23 (Darwin temp-dir token length-preserved). The remaining Tier-1 chrome files (`grok--draft-wrapped`, `grok--working`, `grok--done`, `grok--user-bubble`) are **structure fixtures**: plain UTF-8, LF, no ESC. Live Grok splits the bottom-border status into three SGR runs (rule, status, rule); that shape is pinned in [`grok/markers.test.ts`](../../lib/harness/grok/markers.test.ts) against a reconstructed ANSI buffer from a 2026-08-21 probe. Dialog captures below **are** byte-faithful `format:ansi` from a sandbox pane the same day.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `grok--fresh-idle.txt` | Empty `│ ❯ │` box, status in the bottom border, idle hint row (`Shift+Tab:mode`). Byte-faithful `format:ansi` 2026-08-23 | `idle` |
| `grok--draft-single.txt` | Stranded one-line draft `testing stuff` on the ❯ row; hint bar adds `Enter:send`. Byte-faithful `format:ansi` 2026-08-23 | `idle` |
| `grok--draft-scrollbar.txt` | Grok Build 1.0.46 on macOS, 2026-10-08: byte-faithful composer tail from the live Collie API after pasting a 40-line test draft without submitting. Only lines 21–40 are visible, with a separately styled `█` scrollbar inside the right frame. That rail is not message text; a literal typed block glyph must remain. The prompt row is outside the bridge's six-row binding window, so the existing `composerPrompt` returns null while `composerReady` stays true | `idle` |
| `grok--draft-scrollbar-partial.txt` | Grok Build 1.0.46 on macOS, 2026-10-08: byte-faithful composer tail from an isolated live bridge after the real guarded reply path pastes 40 numbered lines and a final instruction. Lines 26–40 and the instruction remain visible; the separately styled rail begins with `▁` and continues with `█`. The original full-block-only reader returns stalled without submitting. The prompt lies outside the existing bridge binding window | `done` |
| `grok--draft-wrapped.txt` | Draft wrapped onto a continuation row inside the box | `idle` |
| `grok--model-picker.txt` | Grok Build 1.0.46, macOS, 2026-10-08: byte-faithful `/model` completion-list tail, with the pointer on Grok 4.7, the four-row counter, composer and Enter hint. No identifying paths. The verified recipe is in [MODEL_PICKER_NOTES.md](../../lib/harness/grok/MODEL_PICKER_NOTES.md) | `idle` |
| `grok--model-picker-moved.txt` | Same live list after Down moves the pointer to Grok 4.7 Fast, without choosing a model | `idle` |
| `grok--model-window.txt` | Second `/model` stage, 256k pointed, two visible rows; Enter on the model inserted its name and opened this list | `idle` |
| `grok--model-window-moved.txt` | Same live window list after Down points at 500k, without submitting | `idle` |
| `grok--model-effort.txt` | Third `/model` stage, High pointed, four visible rows; Enter on 256k inserted the window and opened this list | `idle` |
| `grok--model-effort-moved.txt` | Same live effort list after Down points at Medium, without submitting; the captured pair must preserve identity while rejecting stale taps | `idle` |
| `grok--output-scrollbar.txt` | Grok Build 1.0.46 on macOS, 2026-10-08: tail of the live browser-send capture, from the code reply through the composer, byte-faithful except one status line, whose text was replaced with neutral text of the same width; its ANSI styling is unchanged. The code keeps its rgb(28,28,28) surface; the right-edge track is a separate `█` segment with foreground and background rgb(25,25,25), preceded by uncoloured rgb(20,20,20) canvas padding. A dark block following coloured message text must remain. Its empty viewport rows and full terminal-width padding must not inflate the wrapped phone mirror. Original screen rows remain intact for grammar and guard probes | `done` |
| `grok--working.txt` | Mid-turn; empty box; working hint row under the box | `working` |
| `grok--v1.0.77-idle-optin--w120.txt` | Grok Build 1.0.77, harness lab 2026-11-16, scratch tmux at 120 columns: the welcome card, then the `Help improve Grok` opt-in card with `[Opt out] [Opt in]` right over an empty box. Typing goes into the box while the card stands, so it reads free. The `[Opt in]` choice was never answered | `idle` |
| `grok--v1.0.77-done--w120.txt` | Same lab: the end of two turns (`pong`, then the queued `ping`), `Worked for 3.5s` over an empty box | `idle` |
| `grok--v1.0.77-draft-wrapped--w61.txt` | Same lab at 61 columns: a typed draft wrapped onto four rows. Before `idle.frame.ownPrompt` the `❯` on the prompt row and the wrapped rows under it read as a pointed list, so the box read `unreadable` | `draft` |
| `grok--v1.0.77-draft-wrapped--w80.txt` | The same draft at 80 columns, three rows; read `unreadable` before `ownPrompt` too | `draft` |
| `grok--v1.0.77-draft-six-rows--w120.txt` | A pasted single line of 120 words (no fold) wrapped onto six rows at 120 columns | `draft` |
| `grok--v1.0.77-draft-lines--w61.txt` | A draft typed with Ctrl+J between lines, one line blank, at 61 columns | `draft` |
| `grok--v1.0.77-paste-fold--w120.txt` | A bracketed paste of 30 lines: the box holds `[Pasted: 30 lines]` (1.0.77 folds four lines and more, with a colon), and a preview card stands over the box until the next key. One Backspace removes the whole fold | `draft` |
| `grok--v1.0.77-slash-ghost--w120.txt` | `/stat` typed: the slash list between two rules over the box, and the box paints the rest of `/statusline` after the typed text in grey `rgb(108,108,108)`, read as blank through `idle.inlineHint`. A user skill row in the list was replaced with neutral text of the same length | `popup` |
| `grok--v1.0.77-running--w120.txt` | A turn in flight: the spinner row `⠋ Waiting for response… 0.6s … [stop]` over the opt-in card, and the hint row `Shift+Tab:mode │ Ctrl+c:cancel │ Ctrl+x:shortcuts` under the box (1.0.41 said `Esc:cancel`) | `running` |
| `grok--v1.0.77-running-draft--w120.txt` | A draft typed in a turn: the hint row says `Enter:queue │ … │ Ctrl+c:cancel │ Enter Enter:send now` | `running` |
| `grok--v1.0.77-queued--w120.txt` | Scratch Herdr, 2026-11-16: Collie's send into a running turn, queued: `▾ Queued 1` and `#1 Answer with the single word pong.` right over the empty box, the hint row `Enter:send now │ … │ Ctrl+;:queue`. The text ran after the turn | `running` |
| `grok--v1.0.77-model-picker--w61.txt` | `/model` at 61 columns: the list between two rules, the box holding `/model <model> [window] [effort]` | `blocked` |
| `grok--v1.0.77-settings--w61.txt` | `/settings` at 61 columns: the settings panel over the whole screen, the box hidden | `blocked` |
| `grok--v1.0.77-trust--w80.txt` | Grok Build 1.0.77 started in an EMPTY new folder at 80 columns: the trust prompt shows there too (1.0.52 showed it only where the folder held something for Grok to load). The home part of the path was replaced with one of the same length | `blocked` |
| `grok--startup.txt` | Fresh-session welcome screen: banner box (logo, menu) above an idle composer whose under-box row is the bare `[stable]` channel chip, not the hint bar. composerReady must be TRUE. Byte-faithful `format:ansi` 2026-08-22 | `idle` |
| `grok--welcome-card.txt` | Grok Build 1.0.52, signed in with an API key: the changelog welcome card sits right on top of the composer with no `Tip:` row between, and the under-box row reads `Logged in with API key  │  [stable]`. composerReady must be TRUE. Visible-screen `format:ansi` read 2026-10-15 in a throwaway Herdr session; the cwd row became `/tmp/collie-grok-sandbox` and the model label `mini` | `idle` |
| `grok--slash-popup-exact.txt` | Grok Build 1.0.52, `/statusline` typed: the slash-command popup between two rules right on top of the composer, `❯ /statusline` highlighted. The box stays live and the draft reads `/statusline`. Visible-screen read 2026-10-15; a local hook notice above was blanked and the cwd row became `/tmp/collie-grok-sandbox` | `idle` |
| `grok--model-arg-hint.txt` | Grok Build 1.0.52 after the harness bar's Model button: the model list between two rules over the composer, and the box holding `❯ /model <model> [window] [effort]`, the hint in grey `rgb(108,108,108)`. The draft reads `/model`; the list is not a slash popup, so composerReady is FALSE. Visible-screen read 2026-10-15 by the harness canary's bar scenario; a local hook notice above was blanked, the cwd row became `/tmp/collie-grok-sandbox` at the same width, and the model label `mini` | `idle` |
| `grok--slash-popup-partial.txt` | Hand-built from the capture above: the box holds `/stat` while `❯ /statusline` stays highlighted, the shape a partial command takes (live, `/stat` highlighted another command). Enter would run the highlighted row, so the draft must not read `/stat` | `idle` |
| `grok--trust-prompt.txt` | Grok Build 1.0.52 started in an untrusted folder that holds a project skill (`.agents/skills`): under the logo, `Do you trust the contents of this directory?`, the directory, a two-row warning, then `Yes, proceed  y` and `No, quit  n`, the version chip alone below. Lifts as a trust card, `y` and `n` each sent alone: live 2026-10-15, `n` quit to the shell and `y` went on to the composer and wrote the folder into the throwaway `trusted_folders.toml`. A folder with nothing for Grok to load showed no prompt. Recent-buffer read in a throwaway Herdr session with a moved GROK_HOME; the truncated scratch path became `/tmp/collie-grok-sandbox` at the same width | `blocked` |
| `grok--done.txt` | Square user-message bubble ABOVE an idle composer — the bubble must survive the strip | `idle` |
| `grok--user-bubble.txt` | Torn frame: square bubble, no composer. `locateComposer` must return null | — |
| `grok--permission-rm.txt` | Bash `rm` permission card at the tail; `●` on option 1 (always-approve). Composer replaced. Byte-faithful `format:ansi` 2026-08-21 | `blocked` |
| `grok--permission-rm-moved.txt` | Same card, `Tab` once, `●` on option 2 (Yes, proceed) | `blocked` |
| `grok--permission-rm-feedback.txt` | Same card, `●` on option 3 (reject / type feedback). Digit 3 live-probed: rejects immediately; emitted as No, reject | `blocked` |
| `grok--permission-edit.txt` | File-write permission card, FOUR options (`1` always-approve, `2` allow-all-edits-this-session, `3` Yes, `4` No, reject); footer `1/4:select`. Digits 3 and 4 live-probed 2026-08-22 (3 confirms once, does not persist; 4 rejects immediately). Byte-faithful `format:ansi` | `blocked` |
| `grok--plan-approval.txt` | Plan preview above a composer with placeholder `Build anything`; footer `a:approve` / `q:quit plan`. Byte-faithful `format:ansi` 2026-08-21 | `blocked` |
| `grok--ask-color.txt` | `ask_user_question` card: three color options + `z` free-text; footer `Tab:next answer`. Digit `2` live-probed as submit. Composer replaced | `blocked` |
| `grok--ask-color-moved.txt` | Same card after `Tab` | `blocked` |
| `grok--ask-wizard-q1.txt` | Two-question ask, step `[1/2]` Which layout?; `Enter:select` | `blocked` |
| `grok--ask-wizard-q2.txt` | Same questionnaire, `[2/2]` Dark mode?; `Enter:submit` | `blocked` |
| `grok--ask-multi.txt` | Checkbox ask (`[ ]`). Digit submits — stay raw | `blocked` |
| `grok--ask-multi-checked.txt` | Same card, Pepperoni `[x]` after Tab+Space | `blocked` |
| `grok--ask-size.txt` | Two-option radio + `z` row | `blocked` |
| `grok--ask-z-focused.txt` | `z (●) ❯` empty; footer `Esc:back` | `blocked` |
| `grok--ask-z-typed.txt` | `z (●) ❯ med` | `blocked` |
| `grok--ask-esc-park.txt` | Card still up; footer `Tab/Space:question`. Bare digit probed 2026-08-22: silently swallowed; adapter emits `["Tab","N"]` (Tab re-enters, probed 2x) | `blocked` |
| `grok--ask-z-parked.txt` | Esc from a focused `z`: z row repaints idle, footer says `Tab:next answer`, but inner hint reads `Enter:edit` — keyboard still on the free-text field; a digit TYPES (probed 2x). Buttons must lock. Byte-faithful `format:ansi` 2026-08-22 | `blocked` |
| `grok--plan-tab-prompt.txt` | Plan review after `Tab:prompt`; composer empty; footer `Tab:plan` / `Esc:back` | `blocked` |
| `grok--plan-request-changes.txt` | Same geometry after `s` (request changes = type in composer) | `blocked` |
| `grok--reporter-294-draft-newline-hint.txt` | Grok Build 1.0.41 (macOS, Herdr 0.9.1), the reporter's `format:ansi` capture from issue #294 with the project path replaced by an equal-length `~/src/grok-demo`. A new top bar (`main <path> … 3.0K / 200K │ [Dashboard]`), a one-line draft in the box, `grok-4.7 · always-approve` in the bottom border, and a draft bar that adds `Shift+Enter/Opt+Enter:newline`. Collie 1.14.0 and earlier lost the box on that chord list, so every send from the phone failed after typing. `composerReady` must be TRUE and the draft reads back | `idle` |
| `grok--reply-table-scrollbar.txt` | Grok Build 1.0.46 (macOS, Herdr 0.9.0, 130 columns), 2026-10-08, throwaway pane: a long reply ending in a two-column table whose cells Grok wraps, with the separately styled `█` scrollbar at the end of every lower row, divider rows included. The reply's text is in `latest-reply.test.ts`. The `█` hid the divider rows from the table reorder, so the full-reply card read the reply as off-screen. Sanitized: the project path and one name in a hook warning were replaced with equal-length neutral text | `done` |
| `grok--reply-table-highlighted.txt` | Same pane and reply minutes later, while Grok highlighted the message: a box round the whole message (`┆` at its top, `└ … ┘` at its foot) adds a vertical at each end of every table row. Rows with two more verticals than the table's own dropped out of the reorder. Same sanitization | `done` |


## Corpus (captured 2026-07-04, Claude Code TUI as of that date)

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `claude--working.txt` | Mid-turn: `●` text blocks, `⎿` results, `✻` spinner with elapsed/tokens, `※` recap line, `❯` user echo, statusline | `working` |
| `claude--fresh-idle.txt` | Fresh session: empty input box between rules, statusline, usage-limit banner, shell MOTD scrollback above | `idle` |
| `claude--done.txt` | Completed turn: `⏺ Write(hello.txt)` call, `⎿` result, `●` summary, idle input box | `done` |
| `claude--trust-prompt.txt` | Folder-trust dialog: `❯ 1. Yes… / 2. No…`, "Enter to confirm · Esc to cancel" | `blocked` |
| `claude--trust-prompt-unnumbered.txt` | The SAME dialog on Claude Code 2.1.278 (captured 2026-09-22, 120 columns, sanitised length-preservingly: the shell prompt's username and hostname only): the rows lost their numbers and the pointer parks on the QUIT row — `❯ No, exit` / `  Yes, I trust this folder`, same "Enter to confirm · Esc to cancel" footer. Lifted by the pointed-list arm of the prompt-select grammar ([ADR 0055](../../../../.adr/0055-a-pointed-list-is-walked-then-confirmed.md)): a tap is the arrow walk from the pointer plus Enter, and no digit is synthesised because the screen printed none | `blocked` |
| `claude--select-menu.txt` | AskUserQuestion: chip line, question, numbered options **with description sub-lines**, "Type something." free-text row, separated "5. Chat about this", "Enter to select · ↑/↓ · Esc" footer | `blocked` |
| `claude--select-multi.txt` | **Multi-question** AskUserQuestion: a stepper header `←  ☒ Focus area  ☐ Scope  ☐ Workflow  ✔ Submit  →` above the current question, "Tab/Arrow keys to navigate" footer. prompt-select deliberately BAILS on this; since T7 the wizard grammar (`grammar/wizard.ts`) claims it | `blocked` |
| `claude--permission-edit.txt` | Edit permission: diff preview, "Do you want to create hello.txt?", `❯ 1. Yes / 2. Yes, allow all edits… (shift+tab) / 3. No`, "Esc to cancel · Tab to amend" | `blocked` |
| `claude--permission-bash.txt` | Bash permission: command + explanation, "This command requires approval", "Do you want to proceed?", scoped don't-ask-again option, "… · ctrl+e to explain" | `blocked` |
| `claude--plan-approval.txt` | ExitPlanMode: plan text, "…ready to execute. Would you like to proceed?", 4 options with hint sub-lines, "ctrl+g to edit in nano · <plan path>" footer | `blocked` |
| `claude--plan-approval--numbered-body.txt` | Plan approval whose plan BODY lists numbered steps ("1. Title / 2. … / 5. TODO stub") inside the option-scan window: the menu is the trailing `1,2,3,4` suffix, body rows drop out (regression fixture for the body-list bug) | `blocked` |
| `claude--plan-approval--feedback-focused.txt` | Plan approval with the **feedback input FOCUSED** (`❯` on `4. Tell Claude what to change`, box empty). Claude routes every digit into that field as text while it has focus, so no answer row can be pressed — the model carries `feedback.focused`, the renderer locks every button behind a banner, and `lib/prompt-action.ts` refuses to write (choreography in [`PLAN_FEEDBACK_NOTES.md`](../../lib/grammar/PLAN_FEEDBACK_NOTES.md)) | `blocked` |
| `claude--plan-approval--feedback-typed.txt` | The same dialog after typing into that input and arrowing OFF it: row 4 reads `use a guard clause instead` — the user's own words as the label — with `❯` back on row 3. The digits answer normally here, and only the row's static `shift+tab to approve with this feedback` description keeps it from being up-levelled into a live `keys:["4"]` button carrying that sentence. Collie will not type into a non-empty box (the caret resets to position 0 on re-entry, so it would PREPEND), so the block shows the text read-only | `blocked` |
| `claude--plan-approval--feedback-wrapped.txt` | A 185-character value in that input, **wrapped** onto a continuation line with `❯` arrowed off. The row re-flows rather than windowing, so the value is rebuilt from the label plus the lines above the hint — and those lines push the footer far enough from the options that `MAX_FOOTER_GAP` needs an allowance or the whole dialog stops parsing (it did, before this was measured) | `blocked` |
| `claude--plan-approval--three-row.txt` | The same dialog on an install with `showClearContextOnPlanAccept` **off**: two answers and the input at row **3**, not 4. Pins that nothing keys on a fixed option count or a fixed feedback key | `blocked` |
| `claude--plan-approval--three-row-focused.txt` | Its pair, captured one keystroke later — `3` was sent and nothing else. The ONLY on-screen difference is where `❯` sits, which makes the two together the real-capture proof that `coreSignature` survives the feedback flow's own first write while `signature` does not | `blocked` |
| `claude--select-multiselect-single.txt` | **Single-question multiSelect** AskUserQuestion: checkbox `[ ]` options under a `←  ☐ Toppings  ✔ Submit  →` stepper, "Enter to select · ↑/↓ · Esc" footer. Lifted to a `multi-select` block — the verified interaction is **DIGIT N toggles option N** (pointer-independent); the closed-loop Submit macro walks the pointer to Submit and confirms | `blocked` |
| `claude--select-multiselect-checked.txt` | Same dialog **mid-selection**: some boxes `[✔]` (Mushrooms, Olives), the stepper's question chip flipped to `☒` (answered). Exercises the checked-glyph lift (`[✔]`/`[x]`/`[✓]` → `checked: true`; terminal is source of truth) | `blocked` |
| `claude--select-multiselect-review.txt` | The multiSelect **review/confirm** screen: `←  ☐ Toppings  ✔ Submit  →` stepper, "Ready to submit your answers?" over `❯ 1. Submit answers / 2. Cancel`, with a `⚠ You have not answered all questions` line (`incomplete`). Lifts the `review` phase (submit = key `1`, cancel = key `2`) | `blocked` |
| `claude--workflow-view.txt` | Claude Code 2.1.285's **dynamic-workflow view**, captured 2026-09-30 at 226 columns from a throwaway `/tmp` lab run, paused with `p`. A two-pane box: five phases on the left with a partial `3 Verify the classification 1/3`, the running agent on the right with its model and token count. The lid is TITLED (`╭ Phases ───┬ Read the corpus · 1 agent ───╮`), so the floor's `┴` is what anchors the table run. The screen of [discussion #301](https://github.com/AltanS/collie/discussions/301): before [ADR 0072](../../../../.adr/0072-a-two-pane-box-pans.md) every `│ … │` row of it was CLIPPED on a phone, which is why the report shows a band of stacked rules and a `· 74…` cut off the right edge. Nothing in it is this machine's: the workflow's name, phases and agent labels were all authored for the lab | `working` |

## In-flight send / self-race corpus (captured 2026-07-18, `collie-demo` sandbox pane)

Captures of the ~350ms window where the composer's own reply sits on the `❯` line before the
bridge presses Enter — the frame `extractInputDraft` misreads as a stranded draft. The fix suppresses
it two ways (cross-poll stabilisation + match-last-sent), so these anchor the parse behaviour those
guards lean on (`web/src/hooks/use-terminal-draft.ts`, `web/src/lib/harness/claude/chrome.test.ts`).

| Fixture | State / what's in it |
|---|---|
| `claude--send-inflight.txt` | `/rename` typed, Enter not yet sent: the slash-autocomplete menu above a `❯ /rename` box at the tail — `extractInputDraft` reads `"/rename"` (the transient false positive) |
| `claude--rename-resolved.txt` | A poll later: the command submitted (`✢ Thundering…` spinner), the box line cleared back to bare `❯` — `extractInputDraft` reads `null` |
| `claude--draft-wrapped.txt` | A long stranded draft that soft-wraps onto continuation lines inside the box (`❯ …` + 3 indented lines). Regression fixture: the multi-line box must still strip off the mirror (it used to stay visible), and `extractInputDraft` folds the continuations back into one space-joined line |
| `claude--draft-paste-placeholder.txt` | A send long enough to trip Claude's paste heuristic: the box holds `❯ [Pasted text #3 +3 lines]` — Claude's own token, not our words — which is why the #34 guard could never verify a long message ([`.adr/0010`](../../../../.adr/0010-long-sends-are-verified-via-the-paste-placeholder.md)). Still ordinary composer chrome: an input box with a draft, `composerReady` true, no dialog. **Derived** from `claude--draft-wrapped.txt` (its four draft rows replaced by the token line; every other byte carried over) |

## Background-agents footer corpus (structure from real panes 2026-07-19, SANITIZED)

A newer Claude Code UI paints a "background agents" footer BELOW the statusline/hint — a blank line,
a bold `● main` header, then one `◯ <agent> <task…> · ↓ <tokens>` row per background agent. Those
extra lines broke `locateInputBox` (it tolerated only the statusline window), so the whole box stayed
visible on the mirror **and** no draft chip surfaced. Byte-faithful SGR/CRLF structure taken from real
panes; **all identifying content genericized** (paths, session/agent names, tasks, tokens) per the
repo's public-repo rule. The parser tolerates the footer as chrome by POSITION (a blank-separated
non-blank run below the statusline), never by content.

| Fixture | State / what's in it |
|---|---|
| `claude--draft-footer-empty.txt` | Empty `❯` box with the footer below it — box + statusline + hint + footer all strip; `extractInputDraft` → `null` (no chip) |
| `claude--draft-footer-single.txt` | A single-line stranded draft on the `❯` line, footer below — draft recovered, box + footer stripped |
| `claude--draft-footer-wrapped.txt` | A wrapped multi-line draft, footer below — continuations folded back into one line, whole box + footer stripped |
| `claude--footer-pointed-agent.txt` | **Derived** from a live pane, Claude Code 2.1.293 (herdr 0.9.3, 2026-10-08): the transcript above the box was cut, and the draft plus the agents' names, tasks and timings were genericized width-preservingly; the box, statusline and footer rows keep their captured bytes. Its SECOND agent row carries the active-agent pointer (`❯ ◯ worker:fix …`) — the shape that used to take the whole box down |

Claude Code 2.1.293 paints `❯` on the ACTIVE agent's footer row. That row is a frame mark the locator
steps over (it is the lowest `❯`-led row), and `steppedMarksAreOwned` used to require every stepped
mark to sit INSIDE the statusline run — the pointed row sits in the footer below it — so the walk was
refused and `hasInputBox` answered false: no box, no draft chip, and a send from the phone typed its
text and then never submitted (2026-10-08, four such sends in the operator's audit log). The ownership
check now owns the statusline run AND the footer run `walkStatusline` peeled below it.

## Generic-menu corpus (captured 2026-08-05, sandbox pane; decision in [`.adr/0009`](../../../../.adr/0009-a-generic-menu-is-driven-by-the-keys-it-names.md))

Claude Code's `/model` picker — a full-screen modal that is **not** an AskUserQuestion dialog: no
`Enter to select` footer, numbered rows that no grammar may turn into digit buttons (a digit here
confirms **and** saves the user's default for new sessions), and **no input box at the tail**, which
is why a composer send used to be typed straight into it. Claimed by the last-resort footer grammar
(`grammar/menu.ts`), which runs only after all four specific detectors decline.

| Fixture | State / what's in it |
|---|---|
| `claude--menu-model-picker.txt` | Picker open, `❯` on row 1: title `Select model`, five numbered rows with description columns, an `◐ Medium effort ←/→ to adjust` row, and the key-hint footer `Enter to set as default · s to use this session only · Esc to cancel`. Lifts a `menu` block with three actions + Up/Down + Left/Right |
| `claude--menu-model-picker-moved.txt` | The same picker after `2×Down` (`❯` on row 3) — same title and actions, **different signature**. The race-guard fixture: a committing key must refuse a tap on the earlier render, an arrow must not |
| `claude--menu-model-picker-dismissed.txt` | After `Esc`: the ordinary input box + statusline are back. The **negative control** — its statusline is `·`-separated like a key-hint footer, so only the input-box gate keeps it raw |
| `claude--menu-effort-slider.txt` | The `/effort` slider (82 × 49, promoted from `claude-lab--menu-effort-slider--w82.txt`): a full-width rule, the title `Effort`, a `───` scale with a `▲` marker and a row of labels, **no numbered options**, and the key-hint footer `←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`. Its footer phrase used to file it as the folder-trust prompt and silence the generic menu ([`.adr/0053`](../../../../.adr/0053-an-unread-dialog-still-has-a-way-out.md)); it now lifts a `menu` block titled `Effort` with Enter (Confirm), `s` (This session only), Escape (Cancel) and the Left/Right arrows labelled with the value under the `▲` — `xhigh` here |
| `claude--menu-effort-slider--w120.txt` | The same slider at 120 × 49, captured 2026-09-21 from a fresh isolated config with `/effort` opened and no arrow pressed, so its value is `high` where the 82-column file reads `xhigh`. It is the position-independence fixture: the labels sit at other columns and the Effort grammar still names the value. **Wider, not narrower, on purpose** — Claude lays the slider out as a flex row, so under about 86 columns the scale and the footer both wrap, the labels break mid-word, and the screen names no keys on one line. 40 and 60 columns were captured and discarded then; they are back below as `--w40` and `--w60`, because the grammar reads the wrapped shape too since 2026-09-22 |
| `claude--menu-effort-slider--w132.txt` | The same slider at 132 columns, captured live 2026-09-22. **Cropped to the dialog**: the file holds three blank rows, then the region's opening rule down to the footer, and nothing above it. The transcript this dialog opened over was the operator's own work and does not belong in a public repo, so it was cut rather than scrubbed; the kept rows are byte-identical to the capture. It is the WHOLE-SCALE fixture: six levels `low medium high xhigh max ultracode` on one label row, a `┆` divider in the track before `ultracode`, and a second label row `xhigh + workflows` under it that the grammar ignores because only the first non-blank row under the marker is the label row. The marker stands over `medium`, so `nav.leftRight` reads `label: "medium"` with all six in `values`, and the card renders one tappable chip per level ([`.adr/0054`](../../../../.adr/0054-a-printed-scale-is-tappable.md)) |
| `claude--menu-effort-slider--w80.txt` | The same slider at 80 × 40, captured live 2026-09-22 on Claude Code 2.1.278. **The narrowest width that still renders whole**: one label row with all six levels, one track row, one footer row. It is the control for the two wrapped captures below — same session, same reading, `label: "medium"` with all six in `values` — so a difference between it and them is the wrap and nothing else. The whole 40-row capture is kept, welcome banner included; the pane held no transcript above the dialog, so there was nothing to crop and nothing to scrub. Plain text: this capture carries no SGR bytes |
| `claude--menu-effort-slider--w60.txt` | The same slider at 60 × 40, captured live 2026-09-22. **Wrapped three ways at once.** `Faster` and `Smarter` break mid-word, the track runs over TWO rows with the `▲` on the first, three of the six levels break into a head and a fragment printed under it in the same column (`mediu` over `m`, `hig` over `h`, `ultracod` over `e`), and the footer runs over two rows. The grammar steps over the second track row, rebuilds each level from its two halves, and joins the footer rows back before parsing them, so it reads the same six levels and the same three keys as the 132-column file. `xhigh + workflows` sits two rows below the labels and stays out of `values`. Same whole-capture and plain-text notes as `--w80` |
| `claude--menu-effort-slider--w40.txt` | The same slider at 40 × 40, captured live 2026-09-22, and **the most wrapped shape there is**: ALL SIX levels break in two (`lo` over `w`, `medi` over `um`, `ultra` over `code`) and the footer runs over THREE rows. Everything else reads as at 60 columns, which is the point of having both — the merge is alignment, not a label list. Same whole-capture and plain-text notes as `--w80` |
| `claude--menu-effort-slider--w80-low.txt` | 80 × 40, `low` selected, captured live 2026-09-22: lifts exactly as `--w80` does, `label: "low"` |
| `claude--menu-effort-slider--w80-ultracode.txt` | 80 × 40, `ultracode` selected, captured live 2026-09-22: lifts exactly as `--w80` does, `label: "ultracode"` |
| `claude--menu-effort-slider--w60-low.txt` | 60 × 40, `low` selected, captured live 2026-09-22: wraps and rebuilds exactly as `--w60` does, `label: "low"` |
| `claude--menu-effort-slider--w60-ultracode.txt` | 60 × 40, `ultracode` selected, captured live 2026-09-22: **lifts**, with the marker over `ultracode` and all six levels. With `ultracode` selected the dialog repaints flush-left and unwrapped, and the footer runs onto a second row the TERMINAL broke at column 0 rather than Claude's flex wrap: the first row ends at column 57 of 60 and `only` could not follow it. It is the evidence for `readKeyHintFooter`'s soft-wrap exception — an indent-0 continuation joins the block when the row above had no room for its first word — so the three footer keys and the `←/→` phrase all survive the join |
| `claude--menu-effort-slider--w40-low.txt` | 40 × 40, `low` selected, captured live 2026-09-22: **declines.** At 40 columns with the marker leftmost Claude draws no `▲` at all — `low` is marked by colour alone — so no grammar lifts the screen and the unread-dialog card shows instead |
| `claude--menu-effort-slider--w40-ultracode.txt` | 40 × 40, `ultracode` selected, captured live 2026-09-22: **declines.** A genuine Claude Code 2.1.278 render glitch — labels truncated (`xhigh      m`), no marker, no divider — so the Effort grammar declines and the generic `menu` grammar lifts with Cancel only |
| `claude--menu-resume-picker--w120-first.txt` | The `/resume` session picker at 120 × 40, captured live 2026-09-22 on Claude Code 2.1.278 in `/tmp/resume-lab`, pointer on the first of four sessions. Lifts as a `prompt-select` list (resume.ts, ADR 0058): four sessions, each with its meta row as the description, the pointed one sending Enter and the rest walking Down, then Cancel. The footer wraps onto two rows and never names Enter or the arrows |
| `claude--menu-resume-picker--w120-third.txt` | The same picker, pointer on the third session: the rows above walk Up, the row below walks Down. With `w120-first` it is the walk pair of this grammar (`harness/walk-pairs.ts`): the pointer moved and four ages ticked (`44 seconds ago` against `1 minute ago`), which `coreSignature` blanks |
| `claude--menu-resume-picker--w120-search.txt` | The same picker with `hi` typed into the search box: one match, **no pointer glyph**, and the footer changes to `Type to Search · Enter to select · Esc to clear`. The single session sends Enter; the Esc row reads Clear |
| `claude--menu-resume-picker--w60-first.txt` | 60 × 40, pointer on the first session: the footer wraps onto three rows and still reads whole. The weekly-limit banner above the dialog is kept |
| `claude--menu-resume-picker--w80-second.txt` | 80 × 40, pointer on the second session |
| `claude--menu-resume-picker--w120-all-sanitized.txt` | **Sanitized.** The Ctrl+A all-projects view at 120 × 40: title `Resume session (1 of 50)`, a `now` age on the first row, a project path on every meta row, and a `↓` scroll marker in the pointer column of the last visible row, which is still a session. The capture listed real paths and session titles from other repositories; each one outside `/tmp/resume-lab` was replaced by an invented string of the same length, so every row keeps its width |
| `claude--v2303-menu-resume-picker--w119-first.txt` | **Sanitized.** The in-session `/resume` picker on Claude Code 2.1.303 at 119 × 40, captured 2026-10-19 with `herdr pane read --format ansi` from a throwaway lab tab (no client shows it, so Herdr kept it at 119 columns). The project has more sessions than fit, so the title counts the pointer, `Resume session (1 of 50)`, and the last visible row carries the `↓` marker. Pointer on the first of eight sessions. The project name, two issue references and two session titles were replaced by strings of the same length (`sample-workspace`, `sample/forge1#…`) |
| `claude--v2303-menu-resume-picker--w119-second.txt` | The same picker after one Down: the pointer on the second session and the title `Resume session (2 of 50)`. Before 2026-10-19 the title was the card's question, so the verify read of a walked tap refused this screen `ask_mismatch`; `coreSignature` now blanks the pointer's place and keeps the total, and the card's title drops the counter. With `w119-first` it is a walk pair (`harness/walk-pairs.ts`) |
| `claude--v2303-menu-resume-picker--w160-first.txt` | The same picker at 160 × 45, the incident's pane width, captured from a detached tmux session (`tmux new-session -x 160 -y 45`, `capture-pane -e -p`: 256-colour SGR, LF, one trailing blank row). It lists the lab's own cancelled session (`cd89bf4c`, untitled) first, and ten sessions fit. Same sanitization |
| `claude--v2303-menu-resume-picker--w160-second.txt` | The 160-column picker after one Down: `Resume session (2 of 50)`, the pointer on the second session. A walk pair with `w160-first`, and the screen of the bridge's `ask.test.ts` incident case |

## Slash-autocomplete corpus (captured 2026-09-01, Claude Code v2.1.257, live pane)

Claude Code's **command-completion popup** — the run of rows it paints directly under the input
box's bottom border while the draft is still a partial slash command. It is the picker's opposite
number: the input box is **live** underneath it, so this is composer chrome plus a list, never a
modal. Read by `harness/claude/autocomplete.ts` and classified as the input box's tail by
`locateInputBox`, because the run is far taller than `MAX_STATUS_LINES` and used to hide the box
behind it — `composerReady` false, every send stalled, the whole 220-column grid soft-wrapped onto
the phone. Since ADR 0048 the box is found by its own frame first, so a popup row the grammar cannot
read no longer hides it. Selection inside the popup is **SGR-only** (the highlighted row is byte-identical to its
neighbours), so the grammar matches on shape and never on colour.

| Fixture | State / what's in it |
|---|---|
| `claude--autocomplete-slash-long.txt` | `/model` typed on a machine with many skills: 23 popup rows — 17 entries at a description column of 43, six of whose blurbs wrap onto a continuation row. **No statusline and no key-hint footer**: while the popup is open the run reaches the last line of the screen. The capture the bug was diagnosed from |
| `claude--autocomplete-slash-short.txt` | The 3-row shape (`/re` → `/rename`, `/resume`, `/release-notes`) at a description column of 23, first row highlighted. **Derived**: written to the same layout and SGR palette as the long capture, at a width that fits the page |
| `claude--autocomplete-slash-clipped.txt` | `/model` typed on an **82-column** pane: 27 popup rows, 19 entries at a description column of 31, descriptions wrapped to two rows and clipped with a trailing `…`. One plugin command's name is clipped from the left to `…ugin:refactor-dependencies`, the row that used to end the run early, hide the box and stall the send. **Hand-built** from a live 82-column observation (2026-09-17): the layout is the observed one, the session label (`demo-session`), transcript and command names are neutral stand-ins, none from the operator's workspace |

## Model-alias capture (2026-09-13, Claude Code v2.1.270, throwaway Herdr pane)

One byte-faithful `pane.read format:ansi` capture, and the only thing it is evidence for is that
Claude Code takes an ALIAS as an argument to `/model`. The harness bar's Claude Model chooser offers
`opus`, `sonnet`, `haiku` and `default`, and those four names are the one set of strings in
[`harness-bar.ts`](../../lib/harness-bar.ts) that no published catalog vouches for — so the row cites
this file. `/model sonnet` was typed into an idle pane in `/tmp/fable-capture-claude` and Enter
pressed; nothing else was sent, and no model turn was ever run. Claude answered on the row under the
echo, and the statusline under it moved from `[Opus·medium]` to `[Sonnet·xhigh]` in the same frame.
That acknowledgement is the whole point of the file: it says the command was understood, not merely
that it was accepted as text.

CRLF throughout with no trailing newline; `wc -l` is 62.

**One sanitization pass, LENGTH-PRESERVING, two substitutions.** The welcome banner names the
subscription the session runs on (`Claude Max` → `Claude Pro`), and the statusline's `LIMITS` row
prints per-account quota, whose four values become zeroes (`12%`, `31m`, `14%`, `18h` → `00%`, `00m`,
`00%`, `00h`) the way the OMP approval corpus below zeroes its own. Byte length is unchanged, 2799
before and after. Nothing else needed it: the cwd is a throwaway `/tmp` directory, and no username,
hostname, home path, email, session id or credential-shaped string appears in the file.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `claude--model-alias.txt` | `❯ /model sonnet` echoed on a filled row, then `⎿ Set model to Sonnet 5 and saved as your default for new sessions`, a screen of blank rows, and the idle input box above a `LIMITS` row and a `[Sonnet·xhigh]` statusline | `idle` |

**Running this capture changes the operator's saved default.** Claude's own sentence says so, and the
`model` key in `~/.claude/settings.json` really moved. Put it back by hand after capturing, or capture
with an isolated `CLAUDE_CONFIG_DIR`.

## Capture lab corpus (captured 2026-09-17, re-verified 2026-09-22 against Claude Code 2.1.278 and 2026-10-06 against Claude Code 2.1.291, throwaway Herdr session)

The first 66 byte-faithful `pane.read format:ansi` captures from ONE real Claude Code session, driven through
a throwaway Herdr session (`--session claude-lab`) in a `/tmp` git project seeded with fake
commands and skills, at seven pane widths from 40 to 200 columns. Taken for tracker M31 to prove the
box-anchored locator ([ADR 0048](../../../../.adr/0048-the-input-box-is-found-by-its-own-frame.md))
against real screens instead of hand-built ones. **Width is a recorded fact here**: it is in the
file name (`--w<cols>`, plus `--h<rows>` where the pane was short), and it is in the table below.
The renderer was the classic TUI, the config directory was isolated, and no user plugins, hooks or
skills were loaded.

**The 2026-09-22 ritual run.** The lab was stood up again against Claude Code 2.1.278 and every
state in the table below was re-captured at its recorded widths. Sixty-three states came back with
the SAME reading the corpus already records, so nothing regressed. Fifty of those files carry the
2026-09-22 bytes; thirteen keep their 2026-09-17 bytes on purpose, because swapping them would break
a curated per-fixture table in another suite: the five `menu-*` and four `permission-*`/three
`plan-approval*` captures are pinned byte-exactly in `harness/prompt-binding-contract.test.ts`, and
on the new permission and plan screens the welcome banner has scrolled away so the word "Claude"
never appears — the `isAlienBuffer` promotion trap described further down. `statusline-numbered-rows`
is held for the same reason. One state, `survey-rating-above-box`, could not be reproduced: the
session-quality survey is time- and sample-gated, and it did not fire during the run. Its string is
still in the 2.1.278 binary, so the screen still exists; the fixture is left alone.

**The 2026-10-06 ritual run.** The lab was stood up a third time, against Claude Code 2.1.291 (Sonnet 5.5, auto mode now the
default permission mode). Every state in the table was re-captured at its recorded widths except
`survey-rating-above-box`, which did not fire again, and the table grew from 66 to 95 files. The
lab differed from 2026-09-22 in four ways that show in the captures: the panes are hosted in a
detached tmux window sized `cols + 26` by `rows + 1` with a Herdr client attached (the pane then
reads `cols - 1` columns, which is why a `w82` rule is 81 wide), the session runs with
`--permission-mode default` (2.1.291 rewrites a saved `defaultMode` to `auto` and prints a notice,
see `idle-fresh-auto-notice`), ghost suggestions need `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1`, and
every capture is a `herdr pane read --source recent --lines 300 --format ansi` rather than
`scripts/capture-fixture.sh`, because no Collie bridge sees the throwaway Herdr session.

What changed on screen, and how the corpus records it:

- **Slash popups lost their autocomplete reading.** The highlighted row carries a `❯` pointer and
  every entry row is indented four spaces, so `autocomplete.ts` (two leading spaces, no pointer)
  lifts nothing: ten captures went `autocomplete` to `raw`, and five of them also lost their box
  (`popup-slash-all` at 40, 82 and 82 × 30, `popup-slash-mo`, `popup-slash-model-exact`).
  `working-popup-open` lost its box too. Recorded as `knownRaw` and `knownStall` with the shape.
- **A multi-line draft hides the box.** 2.1.291 prints `ctrl+g to edit in nano` on the statusline
  row while a draft spans several lines, and the locator reads that phrase as a plan footer. The three
  `draft-adversarial` captures report no box (`knownStall`); blanking the phrase restores the box.
- **Three panels lost their `▔` edge.** `/tasks`, `/resume` and the rewind picker open under a plain `─`
  rule and indent two spaces, not three, and `/config`, `/model` and `/effort` changed their own
  content, so the regions pinned in `prompt-binding-regions.json` no longer match. The 2.1.278 bytes stay under the old names and the
  new bytes sit beside them as `-v2291` files, as for the permission, plan and effort captures.
- **The `/effort` slider swapped `ultracode` and its `xhigh + workflows` row for `Tab to toggle`** at the
  right of its label row; the Effort grammar's scale read picks the three words of the hint up as labels
  (`effort.test.ts` pins the old scale of six).
- **New permission shapes, all lifted.** The Bash dialog has a `─` top rule, a header, a one-line
  description and the command between `╌` rules. The main agent still offers `Yes, and always allow
  access to <dir> from this project` and `Yes, and switch to auto mode` (four options). A subagent's
  dialog adds `· from the general-purpose agent` to the header and `ctrl+x ctrl+k twice to stop
  background agents` to the footer; its options stay four unless a `│ Dangerous rm operation …` warning
  row (behind a `│` gutter) turns the list into plain Yes / No. The Edit, Write and WebFetch dialogs
  keep their three options.
- **The plan dialog at 40 columns is raw** (`plan-approval--w40`): the question and the path footer
  wrap and `prompt-select.ts` returns no block.
- **New first-run notice and trust prompt**: `idle-fresh-auto-notice` and `trust-prompt` at 40 and 82.

All the new permission captures come from FRESH sessions, so the welcome banner is still in the
buffer and `isAlienBuffer` names Claude; none of them is claimed by agy (checked against
`agyAdapter`). The two 82-column Edit-permission screens that earlier runs could not promote are
therefore on disk now (`permission-edit`), taken from a short session instead of a long one.

Kept fresh by a standing tracker ritual, owned and scheduled:
`tracker ritual run claude-capture-lab`. The ritual's trigger is a Claude Code
version change, not the calendar; its first step compares the machine's
`claude --version` against `claudeCodeVersion` in `claude-lab-corpus.json`
below.

`claude-lab-corpus.json` beside
[`harness/claude/claude-lab-corpus.test.ts`](../../lib/harness/claude/claude-lab-corpus.test.ts)
carries the reading a CORRECT locator would produce for every file here, written from the screen
rather than from the code, and the test asserts it. The critical line it holds: on every capture
with a live dialog the locator reports **no** box. Four screens were pinned as known gaps on 2026-09-17 (the
2026-10-06 run added more, listed under its own heading above), each with
its reason in the table entry — the background-agents screen, a wrapped draft whose continuation row
opens with `❯`, shell (`!`) mode, and a statusline printing numbered rows. Deleting a gap's fields
when a fix lands is how the table signals the fix.

Since tracker M34 every entry also declares `expected.blockKind`, the block kind a correct pipeline
would lift from that screen, and `expected.keys` where that kind is interactive, the keystrokes the
screen itself offers, spelled the way Collie sends them. The test asserts both against the pipeline,
so a Claude release that changes a dialog's layout turns into a red line instead of a silent raw
mirror. An entry whose screen shows a dialog the pipeline still returns raw carries `knownRaw` with a
reason that names the grammar which would claim it, and one whose kind is right but whose key set is
short carries `knownKeyGap` with the set it emits today. Both follow the same ritual as the other
gaps: when the grammar lands, delete the field, do not edit the expectation.

**Update 2026-10-06:** `permission-edit` at 82 and 40 columns is on disk now, taken from a fresh session whose
banner still names Claude; the rest of this paragraph is the 2026-09-17 record of why a LONG session cannot
be promoted.

**Two captures the lab recommended are deliberately NOT here:** its 82-column Edit-permission
screens, at 49 and at 30 rows. Every other Claude capture in this directory names Claude somewhere
on screen — usually in the welcome banner, sometimes in a `No, and tell Claude what to do
differently` option row — and that name is what `harness/agy/markers.ts` `isAlienBuffer` reads to
keep the agy adapter off a foreign buffer. On those two screens the banner has scrolled away and the
third option is a bare `No`, so the word never appears, and agy's prompt-select then lifts Claude's
numbered options. The cross-adapter fail-closed contract in `harness/agy/agy.test.ts` covers every
`.txt` in this directory, so it cannot hold while those two files are on disk. The older corpus
passed that guard by luck, not by design. Promoting them needs an agy-side fix first, not a wider
name list: the screens carry no Claude-specific phrase to match.

**The prefix is `claude-lab--`, not `claude--`, on purpose.** Six suites glob `claude--*.txt` and
check the whole Claude corpus against a hand-curated per-fixture table. Adding 66 captures to all of
them in one mechanical edit would bury the signals those tables exist to raise. These files are
ordinary Claude captures all the same; promote one into `claude--` by hand when a suite there wants
it.

**One sanitization pass, LENGTH-PRESERVING.** Only the `/status` screen carried identity (an email
address, an organisation name and a session id); those became `alice@exampleco.dev` and zeroes. No
username, hostname, home path or real project path appears in any file: the session ran from
`/tmp/claude-lab/project` and every command and skill name in the popups is a lab invention.

| Fixture | Cols × rows | State / what's in it |
|---|---|---|
| `claude-lab--agents-screen--w40.txt` | 40 × 49 | background agents screen (← from the composer): a typeable box whose Enter returns to the conversation, one-row key-hint footer under the box |
| `claude-lab--agents-screen--w82.txt` | 82 × 49 | background agents screen (← from the composer): a typeable box whose Enter returns to the conversation, key-hint footer under the box (enter · space · ctrl+x · ?) |
| `claude-lab--compacting--w82.txt` | 82 × 49 | /compact running: progress bar row above a live empty box [2.1.291: the progress-bar row is gone; the running state is one `✻ Compacting conversation… (0s)` row above the box.] |
| `claude-lab--draft-adversarial--w120.txt` | 120 × 49 | multiline draft holding a ❯ row, numbered rows and a ─── rule inside the box [2.1.291: the statusline row gains `ctrl+g to edit in nano` for a multi-line draft, and the locator then reports NO box (recorded as `knownStall`).] |
| `claude-lab--draft-adversarial--w40.txt` | 40 × 49 | multiline draft holding a ❯ row, numbered rows and a ─── rule inside the box [2.1.291: the statusline row gains `ctrl+g to edit in nano` for a multi-line draft, and the locator then reports NO box (recorded as `knownStall`).] |
| `claude-lab--draft-adversarial--w82.txt` | 82 × 49 | multiline draft holding a ❯ row, numbered rows and a ─── rule inside the box [2.1.291: the statusline row gains `ctrl+g to edit in nano` for a multi-line draft, and the locator then reports NO box (recorded as `knownStall`).] |
| `claude-lab--draft-long-wrapped--w40.txt` | 40 × 49 | long draft wrapped over several rows in the box |
| `claude-lab--draft-long-wrapped--w82.txt` | 82 × 49 | long draft wrapped over several rows in the box |
| `claude-lab--draft-paste-placeholder--w82.txt` | 82 × 49 | pasted block collapsed to a placeholder token in the box; hint row reads 'paste again to expand' [2.1.291: re-captured with the lab's own paste, so the placeholder reads `#1 +28 lines`.] |
| `claude-lab--draft-paste-plus-text--w82.txt` | 82 × 49 | paste placeholder followed by typed text [2.1.291: re-captured with the lab's own paste, so the placeholder reads `#1 +28 lines`.] |
| `claude-lab--draft-short--w40.txt` | 40 × 49 | one-line draft after a turn |
| `claude-lab--draft-short--w82.txt` | 82 × 49 | one-line draft after a turn |
| `claude-lab--history-search-match--w82.txt` | 82 × 49 | ctrl+r search with a match filled into the box; the box text is a recalled prompt, not typed |
| `claude-lab--idle-after-turn--w200.txt` | 200 × 49 | box after a finished turn, transcript above, ghost suggestion in box [2.1.291: the ghost suggestion shows only with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1` in this lab, and it is a real, model-written suggestion; the draft still reads null.] |
| `claude-lab--idle-after-turn--w40.txt` | 40 × 49 | box after a finished turn, transcript above, ghost suggestion in box [2.1.291: the ghost suggestion shows only with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1` in this lab, and it is a real, model-written suggestion; the draft still reads null.] |
| `claude-lab--idle-after-turn--w82.txt` | 82 × 49 | box after a finished turn, transcript above, ghost suggestion in box [2.1.291: the ghost suggestion shows only with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1` in this lab, and it is a real, model-written suggestion; the draft still reads null.] |
| `claude-lab--idle-fresh--w200.txt` | 200 × 49 | fresh session, empty box with ghost suggestion, statusline + mode hint [2.1.291: banner reads `Sonnet 5.5`, the box holds a `Try "…"` placeholder, a notice block sits under the banner and the statusline gains `◐ medium · /effort` on the right.] |
| `claude-lab--idle-fresh--w40.txt` | 40 × 49 | fresh session, empty box with ghost suggestion, statusline + mode hint [2.1.291: banner reads `Sonnet 5.5`, the box holds a `Try "…"` placeholder, a notice block sits under the banner and the statusline gains `◐ medium · /effort` on the right.] |
| `claude-lab--idle-fresh--w82.txt` | 82 × 49 | fresh session, empty box with ghost suggestion, statusline + mode hint [2.1.291: banner reads `Sonnet 5.5`, the box holds a `Try "…"` placeholder, a notice block sits under the banner and the statusline gains `◐ medium · /effort` on the right.] |
| `claude-lab--idle-fresh-auto-notice--w40.txt` | 40 × 49 | Fresh session on 2.1.291 with the one-time 'Auto mode is now Claude Code's default permission mode.' notice: four ▎-gutter rows under the banner, the empty box with its Try "…" ghost, and the hint row '⏵⏵ auto mode on (shift+tab to cycle) · ← for agents' (auto mode is the new default; the lab pins manual with --permission-mode default). Taken by clearing hasSeenAutoDefaultNotice in the isolated config. |
| `claude-lab--idle-fresh-auto-notice--w82.txt` | 82 × 49 | Fresh session on 2.1.291 with the one-time 'Auto mode is now Claude Code's default permission mode.' notice: four ▎-gutter rows under the banner, the empty box with its Try "…" ghost, and the hint row '⏵⏵ auto mode on (shift+tab to cycle) · ← for agents' (auto mode is the new default; the lab pins manual with --permission-mode default). Taken by clearing hasSeenAutoDefaultNotice in the isolated config. |
| `claude-lab--idle-ghost-suggestion--w82.txt` | 82 × 49 | empty box painted with a faint ghost suggestion; draft must read null [2.1.291: the ghost shows only with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1`; a plain 2.1.291 session paints an empty box after a turn.] |
| `claude-lab--idle-labelled-top-border--w41.txt` | 41 × 49 | top border carries the session label ('─── Read README.md ─'); at narrow widths the label crowds the flank [2.1.291: the label appears in the top rule about four seconds after `/rename Read README.md` (a rule with no label before that).] |
| `claude-lab--idle-labelled-top-border--w83.txt` | 83 × 49 | top border carries the session label ('─── Read README.md ─'); at narrow widths the label crowds the flank [2.1.291: the label appears in the top rule about four seconds after `/rename Read README.md` (a rule with no label before that).] |
| `claude-lab--interrupted--w82.txt` | 82 × 49 | after Esc: 'Interrupted · What should Claude do instead?' row above a live empty box |
| `claude-lab--menu-config-panel--w82.txt` | 82 × 49 | /config settings panel: tab row, rounded ╭─╮ search box, scrolling list, key-hint footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--menu-config-panel-v2291--w82.txt`.] |
| `claude-lab--menu-config-panel-v2291--w82.txt` | 82 × 49 | /config panel on 2.1.291 (82 columns): a different settings list (Auto-compact, Prompt suggestions, Session recap, Dynamic workflows, Artifacts, …) and the footer 'Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear'. |
| `claude-lab--menu-effort-slider--w132.txt` | 132 × 49 | /effort slider at 132 columns on 2.1.291: ─ rule, 'Effort', 'Faster … Smarter' heading, the scale low, medium, high, xhigh, max with '▲' under the current one, 'Tab to toggle' at the right of the label row and the footer '←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel'. No 'ultracode' or 'workflows' label on this install. |
| `claude-lab--menu-effort-slider--w82.txt` | 82 × 49 | /effort picker: a ─── slider row with ▲ marker, no numbered options, key-hint footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--menu-effort-slider-v2291--w82.txt`.] |
| `claude-lab--menu-effort-slider-v2291--w82.txt` | 82 × 49 | /effort slider on 2.1.291 (82 columns): the label row now ends with 'Tab to toggle', a heading 'Faster ... Smarter' sits above the scale and the scale reads low, medium, high, xhigh, max. The Effort grammar lifts it with the same keys, but its scale read now carries the three words of the 'Tab to toggle' hint as labels (effort.test.ts fails on this capture: 8 labels, the five real ones plus the three words of the hint, where the test pins the 2.1.278 scale of six ending in `ultracode`). Note for the grammar: that is a finding, not a corpus gap. |
| `claude-lab--menu-model-picker--w82.txt` | 82 × 49 | /model picker: numbered options, effort row, 'Enter to set as default · s … · Esc to cancel' footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--menu-model-picker-v2291--w82.txt`.] |
| `claude-lab--menu-model-picker-v2291--w82.txt` | 82 × 49 | /model picker on 2.1.291 (82 columns): heading 'Select model' with a two-line blurb, ten visible models (Default Opus 5.5, Fable 5.1, Sonnet 5.5 ✔, Haiku 4.5, …, '… +2 models'), a '↓' scroll marker, the effort row '◐ Medium effort (default) ←/→ to adjust' and the same footer. |
| `claude-lab--menu-model-picker-v2300--w119.txt` | 119 × 49 | /model picker on 2.1.300 at 119 columns, captured 2026-10-15 from a throwaway Herdr session (`--session`, deleted after) with an isolated `CLAUDE_CONFIG_DIR` holding the credentials, a settings file and the cached model list, `stty cols 119 rows 49`, in `/tmp/m51lab/project`. The field case of tracker M51 spec 10: heading `Select model` with a two-line blurb, ten numbered models (Default Sonnet 5.5 ✔ … Opus 4.8) with a `↓` marker on row 10, the `… +3 models` tail, the effort row `● High effort ←/→ to adjust` (one `→` off the default Medium) and the footer `Enter to set as default · s to use this session only · Esc to cancel`. Lifts one `menu` block: Enter, `s`, Esc (Cancel) and the Up/Down and Left/Right arrows. Plain `herdr pane read --source recent --lines 300 --format ansi`, byte for byte; the only path on it is `/tmp/m51lab/project` |
| `claude-lab--menu-model-picker-v2301--w119.txt` | 119 × 49 | /model picker on 2.1.301 at 119 columns, captured 2026-10-16 from a throwaway Herdr session (`--session`, deleted after) with an isolated `CLAUDE_CONFIG_DIR` (credentials, an empty settings file, the account's cached model list, deleted after), `stty cols 119 rows 49`, plain `herdr pane read --source recent --lines 300 --format ansi`. The footer is byte for byte the 2.1.300 footer, `Enter to set as default · s to use this session only · Esc to cancel`; the 2.1.301 build did not change it. The only difference to the 2.1.300 file is the effort row on its default, `◐ Medium effort (default) ←/→ to adjust`. Lifts one `menu` block: Enter, `s`, Esc (Cancel) and the Up/Down and Left/Right arrows. The shell path in the banner was replaced by `/tmp/m56lab/project` and blanks, same length. A narrower pane is not lifted: from the same session, below 70 columns the footer wraps (`… · Esc to` over `cancel` at 70, `… · s to use` over `this session only · …` at 40), `detectMenuRegion` reads only the last row, and the screen falls to the unread-dialog card. At 40 columns the picker is also taller than the 49-row pane, so its top rule scrolls off. Not captured as fixtures; `readKeyHintFooter` already joins wrapped footers, and the grammar's pinned wrapped-footer declines (`/tasks` and `/effort` at 40 columns) must be decided first |
| `claude-lab--menu-resume-picker--w83.txt` | 83 × 49 | /resume session picker: ▔ top rule, rounded search box, ❯ pointer row, two-row key-hint footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--menu-resume-picker-v2291--w83.txt`.] |
| `claude-lab--menu-resume-picker-v2291--w83.txt` | 83 × 49 | /resume picker on 2.1.291 (83 columns): the ▔ top edge is now a ─ rule, rows are indented two spaces (were three), the list is long and scrolls (a ↓ marker in the pointer column of the last visible row), and the same two-row key-hint footer. The sessions are the lab's own earlier runs. |
| `claude-lab--menu-rewind--w82.txt` | 82 × 49 | esc-esc Rewind picker: ▔ top rule, ❯ pointer, 'Enter to continue · Esc to cancel' footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--menu-rewind-v2291--w82.txt`.] |
| `claude-lab--menu-rewind-v2291--w82.txt` | 82 × 49 | Esc-Esc Rewind picker on 2.1.291 (82 columns): the ▔ top edge is now a ─ rule and rows are indented two spaces (were three). |
| `claude-lab--menu-status-screen--w82.txt` | 82 × 49 | /status screen: tab row, key/value rows, 'Esc to cancel' footer (contains account identity — sanitized) [2.1.291: gains `Session kind`, `Peer address`, `Cloud sessions` and `MCP servers` rows; identity, the session id, the peer path and the MCP counts are sanitized.] |
| `claude-lab--mode-bash--w40.txt` | 40 × 49 | shell (!) mode: prompt line starts with '!' and carries no ❯ marker; box is live [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--mode-bash-v2291--w40.txt`.] |
| `claude-lab--mode-bash--w82.txt` | 82 × 49 | shell (!) mode: prompt line starts with '!' and carries no ❯ marker; box is live [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--mode-bash-v2291--w82.txt`.] |
| `claude-lab--mode-bash-v2291--w40.txt` | 40 × 49 | shell (!) mode on 2.1.291 (40 columns): the prompt row starts with '!' and has no ❯; the hint row now reads '! for shell mode' with the effort chip '◐ medium · /effort' at its right end (input-box-frame.test.ts pins the bare hint and fails on this capture). |
| `claude-lab--mode-bash-v2291--w82.txt` | 82 × 49 | shell (!) mode on 2.1.291 (82 columns): the prompt row starts with '!' and has no ❯; the hint row now reads '! for shell mode' with the effort chip '◐ medium · /effort' at its right end (input-box-frame.test.ts pins the bare hint and fails on this capture). |
| `claude-lab--mode-memory--w82.txt` | 82 × 49 | memory (#) draft in the box |
| `claude-lab--permission-bash--w40.txt` | 40 × 49 | Bash command permission dialog, 4 numbered options, 'Esc to cancel · Tab to amend' footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--permission-bash-v2291--w40.txt`.] |
| `claude-lab--permission-bash--w82.txt` | 82 × 49 | Bash command permission dialog, 4 numbered options, 'Esc to cancel · Tab to amend' footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--permission-bash-v2291--w82.txt`.] |
| `claude-lab--permission-bash-subagent--w40.txt` | 40 × 49 | Bash command permission raised by a SUBAGENT (the Agent tool, general-purpose): header 'Bash command · from the general-purpose agent', a one-line description, the command between ╌ rules, FOUR options (Yes, always allow access to <dir> from this project, switch to auto mode, No) and the footer 'Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents'. A `touch` command, so no │ gutter and no 'Dangerous rm' warning; the plain Yes/No shape appears only with a warning row (see permission-dangerous-rm). Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-bash-subagent--w82.txt` | 82 × 49 | Bash command permission raised by a SUBAGENT (the Agent tool, general-purpose): header 'Bash command · from the general-purpose agent', a one-line description, the command between ╌ rules, FOUR options (Yes, always allow access to <dir> from this project, switch to auto mode, No) and the footer 'Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents'. A `touch` command, so no │ gutter and no 'Dangerous rm' warning; the plain Yes/No shape appears only with a warning row (see permission-dangerous-rm). Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-bash-v2291--w40.txt` | 40 × 49 | Bash command permission dialog raised by the MAIN agent, 2.1.291, 40 columns: a ─ top rule, header 'Bash command', a one-line description ('Create empty scratch file'), the command between ╌ dashed rules (no │ gutter on it), a tip about auto mode, 'Do you want to proceed?' and FOUR options, the second still 'Yes, and always allow access to <dir> from this project' (a directory scope, since the command is `touch`), the third 'Yes, and switch to auto mode', then 'Esc to cancel · Tab to amend'. |
| `claude-lab--permission-bash-v2291--w82.txt` | 82 × 49 | Bash command permission dialog raised by the MAIN agent, 2.1.291, 82 columns: a ─ top rule, header 'Bash command', a one-line description ('Create empty scratch file'), the command between ╌ dashed rules (no │ gutter on it), a tip about auto mode, 'Do you want to proceed?' and FOUR options, the second still 'Yes, and always allow access to <dir> from this project' (a directory scope, since the command is `touch`), the third 'Yes, and switch to auto mode', then 'Esc to cancel · Tab to amend'. Answers the question: yes, the main agent still offers the 'always allow' row. |
| `claude-lab--permission-dangerous-rm--w40.txt` | 40 × 49 | Bash `rm -rf ./*` in the lab project: header 'Bash command', description 'Remove all files in current directory', the command between ╌ rules, then a '│ Dangerous rm operation on working directory or its ancestor: <path>/*' warning row behind a │ gutter, and a plain TWO-option Yes / No list (no 'always allow', no auto-mode row). Footer 'Esc to cancel · Tab to amend'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-dangerous-rm--w82.txt` | 82 × 49 | Bash `rm -rf ./*` in the lab project: header 'Bash command', description 'Remove all files in current directory', the command between ╌ rules, then a '│ Dangerous rm operation on working directory or its ancestor: <path>/*' warning row behind a │ gutter, and a plain TWO-option Yes / No list (no 'always allow', no auto-mode row). Footer 'Esc to cancel · Tab to amend'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-edit--w40.txt` | 40 × 49 | Edit permission: header 'Edit file', the path, a diff preview between ╌ rules ('1 -old', '1 +new'), 'Do you want to make this edit to <file>?', three options (Yes; Yes, and switch to accept edits … for this session (shift+tab); No) and 'Esc to cancel · Tab to amend'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-edit--w82.txt` | 82 × 49 | Edit permission: header 'Edit file', the path, a diff preview between ╌ rules ('1 -old', '1 +new'), 'Do you want to make this edit to <file>?', three options (Yes; Yes, and switch to accept edits … for this session (shift+tab); No) and 'Esc to cancel · Tab to amend'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-webfetch--w40.txt` | 40 × 49 | WebFetch permission at 40 columns on 2.1.291: header 'Fetch', 'Claude wants to fetch content from <host>', url/prompt rows between ╌ rules, 'Do you want to allow Claude to fetch this content?' and three options, the last ending '(esc)'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-webfetch--w82.txt` | 82 × 49 | WebFetch permission dialog; last option ends with '(esc)' and there is no separate footer row [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--permission-webfetch-v2291--w82.txt`.] |
| `claude-lab--permission-webfetch-v2291--w82.txt` | 82 × 49 | WebFetch permission on 2.1.291 (82 columns): header 'Fetch' and 'Claude wants to fetch content from <host>' now sit ABOVE the ╌ rule, the url/prompt rows between ╌ rules, then 'Do you want to allow Claude to fetch this content?' and three options, the last ending '(esc)'. |
| `claude-lab--permission-write--w40.txt` | 40 × 49 | Create-file (Write) permission at 40 columns on 2.1.291: header 'Create file', the path, a numbered preview between ╌ rules, 'Do you want to create <file>?', three options, 'Esc to cancel · Tab to amend'. Captured 2026-10-06 on Claude Code 2.1.291 from a FRESH lab session (the welcome banner is still on screen, so the isAlienBuffer guard names Claude). Answered with Esc, never confirmed. |
| `claude-lab--permission-write--w82.txt` | 82 × 49 | Create-file permission dialog with a numbered new-file preview between ╌ rules [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--permission-write-v2291--w82.txt`.] |
| `claude-lab--permission-write-v2291--w82.txt` | 82 × 49 | Create-file (Write) permission on 2.1.291 (82 columns): ─ top rule, header 'Create file', the path, a numbered preview between ╌ rules, 'Do you want to create <file>?', three options (the second 'Yes, and switch to accept edits … for this session (shift+tab)'), 'Esc to cancel · Tab to amend'. |
| `claude-lab--plan-approval--w40.txt` | 40 × 49 | plan approval at 40 columns on 2.1.291: the question wraps over three rows ('Claude has written up a plan and is / ready to execute. Would you like to / proceed?'), the options keep their numbers, the feedback hint wraps, and the path footer wraps over two rows. The prompt-select grammar returns only raw blocks on it (the 82-column dialog lifts). Captured 2026-10-06. |
| `claude-lab--plan-approval--w82--h30.txt` | 82 × 30 | plan approval on a 30-row pane [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--plan-approval-v2291--w82--h30.txt`.] |
| `claude-lab--plan-approval--w82.txt` | 82 × 49 | plan approval dialog: plan body between ╌ rules, three numbered options, path footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--plan-approval-v2291--w82.txt`.] |
| `claude-lab--plan-approval-feedback-typed--w82.txt` | 82 × 49 | plan approval with feedback text typed into option 3 [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--plan-approval-feedback-typed-v2291--w82.txt`.] |
| `claude-lab--plan-approval-feedback-typed-v2291--w82.txt` | 82 × 49 | plan approval on 2.1.291 with feedback typed into option 3 ('use a guard clause instead'), pointer on it. |
| `claude-lab--plan-approval-v2291--w82--h30.txt` | 82 × 30 | plan approval on 2.1.291 on a 30-row pane: same dialog, plan body clipped above the question. |
| `claude-lab--plan-approval-v2291--w82.txt` | 82 × 49 | plan approval on 2.1.291 (82 columns): 'Ready to code?' header, plan between ╌ rules, 'Claude has written up a plan and is ready to execute. Would you like to proceed?', options 'Yes, and use auto mode', 'Yes, manually approve edits', 'Tell Claude what to change' with its feedback hint, path footer. |
| `claude-lab--popup-at-file--w40.txt` | 40 × 49 | @-file mention popup ('+ path' rows) under the box; no popup grammar exists for it |
| `claude-lab--popup-at-file--w82.txt` | 82 × 49 | @-file mention popup ('+ path' rows) under the box; no popup grammar exists for it |
| `claude-lab--popup-slash-all--w40.txt` | 40 × 49 | '/' alone: full command list popup under the box [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The locator also reports no box here (`knownStall`).] |
| `claude-lab--popup-slash-all--w82--h30.txt` | 82 × 30 | '/' alone on a 30-row pane: popup taller than the pane, clipped [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The locator also reports no box here (`knownStall`).] |
| `claude-lab--popup-slash-all--w82.txt` | 82 × 49 | '/' alone: full command list popup under the box [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The locator also reports no box here (`knownStall`).] |
| `claude-lab--popup-slash-all-clipped--w82.txt` | 82 × 49 | '/packages': every visible name left-clipped with '…' [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The box and the draft read correctly; the tail label is `statusline` (`knownTailGap`).] |
| `claude-lab--popup-slash-clipped--w120.txt` | 120 × 49 | '/refactor': three left-clipped '…' command names incl. a project namespaced one — the ADR 0048 regression shape [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The box and the draft read correctly; the tail label is `statusline` (`knownTailGap`).] |
| `claude-lab--popup-slash-clipped--w200.txt` | 200 × 49 | '/refactor': three left-clipped '…' command names incl. a project namespaced one — the ADR 0048 regression shape [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The box and the draft read correctly; the tail label is `statusline` (`knownTailGap`).] |
| `claude-lab--popup-slash-clipped--w60.txt` | 60 × 49 | '/refactor': three left-clipped '…' command names incl. a project namespaced one — the ADR 0048 regression shape [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The box and the draft read correctly; the tail label is `statusline` (`knownTailGap`).] |
| `claude-lab--popup-slash-clipped--w82.txt` | 82 × 49 | '/refactor': three left-clipped '…' command names incl. a project namespaced one — the ADR 0048 regression shape [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The box and the draft read correctly; the tail label is `statusline` (`knownTailGap`).] |
| `claude-lab--popup-slash-mo--w82.txt` | 82 × 49 | '/mo' prefix popup; contains a left-clipped name '…nthropic-skills:import-memory' [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The locator also reports no box here (`knownStall`).] |
| `claude-lab--popup-slash-model-exact--w82.txt` | 82 × 49 | '/model' typed exactly, fuzzy popup still open [2.1.291: the highlighted entry carries a `❯` pointer and entry rows are indented four spaces; autocomplete.ts does not read that shape (recorded as `knownRaw`). The locator also reports no box here (`knownStall`).] |
| `claude-lab--popup-slash-nomatch--w82.txt` | 82 × 49 | popup with a single 'No commands match' row and no statusline; truth is a popup, a statusline reading is tolerable |
| `claude-lab--post-compact--w82.txt` | 82 × 49 | screen right after /compact finished: compacted summary rows above a live empty box |
| `claude-lab--statusline-10row--w82.txt` | 82 × 49 | 10-row statusline + hint: taller than MAX_STATUS_LINES, so the tail cannot be a statusline; box is live [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--statusline-3row--w82.txt` | 82 × 49 | 3-row statusline plus the mode hint row (4 rows under the box) [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--statusline-none--w82.txt` | 82 × 49 | no statusline at all: only the mode hint row under the box [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--statusline-numbered-rows--w82.txt` | 82 × 49 | statusline rows holding '1. ' items and the words 'Esc to'; still a statusline, box is live |
| `claude-lab--statusline-prompt-row--w82.txt` | 82 × 49 | statusline whose first row starts with '❯ ' — a frame mark below the box [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--statusline-rule-row--w82.txt` | 82 × 49 | statusline whose first row is '─ main ─────' — a rule below the box [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--survey-rating-above-box--w82.txt` | 82 × 49 | session rating prompt ('1: Bad 2: Fine 3: Good 0: Dismiss') sits ABOVE a live box; digits go to the survey [2026-10-06: not reproduced on 2.1.291; the 2.1.278 bytes stay.] [2026-10-19: a notice since the ADR 0109 addendum: reads free, lifts a card with four buttons; labelled `idle`.] |
| `claude-lab--tasks-panel--w40.txt` | 40 × 49 | /tasks background-task panel (new in Claude Code 2.1.277): ▔ top rule, 'Background' title, empty-state row, key-hint footer wrapped onto two rows |
| `claude-lab--tasks-panel--w82.txt` | 82 × 49 | /tasks background-task panel (new in Claude Code 2.1.277): ▔ top rule, 'Background' title, empty-state row, one-line key-hint footer [2026-10-06: kept at its 2.1.278 bytes because other suites pin them; the 2.1.291 capture is `claude-lab--tasks-panel-v2291--w82.txt`.] |
| `claude-lab--tasks-panel-v2291--w82.txt` | 82 × 49 | /tasks panel on 2.1.291 (82 columns): the ▔ top edge is now a ─ rule and rows are indented two spaces (were three); the 'Background' title, empty-state row and one-line footer are unchanged. |
| `claude-lab--transcript-dialog-lookalike--w82.txt` | 82 × 49 | the transcript above the box holds '1. Yes / 2. No / Enter to select' rows: a dialog lookalike that must not refuse the live box [2.1.291: the box holds a ghost suggestion (draft null).] |
| `claude-lab--trust-prompt--w40.txt` | 40 × 49 | Folder-trust prompt on a never-opened folder: ─ top rule, 'Accessing workspace:', the path, the safety paragraph, then an UNNUMBERED pointed list with the pointer on 'No, exit' above 'Yes, I trust this folder', footer 'Enter to confirm · Esc to cancel'. Lifted as a pointed list (ADR 0055): Down walks to Yes, Enter confirms; no digit is synthesised. Captured 2026-10-06 on 2.1.291. |
| `claude-lab--trust-prompt--w82.txt` | 82 × 49 | Folder-trust prompt on a never-opened folder: ─ top rule, 'Accessing workspace:', the path, the safety paragraph, then an UNNUMBERED pointed list with the pointer on 'No, exit' above 'Yes, I trust this folder', footer 'Enter to confirm · Esc to cancel'. Lifted as a pointed list (ADR 0055): Down walks to Yes, Enter confirms; no digit is synthesised. Captured 2026-10-06 on 2.1.291. |
| `claude-lab--working-popup-open--w82.txt` | 82 × 49 | slash popup with clipped names painted ABOVE the box while a tool runs; the tail under the box is the statusline [2.1.291: the popup is in the new shape and the locator reports no box on it (`knownStall`).] |
| `claude-lab--working-queued-message--w82.txt` | 82 × 49 | queued '❯ …' row above the box while working; the box is empty under it (draft must read null) |
| `claude-lab--working-spinner--w82.txt` | 82 × 49 | tool running, spinner line above a live empty box |

## Dialog input corpus (captured 2026-09-26, Claude Code 2.1.283, herdr 0.9.0, throwaway Herdr panes)

Dialogs the phone could not read, or read wrong, found while chasing an operator report that
"line breaks" made Collie say it cannot read a dialog. Sandbox repos under `/tmp`, scrubbed with a
length-changing pass (user and host names, home paths, session ids zeroed), trimmed to the tail.
Every key behaviour named below was sent one keystroke at a time and read back.

| Fixture | State / what's in it |
|---|---|
| `claude--v2283-permission-amend-focused.txt` | Bash permission dialog after Tab on row 1: `❯ 1. Yes, and tell Claude what to do next`, footer shrinks to `Esc to cancel`. A digit here is typed into the note (`❯ 1. Yes, 2`) |
| `claude--v2283-permission-amend-typed.txt` | The same note holding two typed lines (`Yes, use b instead` / `and also c`), pointer on it |
| `claude--v2283-permission-amend-no-off-row.txt` | Tab on row 4 opens `No, and tell Claude what to do differently`; typed two lines, then `Up`: pointer on row 3, note kept. Off the note, digits answer (digit 4 from row 2 rejected the command) |
| `claude--v2283-ask-type-something-focused.txt` | AskUserQuestion, pointer on the empty `4. Type something.`; footer gains `ctrl+g to edit in nano`. A digit is typed into the field (`❯ 3. 1`) |
| `claude--v2283-ask-type-something-typed-two-lines.txt` | The field holding `my own answer` / `second line of my answer`, pointer on it |
| `claude--v2283-ask-type-something-typed-off-row.txt` | The field holding `1`, pointer moved up onto `2. Banana` |
| `claude--v2283-ask-two-line-question.txt` | A question written on two lines, painted with a `│` gutter; option descriptions whose line break herdr renders as U+FFFD |
| `claude--v2283-ask-long-question--w50.txt` | A 25-word question wrapped to three gutter rows at 50 columns |
| `claude--v2283-trust--w50.txt` | Folder-trust prompt at 50 columns; the `?` sits in the middle row of a five-row paragraph |
| `claude--v2283-multiselect-type-something-focused.txt` | multiSelect, pointer on `4. [ ] Type something`. Off the field, a typed row toggles with its digit like any other (measured) |
| `claude--v2283-wizard-two-line-question.txt` | Two-question wizard, step 1, question on two gutter rows |
| `claude--v2283-shell-before-first-frame.txt` | The shell prompt with `claude-danger` typed, read while herdr already reported the agent as `claude` (about 0.3 s before the first frame) |
| `claude--v2283-shell-after-exit.txt` | The shell prompt just after Claude exited, still reported as `claude` (about 0.5 s) |

## AskUserQuestion field corpus (captured 2026-10-14, Claude Code 2.1.299, herdr 0.9.4, Windows, throwaway Herdr pane)

The `Type something.` field typed into, cleared and re-answered, one keystroke at a time, for
[`ASK_FIELD_NOTES.md`](../../lib/grammar/ASK_FIELD_NOTES.md) and ADR 0113. A 157-column pane in a
scratch folder, trimmed to the last 30 rows, home path scrubbed. Every answer named below was read
back from the session journal.

| Fixture | State / what's in it |
|---|---|
| `claude--v2299-ask-field-single-focused-empty.txt` | Single question, `4` pressed: pointer on the empty `4. Type something.`, footer gains `ctrl+g to edit in Notepad`. Answers nothing |
| `claude--v2299-ask-field-single-focused-typed.txt` | The field focused, holding `Teal, like the sea`. `Enter` answered with it |
| `claude--v2299-ask-field-single-typed-off-row.txt` | The same text, `Up`: pointer on `3. Blue`. The field's digit now SUBMITS the held text |
| `claude--v2299-ask-field-single-focused-wrapped.txt` | Focused, a value wrapped to two display lines (continuation indented five columns) |
| `claude--v2299-ask-field-single-focused-three-lines.txt` | Focused, a value wrapped to three display lines; three `ctrl+u` emptied it from the end |
| `claude--v2299-ask-field-wizard-focused-empty.txt` | Three-question wizard, step 1, field's digit pressed: focused and empty, no advance |
| `claude--v2299-ask-field-wizard-focused-typed.txt` | The same field holding `Mango`. `Enter` answered and advanced to step 2 |
| `claude--v2299-ask-field-wizard-revisit-typed.txt` | Step 1 revisited after answering by typing: `3. Mango ✔`, pointer on row 1 |
| `claude--v2299-ask-field-wizard-revisit-focused.txt` | Then `Down` × 2: `❯ 3. Mango  ✔`, focused, caret at the end |
| `claude--v2299-ask-field-wizard-revisit-cleared.txt` | Then `ctrl+u ctrl+k`: `❯ 3. Type something. ✔`, empty |
| `claude--v2299-ask-field-wizard-review-typed.txt` | The review step listing typed answers (`→ Mango`, `→ Lisbon`) beside a picked one |
| `claude--v2299-ask-field-multi-ticked-empty.txt` | multiSelect after `1` and `4`: `[✔] Cheese`, `[✔] Type something` (the digit ticks, never focuses), pointer on row 1 |
| `claude--v2299-ask-field-multi-focused-typed.txt` | `Down` × 3 and a paste: `❯ 4. [✔] Pineapple`, focused |
| `claude--v2299-ask-field-multi-focused-unticked.txt` | `Enter` on that row: `❯ 4. [ ] Pineapple` (Enter toggles; the text stays) |
| `claude--v2299-ask-field-multi-focused-cleared.txt` | `ctrl+u ctrl+k`: `❯ 4. [ ] Type something`, cleared and unticked |
| `claude--v2299-ask-field-multi-pointer-submit.txt` | A typed, unticked `4. [ ] Mushroom` with the pointer on `Submit` |
| `claude--v2299-ask-field-wizmulti-focused-empty.txt` | Two-question wizard, step 1 multiSelect (advance row `Next`): pointer on the empty, ticked field |
| `claude--v2299-ask-field-wizmulti-focused-typed.txt` | The same field holding `Pineapple`, ticked |
| `claude--v2299-ask-field-wizmulti-focused-unticked.txt` | `Enter` on it: `[ ] Pineapple` |

## Draft-frame and modal-edge corpus (captured 2026-09-26, Claude Code 2.1.283, herdr 0.9.0, throwaway Herdr panes)

Two screens the phone read wrong. A draft holding a pasted rule or shell prompt hid its own input
box, and every slash-command modal opened under a `▔` (U+2594) edge that no grammar took as a region
top. Sandbox pane in `/tmp`, scrubbed for user and host names, trimmed to the tail rows each test
needs. The `▔` edge carries Claude's effort label near its right end (`▔▔▔…▔ ● high · /effort ▔`),
so it is not a plain rule.

| Fixture | State / what's in it |
|---|---|
| `claude--v2283-draft-rule.txt` | Live box, draft `see this output:` / `────────────────────` / `some text` / `────────────────────` / `end`. The two rules are indented continuation rows; the box stands and the whole draft reads back (ADR 0048 addendum 2026-09-26) |
| `claude--v2283-draft-prompt.txt` | Live box, draft `my shell said:` / `❯ ls -la` / `and then nothing`. The indented `❯` row is draft text, not the prompt row |
| `claude--v2283-slash-mcp.txt` | `/mcp` under a labelled `▔` edge, no `─` rule above the title. Footer `↑/↓ to navigate · Enter to confirm · Esc to cancel`. Lifts `menu` `Manage MCP servers` |
| `claude--v2283-slash-hooks.txt` | `/hooks`, a tall list: the `▔` edge sits 37 rows above the footer, past the 30-row rule window. Lifts `menu` `Hooks` |
| `claude--v2283-slash-effort.txt` | The `/effort` slider under the labelled edge, marker on `high`. The Effort grammar lifts it with all four keys and the scale |
| `claude--v2283-slash-export.txt` | `/export` picker: two numbered rows and a lone `Esc to cancel` footer. Lifts `menu` with one Cancel action and Up/Down, never a digit |
| `claude--v2283-slash-usage.txt` | `/usage` info panel under the edge, tab bar as its first row, lone `Esc to cancel` footer. Lifts `menu` with one Cancel action |

## Plugin marketplaces corpus (captured 2026-09-27, Claude Code 2.1.283, herdr 0.9.0, private Herdr session)

The Marketplaces tab of `/plugin` and the page one marketplace opens. Both footers say `Enter to
select`, so the generic menu stood aside and the phone showed only the unread-dialog card; the
`harness/claude/marketplaces.ts` grammar reads them now. Captured in a private Herdr session with a
copied `CLAUDE_CONFIG_DIR` (deleted after the run), in `/tmp/plugins-lab/project`, with two scratch
local marketplaces, `lab-market` (six installed plugins with long made-up descriptions, so its page
grows as tall as a real one) and `demo-market` (one plugin, none installed). The public
`claude-plugins-official` marketplace appears in every list because Claude adds it on its own. Each
file is a byte-faithful `herdr pane read --source recent --lines 300 --format ansi`, the call the
bridge's `/api/pane` route makes. No sanitising was needed: a scan for user and host names, home
paths and e-mail addresses finds none.

Every state was captured in both renderers, `"tui": "default"` (classic, no infix) and `"tui":
"fullscreen"` (`fullscreen-` infix), at 40, 82 and 120 columns (`--w<cols>`, 40 rows). The keys were
sent with `herdr pane send-keys`, the call the phone's buttons make: `u` marked the row, Enter applied
it, and Claude answered `✔ Updated 1 marketplace`.

| Fixture | State / what's in it |
|---|---|
| `claude--v2283-[fullscreen-]plugin-marketplaces-add--w{40,82,120}.txt` | The tab, `❯` on `+ Add Marketplace`. Footer `Enter to select · u to update · d to remove · Esc to go back`, wrapped onto two rows at 40 columns. Lifts `menu` `Manage marketplaces`: Select, Update (`u`), Go back, Up/Down. No `d` |
| `claude--v2283-[fullscreen-]plugin-marketplaces-pointed--w{40,82,120}.txt` | The same tab, `❯` on `lab-market`. Same reading |
| `claude--v2283-[fullscreen-]plugin-marketplaces-pending--w{40,82,120}.txt` | After `u`: `lab-market [UPDATE]`, `Pending changes: Enter to apply`, footer `Enter to apply changes · Esc to cancel` (two rows at 40 columns). Lifts `menu` `Manage marketplaces`: Apply changes, Cancel, Up/Down |
| `claude--v2283-[fullscreen-]plugin-marketplaces-updated--w{40,82,120}.txt` | After Enter: the menu is closed and the chat shows `✔ Updated 1 marketplace` above an ordinary box. Idle, raw |
| `claude--v2283-plugin-marketplace-detail--w{40,82,120}.txt` | `lab-market`'s page, `❯` on `Browse plugins (6)`, footer `Enter to select · Esc to go back`. The name row sits 29 to 54 rows above the footer, past the generic region scan. Lifts `menu` titled `lab-market`: Select, Go back, Up/Down |
| `claude--v2283-fullscreen-plugin-marketplace-detail--w120.txt` | The same page, full screen, 120 columns: it fits, so it reads as above |
| `claude--v2283-fullscreen-plugin-marketplace-detail--w{40,82}.txt` | **Clipped.** The same page, full screen: taller than the 40-row pane, so Claude clips it at the bottom and the footer is not on screen (at 40 columns the action rows are gone too). The screen names no key, so no grammar reads it and no unread card shows; typing stays refused. Moving the `❯` to the last row does not bring the footer back |
| `claude--v2283-fullscreen-plugin-marketplace-detail-short--w{40,82,120}.txt` | `demo-market`'s page, full screen: short enough to keep its footer. Lifts `menu` titled `demo-market`: Select, Go back, Up/Down |
| `claude--v2283-plugin-marketplace-detail-remove--w82.txt` | `demo-market`'s page with the `❯` on `Remove marketplace`. Lifts `menu` with Go back and Up/Down only: Enter here opens the remove confirm, which the phone cannot read |
| `claude--v2283-plugin-marketplace-detail-updated--w82.txt` | `lab-market`'s page after Enter on `Update marketplace`: `✔ Updated 1 marketplace` above the action rows, `❯` on the Update row. Same reading as the page |
| `claude--v2283-fullscreen-plugin-marketplaces-changed--w{40,82}.txt` | Esc from that page, full screen: back on the tab, whose `▔` edge now carries `Plugins changed. Run /reload-plugins to activate.` At 40 columns the label crowds out the edge's left run (` Plugins changed. Run /reload-plugins… ▔`), which `region-top.ts`'s edge shape does not take, so the marketplaces grammar accepts that crowded edge itself. Same reading as the tab |
| `claude--v2283-plugin-marketplaces-add-form--w82.txt` | Enter on `+ Add Marketplace`: a boxed text field, `Enter to add · Esc to cancel`. Not claimed by the marketplaces grammar; the unread card offers Escape |

## Switch-model confirmation corpus (captured 2026-10-04, Claude Code 2.1.289, herdr 0.9.3, throwaway Herdr pane)

The "Switch model?" confirmation, the footerless screen the `/model` picker opens when the
conversation is cached for the current model. No grammar read it, so the phone showed the
unread-dialog card with Esc and nothing else; `harness/claude/switch-model.ts` reads it now. Made in
a sandbox pane in `/tmp/collie-model-picker` with a one-message conversation (`reply with the single
word ok`), then `/model`, `Up` to move onto the other model, and `s` (this session only). Down for the
second capture of each pair, read back with `herdr pane read --ansi`, the call the bridge's
`/api/pane` route makes. The 50-column pair was captured under `stty cols 50 rows 40`. Byte-faithful,
sandbox content only: no user or host names, home paths or keys.

The screen paints under the `▔` edge, with the effort label spliced in on some reads and not on
others (`claude--v2289-switch-model-yes--w50.txt` has it, its `no` twin is bare), so the grammar keeps
the edge out of `coreSignature`. No key-hint footer. Proven live on 2.1.289: Enter on row 1 switches
the model, Enter on row 2 returns to the picker, Down on row 2 goes to row 1 and Up on row 1 goes to
row 2 (the list wraps), Esc cancels. The digits were not probed and are never sent.

| Fixture | State / what's in it |
|---|---|
| `claude--v2289-switch-model-yes.txt` | 120 columns, the pointer on `1. Yes, switch to Fable 5.1`. Lifts `prompt-select` `Switch model?`: Yes is `Enter`, No is `Down`, `Enter` |
| `claude--v2289-switch-model-no.txt` | 120 columns, the pointer on `2. No, go back` after one `Down`. Yes is `Up`, `Enter`, No is `Enter`. The walk pair of the capture above |
| `claude--v2289-switch-model-yes--w50.txt` | 50 columns: the sub-title and the prose wrap over two and three rows, the edge carries the label. Pointer on row 1 |
| `claude--v2289-switch-model-no--w50.txt` | 50 columns, pointer on row 2, the edge bare. The walk pair of the capture above |

## Claude Code 2.1.291 permission dialog (captured 2026-10-06 from a live pane)

A Bash permission raised by a SUBAGENT, read off a live Herdr pane on the dev lane with
`herdr pane read --ansi`, the call the bridge's `/api/pane` route makes. The phone showed
`PERMISSION REQUIRED / 1 Yes / 2 No` and nothing else: the card kept the question and the command in
the raw mirror above it, which the docked card (ADR 0059) and the Chat view do not show, and a
subagent's request has no journal step either. The prompt-select grammar now reads the dialog's
subject between its top edge and its question (`PromptModel.subject`), and the card shows it.

Byte-faithful, CRLF, no trailing newline, 45 rows. **One sanitization pass, LENGTH-PRESERVING, on
every row it touches:** the home path's user name (`/var/home/devel/`), and the project names in the
command and the warning (`collie-` to `sample-`, `remix` to `forge`). The worker names and the two
agent ids in the transcript above the dialog are kept.

What is new in the layout, against the 2.1.283 permission screens above:

- a `─` rule as the dialog's top edge, the row the region now starts on;
- a header naming the requester, `Bash command · from the general-purpose agent` (bold, then a
  muted `· from …`);
- a one-line description under it, `Restore committed pane route in copy and build`;
- `╌` dashed rules above and below the command, and again above the warning;
- a `│` gutter (dim) down the left of the three command rows and of the warning row
  `Dangerous rm operation on statically-unresolvable target: …`;
- bare `1. Yes` / `2. No` rows, no "always allow" row and no `tell Claude` row;
- the footer `Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents`.

The screen names Claude nowhere (the banner has scrolled away and the rows are bare), so agy's
grammar lifts it, the gap recorded for the lab's Edit-permission screens in the capture-lab section.
It stays in the corpus as a named exception, `KNOWN_FOREIGN_CLAIMS` in `harness/agy/agy.test.ts`,
which fails the day agy stops claiming it.

| Fixture | State / what's in it | Grammar state |
|---|---|---|
| `claude--v2291-permission-bash-subagent.txt` | A subagent's Bash permission, pointer on `1. Yes`. Lifts `prompt-select` (`permission`, `Do you want to proceed?`, Yes `1`, No `2`) from the `─` edge, with the header, the description, the three command rows and the warning as its subject, no `╌` row and no `│` gutter | `blocked` |

## Claude Code 2.1.303 background agent permission with a tall command (reconstructed 2026-10-19)

**Not a capture.** The incident of 2026-10-19 on the dev lane (instance `next`, 8788, a 160 x 45
Herdr pane): a background general-purpose agent ran a Bash command that tripped Claude Code's
dangerous-rm prompt. The phone showed `PERMISSION REQUIRED / Do you want to proceed? / 1 Yes / 2 No`
with no subject, and both taps were refused `no_plan` with no key sent. The dialog was gone from
the pane before anyone read it, so the screen is rebuilt: the command and its description are the
agent transcript's own, byte for byte; the layout (the header, the `╌` fence around the command, the
`│` gutter, the warning row, the bare `1. Yes` / `2. No` rows and the background-agents footer) and
its ANSI are those of the 2.1.291 capture above, checked against the phone's screenshot of the live
screen. The command is word-wrapped at the pane width minus four; at 160 columns the one long `sed`
row breaks after `python3`, as on the screenshot. The transcript rows above the dialog are a neutral
stand-in. One sanitization pass, length-preserving: `/var/home/<user>/projects/collie-workspace` to
`/var/home/devel/projects/sample-workspace`.

The command is 26 rows at 160 columns, so the dialog's `─` edge sits 33 rows above its question,
past the 30-row bound (REGION_SCAN_WINDOW) the subject scan took. The rows inside the `╌` fence now
count as one row against it. The 80-column file is the same screen re-wrapped; the dialog is then 47
rows tall and fits only a pane of 50 rows or more, so on a real 80 x 45 pane its edge scrolls off and
the ask stays refused, which is correct.

Both name Claude nowhere, so agy's grammar claims them, the same named exception as the 2.1.291
file (`KNOWN_FOREIGN_CLAIMS` in `harness/agy/agy.test.ts`).

| Fixture | State / what's in it | Grammar state |
|---|---|---|
| `claude--v2303-permission-bash-bg-agent-rm--w160.txt` | A background agent's Bash permission, pointer on `1. Yes`, a 26-row command and the warning `Dangerous rm operation on possibly-empty variable path: $D/*.wav in ...`. Lifts `prompt-select` (`permission`, `Do you want to proceed?`, Yes `1`, No `2`) from the `─` edge, with the header, the description, the command and the warning as its subject; the ask has a region, so a tap sends its digit | `blocked` |
| `claude--v2303-permission-bash-bg-agent-rm--w80.txt` | The same screen at 80 columns: a 33-row command and a three-row warning. Lifts the same way | `blocked` |

## Claude Code 2.1.322 permission taller than the screen (constructed 2026-11-12)

**Not a capture.** The incident of 2026-11-12 on the dev lane (Chat view on the phone, Claude Code
2.1.322): a subagent asked for a Bash permission whose command was a heredoc of about 100 rows, on a
61-row pane. Claude runs on the alt screen, so the read is the visible grid and nothing above it
(HERDR_API.md, `pane.read`): the dialog's `─` edge, its header and the start of the command were
above the screen. The card showed `Permission required / Do you want to proceed? / Yes / No`, and
the warning row `Dangerous rm operation not ruled out — the shell may read this command differently
than it was parsed` was on the screen but not on the card. The dialog was answered before anyone
captured it, so this screen is built: the layout, the ANSI, the `│` gutter, the `╌` rule, the bare
`1. Yes` / `2. No` rows and the background-agents footer are the 2.1.303 file below's, byte for byte;
the 53 command rows are a neutral stand-in in the shape of the incident's (the end of a TypeScript
heredoc, a `python3 -c` shuffle, a `for` loop over `./run.sh`), paths under `/home/dev`; the warning
row is the incident's own words, from the phone's screenshot of the terminal. 160 columns, 61 rows,
CRLF, no trailing newline, no row above the first command row.

It names Claude nowhere, so agy's grammar claims it, the same named exception as the 2.1.291 and
2.1.303 files (`KNOWN_FOREIGN_CLAIMS` in `harness/agy/agy.test.ts`).

| Fixture | State / what's in it | Grammar state |
|---|---|---|
| `claude--v2322-permission-bash-cut-top--w160.txt` | A subagent's Bash permission, pointer on `1. Yes`, the read starting inside the command: 53 command rows, the `╌` rule, the warning row, the question. Lifts `prompt-select` (`permission`, `Do you want to proceed?`, Yes `1`, No `2`) with `subjectCut` and the 53 rows and the warning (marked `tone: "warning"`) as its subject; the ask has no region, so a tap is still refused and the card says to open Screen | `blocked` |

## Claude Code 2.1.296 question that ends in a fullwidth question mark (reporter's capture, issue 543, 2026-10-20)

A Japanese AskUserQuestion on Claude Code 2.1.296 (Herdr 0.9.0, macOS), captured by the reporter with
`--source visible --format ansi` while the dialog was on screen and attached to the issue. The
reporter replaced the conversation text with neutral text and kept the dialog layout: the stepper chip,
a two-line question that ends in `？` (U+FF1F), four numbered options with their descriptions, the
`5. Type something.` row, a rule, `6. Chat about this` and the footer. The file is the attachment
byte for byte (150 columns, the width of its rules). It names no personal path or name, so nothing
was changed.

The reader looked for an ASCII `?` only, so the question was never found and the dialog stayed a raw
block. It now tests with `hasQuestionMark` (`lib/blocks.ts`), which also takes `？` and the Arabic `؟`.
agy's grammar claims the file too (its fallback takes the row nearest the options as the question),
the same named exception as the 2.1.291 file (`KNOWN_FOREIGN_CLAIMS` in `harness/agy/agy.test.ts`).

| Fixture | State / what's in it | Grammar state |
|---|---|---|
| `claude--v2296-question-fullwidth--w150.txt` | A Japanese one-question AskUserQuestion, pointer on `1.`, the question `...どこを中心にレビューしますか？` on the second of two `│` rows. Lifts `prompt-select` (`select`, five options with Enter after the digit, `5. Type something.` dropped, `Chat about this` keeping `6`) | `blocked` |

## Claude Code 2.1.296 closing rule (captured 2026-10-12, herdr 0.9.3, throwaway Herdr session)

A session renamed with `/rename` (or started with `--name`) makes Claude Code 2.1.296 draw ONE more
row under some dialogs: a rule with the session name set into it, right-aligned, as the very last
row. Every Claude grammar anchors on the last non-blank row being its footer, so each of those
dialogs fell to the unread-dialog card with Esc only. `claude/closing-rule.ts` takes the row off
once, at the adapter's entry points, so the render, the race guard and the bridge's binding check
read the same rows an unnamed session shows ([`harness/claude/closing-rule.ts`](../../lib/harness/claude/closing-rule.ts)).

```
Enter to select · ↑/↓ to navigate · Esc to cancel
──────────────────────────────────────────────────────────────────── capture lab ─
```

The lab was the usual one: a throwaway Herdr server in its own `XDG_CONFIG_HOME`, a `/tmp` git
project, a copied `CLAUDE_CONFIG_DIR` holding only the credentials and a four-key `settings.json`
(classic TUI, `defaultMode` default), deleted after the run, and `stty cols N rows 40` in the pane
for the width. The session was renamed to `capture lab`. Each capture is a
`herdr pane read --source recent --lines 300 --format ansi`, byte for byte. A scan for the user
name, host, home path and e-mail address found none in the promoted files; the only path on them is
`/tmp/nr-lab/project`, and nothing was altered.

**Where the closing rule appears.** Named against unnamed, at 82 columns unless noted:

| Screen | Named session | Unnamed session |
|---|---|---|
| AskUserQuestion, one question | rule under the footer | nothing under the footer |
| AskUserQuestion, pick-many | rule under the footer | nothing |
| AskUserQuestion wizard, question step | rule under the footer (also at 40) | nothing |
| AskUserQuestion wizard, Submit review step | rule under `2. Cancel`, which prints no footer (also at 40) | nothing |
| `/config` | rule under the footer (also at 40) | nothing |
| `/resume` | rule under the footer (also at 40) | nothing |
| Bash and Edit permission | nothing | nothing |
| Plan approval | nothing | nothing |
| `/effort`, `/model`, `/status`, `/tasks`, `/permissions`, `/plugin` | nothing | `/effort` nothing (the others not taken) |
| Folder trust, auto-mode offer | not reachable in a named session | nothing |
| Idle input box | the SESSION NAME sits in the box's TOP border, as before (`claude-lab--idle-labelled-top-border--w83.txt`); no row under the statusline | no label |

So the rule belongs to the AskUserQuestion family and to the two full-screen panels, and the idle
box did not change. The label is the name, right-aligned and followed by one `─`; at 40 columns the
run before it shortens, the form does not change. An unnamed session never draws the row, so the
helper is a no-op there and the existing captures read exactly as they did (the corpus was run
before and after the change: 608 captures, no reading moved).

| Fixture | State / what's in it |
|---|---|
| `claude-lab--ask-single-named-v2296--w82.txt`, `claude-lab--ask-single-v2296--w82.txt` | One question, Red / Blue; rows `Type something.` and `Chat about this`. Lifts `prompt-select` |
| `claude-lab--ask-multi-named-v2296--w82.txt`, `claude-lab--ask-multi-v2296--w82.txt` | One pick-many question, three checkbox rows and a Submit row. Lifts `multi-select` |
| `claude-lab--ask-wizard-named-v2296--w82.txt`, `claude-lab--ask-wizard-v2296--w82.txt` | Two questions, first step. Lifts `wizard` |
| `claude-lab--ask-single-named-v2296--w40.txt`, `claude-lab--ask-single-v2296--w40.txt` | The same single question at 40 columns, footer `Enter to select · ↑/↓ to navigate · Esc` over `to cancel`. Lifts `prompt-select` |
| `claude-lab--ask-multi-named-v2296--w40.txt`, `claude-lab--ask-multi-v2296--w40.txt` | The same pick-many question at 40 columns, footer wrapped the same way. Lifts `multi-select` |
| `claude-lab--ask-wizard-named-v2296--w40.txt`, `claude-lab--ask-wizard-v2296--w40.txt` | The same two-question first step at 40 columns, footer `Enter to select · Tab/Arrow keys to` over `navigate · Esc to cancel`. Lifts `wizard` |
| `claude-lab--ask-wizard-review-named-v2296--w{40,82}.txt`, `claude-lab--ask-wizard-review-v2296--w{40,82}.txt` | The review step with no answer given. Lifts `wizard` (phase `review`) |
| `claude-lab--menu-config-panel-named-v2296--w{40,82}.txt`, `claude-lab--menu-config-panel-v2296--w{40,82}.txt` | `/config`, footer wrapped over two rows at 40 columns. Lifts `menu` |
| `claude-lab--menu-resume-picker-named-v2296--w82.txt`, `claude-lab--menu-resume-picker-v2296--w82.txt`, `claude-lab--menu-resume-picker-named-v2296--w40.txt` | `/resume` with one saved session (82) and two (40, no unnamed twin). Lifts `prompt-select` |

**Not captured, and gaps found on the way.**

- No fixture of the named permission, plan and `/effort` screens: they were read live and carry no
  rule, and the Bash/Edit/plan reading did not change on 2.1.296.
- At 40 columns the select footer wraps over two rows (`Enter to select · ↑/↓ to navigate · Esc` over
  `to cancel`; the wizard's reads `Enter to select · Tab/Arrow keys to` over `navigate · Esc to cancel`).
  Before the fix for issue 422 the single-question and pick-many dialogs read as the unread-dialog card in a session of
  either kind, and the wizard's question step read as a generic `menu`, because every grammar anchors on
  the LAST row being the footer. `classifyFooter` now claims a wrapped group of rows that
  `readKeyHintFooter` reads as one block and whose joined text names `Enter to select`
  (`wrappedSelectFooter` in `claude/markers.ts`), and the grammars measure the options to the group's
  first row (`selectFooterStart`). The 40-column captures of all three are in the table above (issue 422).
- The auto-mode offer that a fresh config shows once (`Make auto mode your default permission mode?`,
  `Yes, set auto mode as my default permission mode` / `No, keep manual mode`) lifts nothing and gets
  no unread-dialog card either: it names no key and carries no numbered `❯` row, so `modalOnScreen`
  declines it. Taken at 82 and 40 columns, not promoted.

## Wizard corpus (captured 2026-07-05, sandbox pane; choreography in `../../lib/grammar/WIZARD_NOTES.md`)

| Fixture | State / what's in it |
|---|---|
| `claude--wizard-q1.txt` | Fresh 3-question wizard: all chips `☐`, Q1 current (its chip carries the bg-highlight SGR — the only *styling*-based marker in the grammars), options with description sub-lines |
| `claude--wizard-q2.txt` | Q1 answered (`☒`), Q2 current — the state right after a digit instant-selected and auto-advanced |
| `claude--wizard-q1-revisit.txt` | Navigated `Left` back to answered Q1: chosen row shows a trailing ` ✔` (`2. UI ✔`), pointer reset to row 1 |
| `claude--wizard-submit.txt` | Submit review step, all answered: `● question / → answer` pairs, `❯ 1. Submit answers / 2. Cancel` — **no hint footer** (the tail anchor differs from every other dialog) |
| `claude--wizard-submit-unanswered.txt` | Review reached by Right-skipping unanswered questions: `⚠ You have not answered all questions`, submit still offered |

## Preview-variant corpus (captured 2026-07-05, sandbox pane; choreography in `../../lib/grammar/NOTES_NOTES.md`)

The PREVIEW variant of AskUserQuestion (`!multiSelect` + ≥1 option with a `preview` field): a
fixed-width option column, the pointed option's preview pane on the right, and the per-question
**notes** affordance (`n to add notes` in the footer). Detected by `grammar/preview-select.ts`;
deliberately NOT matched by prompt-select or the wizard grammar.

| Fixture | State / what's in it |
|---|---|
| `claude--select-preview.txt` | Single preview question, pointer on row 1, `Notes: press n to add notes` hint |
| `claude--select-preview-note-input.txt` | Note input **focused**: placeholder `Add notes on this design…`, footer gains `ctrl+g to edit in nano` |
| `claude--select-preview-note-attached.txt` | Committed note (`Notes: prefer subtle shadows`), input blurred |
| `claude--wizard-preview-q1.txt` | 2-question wizard whose Q1 is a preview step: stepper header above the preview layout |
| `claude--wizard-preview-note-attached.txt` | Same wizard step with a note attached |
| `claude--wizard-multiselect-q1.txt` | **A multiSelect question as one STEP of a wizard** — the shape no grammar owned. Stepper `←  ☐ Toppings  ☐ Crust  ✔ Submit  →`, checkbox rows with description sub-lines, and a navigable **`Next`** row (not `Submit`) because this isn't the last question |
| `claude--wizard-multiselect-checked.txt` | Same step with boxes 1 and 3 ticked; the question chip flips `☐`→`☒` on the FIRST tick — "answered" means touched, not complete |
| `claude--wizard-multiselect-pointer-next.txt` | Same step with the `❯` pointer on the `Next` row — the state the advance macro walks to and verifies before pressing Enter. Note the footer gains `ctrl+g to edit in Vim` here, which is why the signature stops before it |
| `claude--wizard-multiselect-final.txt` | A multiSelect as the **LAST** step: the row reads `Submit`, and the earlier chip shows `☒ Size` |
| `claude--wizard-preview-wrapped-label.txt` | Same wizard step whose **option 1 label wraps** onto two continuation rows, so the numbered rows are no longer adjacent — the shape that used to defeat detection entirely. **Derived**, not captured: the left gutter of `claude--wizard-preview-q1.txt` was rewritten and every byte from the Notes column rightward carried over untouched (the observed live shape came from a real pane whose content can't go in a public repo) |

All sandbox-generated (a scratch pane driven through the bridge) except `claude--working.txt`,
which is a real pane working on this repo. Every `blocked` fixture's menu sits at the **buffer
tail** — the invariant T2's detector leans on.

## omp corpus (captured 2026-08-11, oh-my-pi `omp` v17.2.12, three sandbox panes)

The second adapter's corpus (`web/src/lib/harness/omp/`). omp inverts Claude's composer layout — the
statusline is painted INTO the box's top border, the draft's LAST fragment sits ON the bottom border
with earlier fragments stacked above it, and autocomplete renders BELOW the box — so none of Claude's
chrome constants transfer and every one of these captures had to be re-derived.

That adapter is **Tier 1**: it strips chrome and re-surfaces the statusline and a stranded draft, and
it up-levels **nothing**. So every row below is a capture the adapter must leave as a raw block, and
all twenty-one are asserted that way (`harness/omp.test.ts`). Ten carry a live composer; the other
eleven are modals the reply pre-flight has to refuse, and they are **six picker screens** (`/model`,
`/settings` and `/resume`, each with a moved-selection twin) plus **five `ask`-tool screens**.

**omp's tool-approval dialog now has its own section below** ("OMP tool-approval corpus", captured
2026-09-10). It used to be this corpus's known gap, and the reason it mattered is worth keeping:
`ompBuildBlocks` returns a `raw` block *unconditionally*, so an approval screen could never be
up-levelled whether or not anyone had seen it — but the pre-flight's `false` on one was **inferred**
from the eleven modals here rather than measured, on the one screen where a wrong `true` would be
worst. That inference rested on a premise nothing tested: whether omp draws that screen as a box at
all. It does, and the captures below measure it.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--fresh-idle-widget-below.txt` | `omp--fresh-idle.txt` with one extension widget row added under the `╰─` prompt row, as `setWidget(key, lines, { placement: "belowEditor" })` draws it (issue 468, derived, not a capture). The Surface must read idle, free and not torn: the open box ends on the prompt row, the widget row is content under it | `idle` |
| `omp--fresh-idle-widget-above.txt` | The same widget row over the `╭──` top edge (`placement: "aboveEditor"`, issue 468, derived). The Surface reads idle and free | `idle` |
| `omp--fresh-idle.txt` | Fresh session: welcome tips scrollback, `✔ New session started`, an EMPTY composer. omp paints no placeholder in an empty box — there is no `INPUT_PLACEHOLDERS` analogue to write | `idle` |
| `omp--working.txt` | Mid-turn: `⠸ Working… ⟦esc⟧` braille spinner above an empty composer | `working` |
| `omp--done.txt` | Completed turn, and the `◀ N` variant: omp splices a transcript-scroll indicator into the SAME border it paints the statusline into. Pinned as a known limitation of `extractStatusLines` (the trim stops at the `1` segment) | `idle` |
| `omp--done--tool-result.txt` | Completed turn ending in a boxed tool result (`╰───╯`, corner-to-corner) plus a `※ recap:` line. The negative control for the composer-bottom literal: this box closes with no gutter | `idle` |
| `omp--draft-single.txt` | A stranded draft that fits one row, written into the bottom border: `╰─ list the files in this repo ─╯` | `idle` |
| `omp--draft-ghost-suggestion.txt` | The same draft with omp's **inline completion suggestion** painted after it: `repo` unstyled, then `sitory` in a muted foreground, then the padding. The ghost is not in the input buffer, so `extractInputDraft` must read `list the files in this repo` — reading the row verbatim stalled every reply with "Message didn't reach the input box" (`composerGhost`, omp/markers.ts). **Derived** from `omp--draft-single.txt`: the SGR run and six ghost cells were spliced in and six padding cells taken out, so the row still measures 189 cells and every other byte is carried over | `idle` |
| `omp--draft-ghost-suggestion-busy.txt` | The same ghost on the shape **omp 18** draws while the agent is WORKING: the draft itself carries an explicit theme foreground (`38;2;242;244;248`), so the suggestion is no longer "colour after no colour". The first `composerGhost` rule anchored on the draft being unstyled, found no anchor here, and every busy pane went back to stalling. **Derived** from `omp--draft-ghost-suggestion.txt`: one SGR run spliced in before the draft, and the welcome banner's version retargeted `v17.2.12` → `v18.0.11` (same length), so no cell is added or removed | `idle` |
| `omp--draft-wrapped.txt` | A 355-char draft soft-wrapped over three rows — two `│  …  │` continuations ABOVE the bottom border, which carries the tail (`hand`). Regression fixture for the fold direction | `idle` |
| `omp--menu-dismissed.txt` | The welcome panel (a 100-cell `╭───┴───╮` box) plus an MCP failure notice above an empty composer. Negative control: a second, narrower box on screen must not be spliced into the composer's geometry | `idle` |
| `omp--slash-palette.txt` | `/` typed: the autocomplete renders BELOW the box, at the box's own width, with one wrapped entry (3 rows) — a `skill:…` row, which omp assembles from the capturing machine and which is therefore NOT an omp built-in. `extractInputDraft` reads `"/"` | `idle` |
| `omp--slash-palette--filtered.txt` | `/new` typed: five palette rows below the box, all omp built-ins — but note they are everything omp fuzzy-matched for `new`, an accident of one search rather than a curated set. One of three sources for `lib/agent-commands.ts`'s `omp` catalog (collie draws its own palette for an omp pane, because the chrome strip takes omp's); the other two are the tip line and this table — see below | `idle` |
| `omp--select-menu.txt` | The `ask` tool's single-choice dialog (`╭─ Ask ─╮` box, `❯ ○ Red` rows, an `○ Other (type your own)` free-text escape), footer `Enter select · n note · ↑/↓ move · Esc cancel`. Declined until 2026-10-02; **lifted** since [ADR 0077](../../../../.adr/0077-the-omp-ask-single-select-is-lifted-and-its-multi-select-is-not.md) as a pointed list (`omp/ask.ts`), `Other` included, because the screen it opens is the answer editor the phone already reads | `blocked` |
| `omp--select-menu-moved.txt` | The same dialog with the pointer moved to Blue. Lifted: Red walks `Up` twice | `blocked` |
| `omp--select-multi.txt` | The `ask` tool's multi-select (`☐ Cheese` rows under a `toppings / Submit` chip row), footer `Space/Enter toggle · n note · ↑/↓ move · Tab/←/→ · Esc cancel`. **Declined** ([ADR 0077](../../../../.adr/0077-the-omp-ask-single-select-is-lifted-and-its-multi-select-is-not.md)): Enter toggles here and submits in 18.4.10, and omp never numbers its options, so neither shared toggle recipe (a digit, or a digit-jump then Enter) can drive it | `blocked` |
| `omp--select-multi-checked.txt` | The same dialog mid-selection (`☑ Cheese`) | `blocked` |
| `omp--select-multi-review.txt` | Its review screen — whose body is `1. toppings: Cheese, Olives`, a NUMBERED SUMMARY rather than a numbered menu. The exact digit trap [`.adr/0009`](../../../../.adr/0009-a-generic-menu-is-driven-by-the-keys-it-names.md) exists for | `blocked` |
| `omp--menu-model.txt` | `/model`: a two-pane provider/model picker, footer `Enter assign roles · ↑/↓ providers · → models · type to search · Esc close`. **Declined** — `parseKeyHintFooter` returns `[]` for it (omp writes `<key> <verb>`, not `<key> to <verb>`) | `idle` |
| `omp--menu-model-moved.txt` | The same picker with the selection moved | `idle` |
| `omp--menu-settings.txt` | `/settings`: a tabbed panel. **Declined** — its footer is the ONE omp footer `parseKeyHintFooter` parses, and it yields only `{Jump sections, [Tab]}` + `{Close, [Escape]}`, because `menuKeyFor` rejects the compound tokens (`Enter/Space`, `←/→`, `Type`) its real actions are named with. A modal whose only button is "Jump sections" is worse than the raw mirror | `idle` |
| `omp--menu-settings-moved.txt` | The same panel with the selection moved | `idle` |
| `omp--menu-resume.txt` | `/resume`: the session picker, unboxed (omp 17.x to 18.1): `Resume Session (current folder)`, a rule, a `>` search row, then sessions as blank-separated groups, the pointer `❯` in column 0, footer `[Del/⌫ delete · Enter select · Tab all projects · Esc cancel]`. One titled session (three rows) and two UNTITLED ones that print only first prompt and meta (two rows). **Lifted** since [ADR 0076](../../../../.adr/0076-the-omp-resume-picker-is-lifted-and-every-omp-modal-has-a-way-out.md) (`omp/resume.ts`): the footer prints `Enter select`, so a tap is the pointer walk plus Enter. It was declined until then because `parseKeyHintFooter` returns `[]` for the footer, and `Del` is neither on `menuKeyFor`'s whitelist nor a key `pane.send_keys` accepts, which is why delete is not on the card | `idle` |
| `omp--menu-resume-moved.txt` | The same picker with the pointer on the third session, a two-row one. Lifted: the first two walk Up | `idle` |

**No picker's confirm key was ever pressed.** Every dialog here was driven onto the screen, captured,
and dismissed with `Escape`.

**This corpus is also the whole provenance of omp's slash catalog** (`lib/agent-commands.ts`), because
omp ships no command reference to read. A command may only enter that catalog on one of three
warrants, and each row there is marked with which:

1. **A palette row** — a line of omp's own `/` autocomplete in the two captures above.
2. **omp's own tip line** — `` Tip: `/shake` rips heavy tool results out of context to reclaim tokens
   without a full /compact `` , printed above the composer in 8 of these 20 captures. It names
   `/shake` and `/compact` outright and is where both of their descriptions come from.
3. **This table** — a command it records as having been TYPED to produce a fixture (`/model`,
   `/settings`, `/resume`). That the command was run and its screen captured is stronger evidence
   that it exists than a palette row is; it is weaker on what the command *does*, so those rows are
   described by the screen and nothing further.

If you extend the catalog, extend this list first. A command with no warrant here is a guess, and the
catalog types itself into a live shell.

**Sanitized in place, length-preserving — no capture here is raw.** Everything identifying was
rewritten to a fabricated equivalent of the SAME byte length, ASCII for ASCII, so every row's column
alignment and display width survives byte-for-byte. Two classes were replaced, across all 20 files at
once:

- **Environment.** The cwd reads `…abc-0123456789ab/scratchpad/omp-sandbox`; MCP servers read `alfa` /
  `Sample Hub` / `example-cli` / `sandcastle` / `diagram-validator` / `skyline` / `pear` / `spinner`;
  session titles are sandbox prompts and the palette entry reads `skill:sample-doc-tool` over an
  `example.test` URL.
- **Vendor account state.** omp prints the provider a session runs on (the welcome panel's centred
  line) and, in `/model`, marks with `●` which providers the user is signed into above the `○`
  catalogue of the rest. Every name in that `●` column — and every `<provider>/<model>` row it feeds
  in the right pane — was replaced, so both panes stay in sync: `amazon-bedrock`→`example-vendor`,
  `cursor`→`vendor`, `bedrock-mantle`→`example-mantle`, `google`→`sample`, `llama.cpp`→`local-rig`,
  `lm-studio`→`local-lab`, `ollama`→`native`. **Count on yours, not on this list** — the hit counts are
  a property of one capture session, not of omp. `google` and `ollama` match only when NOT
  followed by `-`: the hyphenated `google-vertex` / `google-gemini-cli` / `google-antigravity` /
  `ollama-cloud` rows live in the `○` column, which is omp's shipped catalogue — the same on every
  install, so it is not user data and stays verbatim. `Cursor` also survives inside `/settings`' own
  `Show Hardware Cursor` label, which is a terminal setting, not the vendor.

What the pass deliberately keeps is the SHAPE the detectors read — seven configured providers, their
model counts, the `●`/`○` split, every column boundary. **Redo this before `git add`, not after.** The
whole-corpus check is that `amazon-bedrock|bedrock-mantle|cursor|llama\.cpp|lm-studio` returns only
the two `Show Hardware Cursor` lines, and that `/Users/`, `/home/`, an email, a
`sk-`/`ghp_`/`AKIA`-shaped string and a session UUID each return nothing.

**⚠ Line endings vary per fixture and must NOT be normalised.** Each capture is either **all-CRLF or
all-LF** — never mixed, never a lone `\r`, and none ends in a trailing newline — so a file's CRLF
count always equals its `wc -l`, one FEWER than the rows it draws (27 CRLFs ⇒ 28 rows). The counts
below are that `wc -l`, i.e. what `grep -c` reports. Twelve are all-CRLF: `menu-dismissed` 27, `select-menu` and
`select-menu-moved` 55, `menu-model*` / `menu-resume*` / `menu-settings*` 56, `select-multi*` 58. The
other ten — `fresh-idle`, `working`, `done`, `done--tool-result`, `draft-single`,
`draft-ghost-suggestion`, `draft-ghost-suggestion-busy`, `draft-wrapped`, `slash-palette` and
`slash-palette--filtered` — are all-LF
with **zero**. The alternate screen is a
good guess at which is which but not a rule: `omp--menu-dismissed.txt` paints an ordinary inline
screen and is still all-CRLF, so re-measure rather than infer (`grep -c $'\r' <file>`). Any edit must
be made in **binary mode**; a text-mode Python pass silently strips `\r` and changes every byte count.

Two more things a future omp detector must not assume. omp's pickers run on the **alternate screen**,
so `pane.read source=recent` returns exactly `viewport_rows` lines with no scrollback — "there is
transcript above the dialog" is not available as corroborating evidence the way it is for Claude. And
omp's `agent_status` stays `idle` while a picker is up; only the `ask` tool flips it to `blocked`.
**Nothing may gate on `blocked`.**

## OMP 18.1.10 rule composer corpus (captured 2026-09-05, herdr 0.8.x, version not recorded by the capture, sandbox pane)

Three byte-faithful `pane.read format:ansi` captures from a throwaway Herdr pane in a generic git
sandbox, with OMP 18.1.10 launched under an isolated `composer.shape: rule` config overlay. No
substitution was needed: the visible cwd is the generic `…ie-rule-sandbox`, the draft text is
synthetic, and the files contain no account, host, home-directory, session, credential-shaped string
or UUID. All three are CRLF throughout with no trailing newline; their `wc -l` counts are 28, 28 and
32 respectively.

This shape has no bottom border. Its OMP-local scanner (`harness/omp/rule.ts`) therefore accepts only
the complete renderer choreography at the pane tail: a top rule directly adjacent to `❯`, at most
100 two-space continuation rows, exactly one blank gap, then one standalone status row as the final
non-blank row. The OMP modal corpus and every Claude, Codex and Grok fixture are rejection cohorts;
the adapter conformance suite requires `composerReady` and its prompt binding to decline them.
Nothing is shared with the Claude harness beyond independently recognizing similar glyph geometry.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-rule-idle.txt` | Empty `❯` row below the top rule, one blank gap, then the standalone status row | `idle` |
| `omp--v18-rule-draft.txt` | The same tail with `COLLIE_RULE_DRAFT` stranded on its single prompt row | `idle` |
| `omp--v18-rule-wrapped.txt` | A five-row wrapped draft whose final `s` is a styled inline suggestion, not part of the input buffer | `idle` |

Live verification drove this checkout's real Collie UI against the same OMP 18.1.10 sandbox. With
`COLLIE_RULE_18110_STALE` stranded in the rule composer, the guard bound the clear to that exact
prompt, typed `COLLIE_RULE_18110_LIVE_ACK` with `submit:false`, read the pane back, then issued the
empty `submit:true`; the pane rendered the exact marker and not the stale prefix. With `/model` open,
the UI retained `COLLIE_RULE_18110_MODAL_GUARD`, offered the explicit override, sent no `/reply` or
`/keys` write, and left the modal unchanged.

## OMP tool-approval corpus (captured 2026-09-10, oh-my-pi `omp` v18.1.17, herdr 0.9.0, two sandbox panes)

Three byte-faithful `pane.read format:ansi` captures from throwaway Herdr panes in
`/tmp/collie-omp-sandbox` (a `git init` repo), taken with `scripts/capture-fixture.sh`. They close the
gap `harness/omp/index.ts` named: the tool-approval dialog, which the omp adapter declined without
anyone ever having captured it.

**One sanitization pass, LENGTH-PRESERVING.** The operator's statusline is the final row and names
per-account quota. Two substitutions there, both same-length and with the SGR escape sequences left
untouched: every DIGIT becomes `0`, and the account labels become generic (`A`/`B`/`C`/`D` for the
Claude profiles, `codex1`/`codex2` for the Codex accounts). The row's byte length is unchanged — 1267
bytes before and after, all three files. Nothing else needed substitution: no username, hostname,
home path, session id or credential-shaped string appears in any of the three. LF throughout with no
trailing newline; their `wc -l` counts are 52, 48 and 48.

The dialog is a BOX AT COLUMN 0 that spans the pane, titled `Allow tool: <tool>`, with two option
rows (`Approve` then `Deny`) and an `up/down navigate  enter select  esc cancel` footer. Every row of
it opens with a Box Drawing character — `╭`, `│`, `╰` — which is what `markers.ts`'s `BOX_ROW` matches,
so `locateComposer` refuses the composer beneath it. That is the premise `omp/index.ts` had to infer
and these captures measure.

**The body fields are not fixed.** A bash approval gated by a config `approval: prompt` pattern
carries `Reason:` (naming the pattern) and `Command:`. A `write` approval gated by
`--approval-mode always-ask` carries `Path:` and `Content:`, and `Content:` runs onto its own row, so
a body field can be multi-line. `Reason:` appeared only on the pattern-gated capture, so it looks
tied to WHY approval was requested rather than to the tool — one example each, so that is a
hypothesis, not a finding.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--approval-bash.txt` | bash approval from a config pattern: `Reason: Prompt required by bash pattern: gh issue create *`, `Command: gh issue create --help`, Approve selected | `blocked` |
| `omp--approval-write.txt` | `write` approval under `--approval-mode always-ask`: `Path:` plus a multi-row `Content:`, Approve selected | `blocked` |
| `omp--approval-write--deny.txt` | The same screen with Deny selected. Three rows differ from the capture above: the two option rows, which swap the U+F054 marker, and the `Working…` spinner row, whose visible text is identical but whose SGR styling is not (the spinner was mid-animation) | `blocked` |

Keys live-probed on the real dialogs, not inferred. `y` is NOT a shortcut: the dialog was unchanged,
no character was typed anywhere, and the command did not run. `enter` selects the marked row — on the
bash dialog it approved and `gh issue create --help` then ran. `down` moves the U+F054 marker from
`Approve` to `Deny`, which is the entire difference between the two `write` captures. `esc` cancels —
probed on the `write` dialog, with the target file verified absent afterwards. One reproduction trap
worth recording: `read` is auto-approved even under `--approval-mode always-ask`, so a read call
paints no dialog and cannot be used to generate one.

Since [ADR 0078](../../../../.adr/0078-the-omp-tool-approval-is-lifted-and-deny-never-lands-on-approve.md)
all three lift as a card (`omp/approval.ts`): Approve, Deny and Cancel, the command or the path and
content in Approve's description. They are the evidence for the `nerd` preset: U+F054 as the pointer
over the text-keycap footer. The usage strip under the box stays out of the signature.

## OMP `/tree` capture (2026-09-13, oh-my-pi `omp` v18.1.19, throwaway Herdr pane)

One byte-faithful `pane.read format:ansi` capture, and the only thing it is evidence for is that omp
has `/tree` and what omp paints for it. The harness bar's omp rows each name a capture, so the Tree
button waited on this file rather than on the argument that omp is a pi fork
([`harness-bar.ts`](../../lib/harness-bar.ts)).

omp 18.1.19 was installed into a throwaway prefix and run in `/tmp/fable-omp-sandbox`, a `git init`
repo. Its five-step first-run setup was skipped with `Escape`, so the session has **no model at all**
— the screen carries omp's own `No models available` warning. `/tree` still works, which is itself the
finding: the command is local to the TUI and needs no provider.

The screen is a box at column 0 titled `Session Tree`, with a long hint row
(`Enter: switch. Alt+↑/↓: previous/next turn. PgUp/PgDn (←/→): page. …`), a `Search:` row, a rule, and
then the filtered list, which here reads `1 entries hidden by the current filter [default]` over
`Press Alt+A to show all, Alt+D for default` and `(0/1)`. `Alt+A` was probed: it reveals the one entry
as `› • [thinking: high]` and flips the footer to `[all]`. `Alt+D` put the default filter back, and the
capture is that default state — what `/tree` paints on its own, with nothing driven after it.

CRLF throughout with no trailing newline; `wc -l` is 35. **No sanitization pass was needed**, and that
is verified rather than assumed: the file contains no username, hostname, home path, email, session id,
credential-shaped string or UUID, and the modal covers the statusline that would otherwise carry the
cwd. The session had no provider signed in, so there is no vendor account state to rewrite either.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--tree.txt` | The welcome panel and the `No models available` warning above a `╭─ Session Tree ─╮` box: hint row, `Search:` row, rule, then the default filter's `1 entries hidden` notice and `(0/1)` | `idle` |

`/tree` was dismissed with `Escape`; nothing in the tree was ever switched to.

## OMP empty-editor key hint (captured 2026-09-30, oh-my-pi `omp` v18.4.4, herdr 0.9.2, throwaway Herdr panes)

Four byte-faithful `pane.read format:ansi` captures, taken with `scripts/capture-fixture.sh`. The
first three come from fresh omp sessions in `/tmp`, one per composer shape. The rule and pi shapes ran under a
`--config` overlay that set only `composer.shape`. omp 18.4 paints a key hint into an EMPTY editor:
the Shift+Tab key glyphs in the accent colour, one space, then `to change thinking effort` in dim
italic, right-aligned in the draft row. The hint is not in the input buffer and goes away with the
first typed character. Read as text, the row was a draft of the two key glyphs, so every fresh
session showed "Draft in terminal". `draftPlaceholder` (`harness/omp/markers.ts`) now recognises
the hint by the renderer's shape.

omp's `composer-hints.ts` builds a second hint from the same parts, and it wins over the effort
hint: `← ← to see N running agents`, painted while a background subagent runs. Its key run is two
glyphs with a space between them, which the effort hint never tests. `omp--fresh-agents-hint.txt`
pins it in the boxed shape. It was captured 2026-10-02 on omp v18.4.10 and herdr 0.9.3, after one
`task` subagent was started in the background. omp retires a hint after its gesture is used three
times, and the capturing operator's own count had retired it, so this session ran on a copy of the
agent directory (`PI_CODING_AGENT_DIR`) with the hint counter cleared.

The operator's statusline template shows the model and the context meter, plus the subagent count
and git branch when there are any. The agents capture ran in a fresh `git init` sandbox, so its row
shows `1` and `main`. No cwd, host or account appears. **No sanitization pass was needed.** All four are CRLF with no trailing
newline; their `wc -l` counts are 2, 4, 4 and 2.

**The two boxed captures are deliberately outside the `extractStatusLines` content assertion.**
Every other boxed fixture is held to a status row that starts with `π`, ends with `▶` and names the
branch (`chrome.test.ts`). That is the default powerline template the rest of the corpus carries.
These two carry the operator's own template, which is neither, so they are held only to the shape
half of that test: exactly one styled row with more than one segment.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--fresh-effort-hint.txt` | Boxed composer on a fresh session: the hint right-aligned in the `╰─ … ─╯` bottom border | `idle` |
| `omp--v18-rule-effort-hint.txt` | `rule` composer: the hint right-aligned on the empty `❯` row, then the blank gap and the status row | `idle` |
| `omp--v18-pi-effort-hint.txt` | `pi` composer: the hint right-aligned on the single draft row between the two rules, status row below | `idle` |
| `omp--fresh-agents-hint.txt` | Boxed composer with a background subagent running: `← ← to see 1 running agent` right-aligned in the bottom border | `idle` |

## OMP `claude` and `borderless` composer corpus (captured 2026-10-03, oh-my-pi `omp` v18.4.10, herdr 0.9.3, throwaway Herdr pane)

Eight byte-faithful `pane.read format:ansi` captures, taken with `scripts/capture-fixture.sh` from one throwaway Herdr
pane, for [issue #343](https://github.com/AltanS/collie/issues/343): on omp 18.3.0 `composer.shape: claude` and
`composer.shape: borderless` showed no composer to Collie, so `composerReady` was false and every Send asked
"Type anyway?". Each shape ran under a `--config` overlay that set only `composer.shape`, in a fresh `git init` sandbox
named `collie-omp-shape-sandbox` under `/tmp`, with `PI_CODING_AGENT_DIR` pointing at a copy of the agent directory that
held nothing but `config.yml`. That keeps the operator's credentials, sessions and hint counters out of the pane, and
it is why the status row reads `no-model` and the screen carries omp's `No models available` warning and an
`Update Available` banner. No prompt was sent to any model: the drafts were typed into the editor and never submitted.
The copy, the sandbox and the overlays were deleted afterwards. **No sanitization pass was needed**: no home path, host,
account, session id or UUID appears, and the draft text is synthetic. All eight are CRLF with no trailing newline; their
`wc -l` counts are 34 to 36 (`claude`) and 32 to 34 (`borderless`).

Both shapes draw the `❯` gutter, which the `rule` scanner and the `pi` scanner do not read, so `harness/omp/glyph-prompt.ts`
locates them from their own tails:

- **`claude`**: a top rule, the `❯` row and its two-space continuation rows, a bottom rule, then the status row as the last
  non-blank row, **with no blank gap**. The two rules are full width and painted in one colour. With a named session
  (`/rename`) the top rule carries the title chip right-aligned, `──── Shape lab title ─`, which omp builds from the
  status line's `session_name` segment; the bottom rule never carries one. The reporter's 18.3.0 paste has a bottom rule
  shorter than the top, which 18.4.10 does not draw, so the locator takes a bottom rule of any length from eight glyphs up. The 18.3.0 form (a title with no closing rule glyph, where 18.4.10 ends it ` Title ─`, and a shorter bottom rule) is accepted by description and has no capture yet.
- **`borderless`**: no rule at all. A blank spacer row, the `❯` row and its continuation rows, then the status row directly
  under them as the last non-blank row. Because nothing frames it, the locator requires the whole tail: a status row of one
  leading space and styled fields joined by a separator glyph painted as a segment of its own, nothing below it, no box row,
  and no modal footer.

In both shapes omp 18.4.10 paints the empty-editor key hint right-aligned on the `❯` row (`⇧⇥ to change thinking effort`),
which is not a draft, and the `❯` glyph itself is unstyled while the draft text carries a foreground. The wrapped drafts
are one 313-character line wrapped over three rows at 120 columns.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-4-claude-idle.txt` | Welcome panel, tip, warning and update banner, then the full-width top rule, an empty `❯` row with the key hint, the bottom rule and the status row. No session title in the top rule | not recorded |
| `omp--v18-4-claude-draft.txt` | The same tail with `COLLIE_CLAUDE_SHAPE_DRAFT` on the `❯` row | not recorded |
| `omp--v18-4-claude-wrapped.txt` | A 313-character draft wrapped over three rows, the last two behind the two-space gutter | not recorded |
| `omp--v18-4-claude-titled.txt` | After `/rename Shape lab title`: a `Session renamed to …` notice, and the title chip right-aligned in the top rule | not recorded |
| `omp--v18-4-claude-titled-draft.txt` | The titled tail with `COLLIE_TITLED_DRAFT` on the `❯` row | not recorded |
| `omp--v18-4-borderless-idle.txt` | The update banner, a blank row, an empty `❯` row with the key hint and the status row directly under it | not recorded |
| `omp--v18-4-borderless-draft.txt` | The same tail with `COLLIE_BORDERLESS_DRAFT` on the `❯` row | not recorded |
| `omp--v18-4-borderless-wrapped.txt` | The same 313-character draft wrapped over three rows above the status row | not recorded |

Both locators are fail-closed: every other omp capture (each modal, the boxed, `rule` and `pi` composers) and every claude,
codex and grok capture is a rejection cohort, asserted to decline in `harness/omp.test.ts`, and the two shapes decline each
other's captures. Not captured, and so not read: a `Working` pane (it needs a model; the reporter's status row starts with
a spinner and a timer, which the locator does not inspect beyond the separator segment), the slash palette (it replaces the
status row, so the tail no longer matches and the composer reads as absent), and a status row without a separator glyph.

## OMP 18.4.10 modal corpus (captured 2026-10-02, oh-my-pi `omp` v18.4.10)

Nine captures from omp 18.4.10 (five more for the `ask` tool, five for the tool approval and twenty-three for the model picker follow below), byte-faithful but for the sanitization pass below, taken to lift `/resume` and to give every other omp modal a declared way out ([ADR 0076](../../../../.adr/0076-the-omp-resume-picker-is-lifted-and-every-omp-modal-has-a-way-out.md)).
omp 18.4 draws its pickers as a rounded box that fills the pane (59 rows by 109 columns here) and prints **glyph keycaps** in the footer: `⏎` for Enter, `⌦/⌫` for delete, `⇥` for Tab, `⎋` for Escape. omp 17.x to 18.1 printed the same keys as words (`Enter`, `Del/⌫`, `Tab`, `Esc`), so the corpus now holds both dialects of the footer, and `omp/modal.ts` accepts exactly the six spellings of the way out (`⎋ cancel`, `⎋ close`, `⎋ to close`, `Esc cancel`, `Esc close`, `Esc to close`).

The `/resume` captures are the boxed layout of that picker: a titled top border (`╭─ Resume Session (current folder) ─…╮`), a `│ > <typed text> │` search row, sessions as blank-separated groups of three rows (title, first prompt, meta), and a bracketed footer, then the bottom border. The meta row reads `<age> ago · <size> · [current ·] ✔ done|⚠ interrupted · [⑂ fork] · [<cwd>]`, with a double space on each side of every `·`. Both sessions in these captures share one title, so the meta row is what tells them apart on the card. `omp--v18-4-resume-nomatch.txt` is the state with no row to point at: the grammar declines it, and the unread-dialog card with its Escape button stands over the raw mirror.

**One sanitization pass, LENGTH-PRESERVING, two substitutions, ASCII for ASCII and with every SGR
escape left untouched**, so each row keeps its byte length and its cell width:

- **The session id.** `omp--v18-4-composer-idle.txt` printed the forked session's UUID twice, in the
  `return to original: omp --resume <id>` notice and on the wrapped row under it. Both read
  `00000000-0000-7000-8000-000000000000`.
- **The cwd.** `~/projects/collie-workspace` became `~/projects/sample-workspace` on the composer
  powerline (`omp--v18-4-composer-idle.txt`), on the `/settings` preview row
  (`omp--v18-4-menu-settings.txt`) and on both meta rows of `omp--v18-4-resume-all-projects.txt`.

Kept verbatim, on purpose: the session title and first prompt (a sandbox request, quoted in the
transcript, the welcome panel's Recent sessions and the `/tree` list as well), the transcript itself,
the `GPT-6 Luna` model and the `openrouter` provider, which the older omp captures above already
print, and the `/model` catalogue. The whole-corpus check after the pass: a UUID pattern matches only
the zero id, and `/home/`, `/Users/`, an email, an `sk-`/`ghp_`/`AKIA`-shaped string, an OSC escape
and `collie-workspace` match nothing.

**Five more, the same day, for the `ask` tool** ([ADR 0077](../../../../.adr/0077-the-omp-ask-single-select-is-lifted-and-its-multi-select-is-not.md)),
from the lead's own pane at 108 columns by 210 and 284 rows. Each prompt asked omp to call `ask`
exactly once (`Pick a color` with Red, Green, Blue; then `Pick toppings` with Cheese, Olives, Basil and
`multi=true`). The moved, note and checked states are one `Down`, one `n` and one `Space` from the
dialog as it opened. The dialog replaces the composer, so no statusline and no cwd is on screen; above the
box is the session's own transcript (the same `Render Fancy Content in Terminal` session as the
captures above, its welcome splash, its earlier answered and cancelled `ask` calls) and a working row
(`⎋ Choosing a color`). **No sanitization pass was needed**, and that is checked rather than
assumed: a UUID pattern, `/home/`, `/Users/`, `/tmp`, an email, an `sk-`/`ghp_`/`AKIA`-shaped string,
an OSC escape, a host name and `collie-workspace` match nothing in the five files. All five are CRLF
with no trailing newline; `wc -l` is 209 for the three single-question color captures and 283 for the
two toppings captures.

The two footers are the version drift the grammar is built around. The single-select footer is the
17.2.12 one in glyph keycaps, `⏎ select · n note · ↑/↓ move · ⎋ cancel`. The multi-select footer
CHANGED MEANING: 17.2.12 printed `Space/Enter toggle`, 18.4.10 prints `␣ toggle · ⏎ submit`, and
omp 18.4.10's source confirms that Enter on an option there submits the checked set at once.

`omp--v18-4-tree.txt` is the one capture here without a way out: neither it nor `omp--tree.txt` prints an Esc segment (the hint row is clipped), so `ompModalOnScreen` answers false on it and it keeps no card.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-4-composer-idle.txt` | 177 rows: a long transcript, `Resumed session`, and `✔ Session forked · return to original: omp --resume <id> or /resume`, then an EMPTY boxed composer whose top border carries the 18.4 powerline with a context meter (`▶─2%───┃─1.1M─`). A composer, `composerReady` true, no card | `idle` |
| `omp--v18-4-menu-model.txt` | `/model`: the two-pane `╭─ Models ─┬─╮` picker, footer `⏎/→ models · ↑/↓ providers · type to search · Alt+←/Alt+→ kind · ⎋ close`. Stays raw; gets the card | not recorded |
| `omp--v18-4-menu-settings.txt` | `/settings`: the tabbed panel, footer `⏎/␣ to change · ⇥ to jump sections · ←/→ to switch tabs · Type to search · ⎋ to close`. Stays raw; gets the card | not recorded |
| `omp--v18-4-tree.txt` | `/tree`: 182 rows, the welcome panel and a long transcript above a `╭─ Session Tree ─╮` box whose hint row is clipped (`⇧⏎: summa…`). No footer names a way out, so no card | not recorded |
| `omp--v18-4-resume.txt` | `/resume` in the current folder, two sessions that share the title `Render Fancy Content in Terminal`, the pointer on the first. Lifts as a `prompt-select`: Enter, Down+Enter, then Cancel | not recorded |
| `omp--v18-4-resume-moved.txt` | The same screen with the pointer on the second session: Up+Enter, Enter, Cancel | not recorded |
| `omp--v18-4-resume-untitled-dated.txt` | Four sessions: an untitled one that prints two rows (first prompt, meta; `just now`), two titled ones, and one nine days old whose age reads `9/20/2026`; the pointer on the third. The two extra session logs were hand-made copies of a real one (new id, `touch -d`, title rows removed) so omp rendered the shapes itself, and deleted after the capture | not recorded |
| `omp--v18-4-resume-search.txt` | `ab` typed in the search row: both sessions still match, in the other order, the pointer on the first | not recorded |
| `omp--v18-4-resume-all-projects.txt` | After `⇥`: the title reads `(all projects)`, every meta row ends in the session's cwd, and the footer offers `⇥ current folder` | not recorded |
| `omp--v18-4-resume-nomatch.txt` | `abzzzzqq` typed: `No sessions in current folder. Press ⇥ to view all.` and no session row. The grammar declines, the card stands | not recorded |
| `omp--v18-4-ask-single.txt` | The `ask` tool's one-question single-select dialog: `╭─ Ask ─╮`, `Pick a color`, `❯ ○ Red`, `○ Green`, `○ Blue`, `○ Other (type your own)`, two blank body rows, footer `⏎ select · n note · ↑/↓ move · ⎋ cancel`. Lifts as a `prompt-select` (`omp/ask.ts`): Enter, then one more `Down` per row, then Cancel | not recorded |
| `omp--v18-4-ask-single-moved.txt` | The same dialog after one `Down`: the pointer on Green. Red walks `Up` | not recorded |
| `omp--v18-4-ask-note-editor.txt` | `n` on Green: the prompt-style answer editor titled `Note for Green: Pick a color`, an empty `│ > ` row, hint `⏎ or Ctrl+Q submit  ⎋ cancel  Ctrl+G external editor`. An input: `composerReady` true, no card | not recorded |
| `omp--v18-4-ask-multi.txt` | The multi-select dialog: the tab strip `toppings    Submit`, `Pick toppings`, `❯ ☐ Cheese`, `☐ Olives`, `☐ Basil`, `☐ Other (type your own)`, footer `␣ toggle · ⏎ submit · ↑/↓ move · ⇥/←/→ · ⎋ cancel`. Stays raw, gets the card | not recorded |
| `omp--v18-4-ask-multi-checked.txt` | The same dialog after one `Space`: `❯ ☑ Cheese`. Stays raw, gets the card | not recorded |

**Five more, the same day, for the tool-approval dialog** ([ADR 0078](../../../../.adr/0078-the-omp-tool-approval-is-lifted-and-deny-never-lands-on-approve.md)),
from the same session at 108 columns, 300 rows each. Each prompt asked omp for one harmless call,
`echo hello-approval` or a file under `/tmp/omp-sandbox-approval`, with approval required for every
call and no config pattern behind it, so the box carries no `Reason:` row. The moved states are one `Down` from the dialog as it opened.
These are the evidence for the `unicode` preset: the pointer is `❯` and the footer prints glyph
keycaps, `↑/↓ navigate  ⏎ select  ⎋ cancel`, segments split by two spaces. No usage strip sits under
the box. The pointed row's band is `rgb(0,130,179)` here and `rgb(60,56,54)` in the 18.1.17 captures,
which is why only the glyph is read (`omp/APPROVAL_NOTES.md`). **No sanitization pass was needed**,
and that is checked rather than assumed: the operator's user name and host names, `collie-workspace`,
`/home/`, `/Users/`, `/var/home`, a UUID pattern, an email, an `sk-`/`ghp_`/`AKIA`-shaped string, a
long hex or base64 token and an OSC escape match nothing in the five files. The only paths are the
sandbox's. All five are CRLF with no trailing newline; `wc -l` is 299.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-4-approval-bash.txt` | `╭─ Allow tool: bash ─╮`, `Command: echo hello-approval`, `❯ Approve`, `Deny`. Lifts as a card: Approve sends `Enter`, Deny `Down` `Enter`, Cancel `Escape` | not recorded |
| `omp--v18-4-approval-bash-moved.txt` | The same dialog after one `Down`: `❯ Deny`. Approve sends `Up` `Enter`, Deny still `Down` `Enter` | not recorded |
| `omp--v18-4-approval-write.txt` | `Allow tool: write`, `Path: /tmp/omp-sandbox-approval/note.txt`, `Content:`, `hello approval`, the pointer on Approve. Above it, the transcript records the denied shell command, then the call's own streaming preview | not recorded |
| `omp--v18-4-approval-write-moved.txt` | The same dialog after one `Down`: `❯ Deny` | not recorded |
| `omp--v18-4-approval-write-long.txt` | A `write` of fourteen rows, `sample line N for the approval dialog`: the box grows to hold them all. The card shows all fourteen, and so does the raw mirror above it | not recorded |

**Twenty-three more, the same day, for the compact model picker** ([ADR 0079](../../../../.adr/0079-the-omp-model-picker-is-lifted-as-its-visible-window.md)),
opened with `/switch` in a throwaway Herdr tab. omp ran with a sandbox `HOME` under `/tmp`, a copy of
an omp setup with dummy provider keys, so the catalogue is omp's own and no real key or session is in
it; the real `~/.omp` was not touched. The pane was 219 columns by 63 rows (a window of 16 rows), 107
or 103 by 61 (15 rows), 103 by 30 (5 rows, omp's floor) and 74 by 61. Each moved state is the named
keys from the screen before it, sent with `herdr pane send-keys`. The context meter grew past some
models' windows on its own (11k against `openai/gpt-4`'s 8.2k), and for the shortened rows a few local
`!cat` runs of random words grew it to 157k. `Enter` was never pressed on a model. **No sanitization
pass was needed**, and that is checked rather than assumed: the operator's user name and host names,
`collie-workspace`, `/home/`, `/Users/`, `/var/home`, a UUID pattern, an email, an `sk-`/`ghp_`/`AKIA`-
shaped string, a long hex or base64 token and an OSC escape match nothing in the 23 files (the one
email-shaped hit is the model id `openrouter/thinkingmachines/inkling`). Above the box is the sandbox
session's splash and its `omp-s3/cwd` powerline. All are CRLF with no trailing newline; `wc -l` is
62, 60 or 29.

The session footer is `↑/↓ models · ⏎ use for this session · type to search · @ quick roles · ⎋ close
· Alt+P task model`. It ends one segment PAST its way out, which `omp/modal.ts` now accepts in this one
shape. Eighteen captures lift as a `prompt-select` (`omp/switch.ts`): one button per model row on
screen, by its full id, walked from the pointer, then Close. The current model and over-context rows
are counted in every walk and not offered; the card's name ends `● current: <id>`. The other five decline.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-4-switch.txt` | 219 columns. The picker as it opens: three recents, the rule, then the list; the pointer on the current `anthropic/claude-opus-5-5 ●` below the rule; scrollbar thumb at the top; chips row `● current`. Lifts: Up×3 to Up×1 for the recents, Enter on the current, Down×n below | not recorded |
| `omp--v18-4-switch-moved.txt` | One `Down`: the pointer on `claude-fable-5-1`, the current model one `Up` away, chips row blank | not recorded |
| `omp--v18-4-switch-moved-up.txt` | From the opening screen, one `Up`: the pointer jumped the rule onto `claude-sonnet-5-5`. The current model is one `Down` away although the rule sits between on screen | not recorded |
| `omp--v18-4-switch-top.txt` | The pointer on the first recent, `openrouter/google/gemini-3.8-flash` | not recorded |
| `omp--v18-4-switch-wrapped.txt` | One more `Up`: the list WRAPPED to its last model, `openrouter/xiaomi/mimo-v2.6-pro-ultraspeed`, at the window's bottom edge, thumb at the bottom. Every walk is `Up` | not recorded |
| `omp--v18-4-switch-top-edge.txt` | From the wrapped screen, `Up` to the window's top edge: the same rows, the pointer on the first, every walk `Down` | not recorded |
| `omp--v18-4-switch-search.txt` | `sonnet` typed: the first result, the rule after it, a scrollbar | not recorded |
| `omp--v18-4-switch-search-short.txt` | `opus-5` typed: 13 results, blank rows pad the window, no scrollbar, no rule; the pointer on the current model | not recorded |
| `omp--v18-4-switch-search-short-moved.txt` | The same after two `Down` | not recorded |
| `omp--v18-4-switch-overcontext.txt` | `gpt-4` typed: the pointer on `openai/gpt-4 ⦸ context>8.2k`, chips row `⦸ context 11k exceeds 8.2k limit · compacts with current model, then switches`. Over-context rows are not offered; no card row carries `❯` | not recorded |
| `omp--v18-4-switch-overcontext-moved.txt` | One `Down`: the pointer on `openai/gpt-4.1`; over-context rows further down are counted and left out | not recorded |
| `omp--v18-4-switch-roles-chips.txt` | With roles set in the sandbox config: the pointer on `claude-fable-5-1`, chips row `● slow ◒ · ○ advisor ◒` | not recorded |
| `omp--v18-4-switch-narrow.txt` | 107 columns, roles set: the speed column still shows, chips row `● current · ● default ◒` | not recorded |
| `omp--v18-4-switch-narrow-moved.txt` | Three `Down`: the pointer on `claude-sonnet-5-5` | not recorded |
| `omp--v18-4-switch-truncated.txt` | 103 columns, 157k context, `nemotron` typed: two rows shortened with `…` (`…-49b-v1.5 ⦸ contex…`, `…-70b-instruct ⦸ context>…`), the pointer on an over-context row, 15 rows and no scrollbar. Shortened rows are not offered | not recorded |
| `omp--v18-4-switch-truncated-pointed.txt` | The pointer on a shortened row | not recorded |
| `omp--v18-4-switch-short-pane.txt` | 103 by 30: a window of five, the rule its last row | not recorded |
| `omp--v18-4-switch-short-pane-scrolled.txt` | `Down` past the rule: the window scrolled, the pointer at its bottom edge | not recorded |
| `omp--v18-4-switch-nomatch.txt` | `zzqqxx` typed: `No matching models`, no detail rows. Declines; gets the card | not recorded |
| `omp--v18-4-switch-quick-roles.txt` | `@` typed: `Quick role switch — applies its model and thinking for this session`, `@smol`, `❯ @default ●`, `@slow`, footer `↑/↓ roles · ⏎ apply role model · type to search · ⎋ close`. Declines; gets the card | not recorded |
| `omp--v18-4-switch-task.txt` | Alt+P: `╭─ Switch Task Model ─╮`, footer `… · ⎋ close · Alt+P session model`. Declines; gets the card | not recorded |
| `omp--v18-4-switch-nerd.txt` | 103 columns, `symbolPreset: nerd` set in the sandbox config: private-use glyphs for the pointer, marks, search icon and two keycaps. Lifts since 2026-11-06 (omp/switch.ts, the `nerd` preset) | not recorded |
| `omp--v18-4-switch-clipped.txt` | 74 columns: the footer clipped to `… @ quick roles …`, so no way out is on screen. Declines, and no card, like `/tree` | not recorded |

**Five more, 2026-10-03, for the walk pairs** ([ADR 0080](../../../../.adr/0080-a-pointed-list-is-walked-verified-then-confirmed.md)
point 5). One picker in one sandbox pane (omp 18.4.10, `HOME` `/tmp/omp-s3/home`, working directory
`/tmp/omp-s3/cwd`, the same sandbox as the twenty-three above), 138 columns, 45 rows,
with four models in its window. Four captures of the SAME list with only the pointer moved, and one
with `son` typed. They exist because a live walked tap found a defect no synthetic
test had: omp rewrites the two detail rows under the list (the pointed model's facts row and its
chips row) every time the pointer moves, so a `coreSignature` that kept them made every walked tap
answer `changed`. Nothing else differs between the four pointer captures, the scrollbar thumb
included, which the test in `omp/switch.test.ts` checks row by row. **No sanitization pass was
needed**, and the same scan as above was run on the five (user and host names, `collie-workspace`,
`/home/`, `/Users/`, `/var/home`, a UUID, an email, a key-shaped string, a long hex or base64 token,
an OSC escape): no match. Above the box is the sandbox session's splash and its `omp-s3/cwd`
powerline. All are CRLF with no trailing newline; `wc -l` is 45.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-4-switch-ptr-opus-current.txt` | The pointer on the current model, `anthropic/claude-opus-5-5 ●`, the first row of the list. That row is hidden from the card, so no card row has the plan `Enter`. Facts row `Claude Opus 5.5 · …`, chips row `● current · ● default ◒` | not recorded |
| `omp--v18-4-switch-ptr-haiku.txt` | The pointer on `anthropic/claude-haiku-4-5`. Facts row `Claude Haiku 4.5 · …`, chips row `● smol · ○ tiny · ○ memory` | not recorded |
| `omp--v18-4-switch-ptr-fable.txt` | The pointer on `anthropic/claude-fable-5-1`. Facts row `Claude Fable 5.1 · …`, chips row `● slow ◒ · ○ advisor ◒` | not recorded |
| `omp--v18-4-switch-ptr-sonnet.txt` | The pointer on `anthropic/claude-sonnet-5-5`. Facts row `Claude Sonnet 5.5 · …`, chips row blank | not recorded |
| `omp--v18-4-switch-search-son.txt` | `son` typed: the pointer on the first result, `anthropic/claude-sonnet-5-5`, a rule row between the first and second result, chips row blank. Another picker, not the same identity as the four above | not recorded |

## OMP `ask` answer editor (captured 2026-10-01, oh-my-pi `omp` v18.4.4, herdr 0.9.3, throwaway Herdr pane)

Seven byte-faithful `pane.read format:ansi` captures, read through the local bridge from one throwaway
Herdr workspace in `/tmp/ompask`. The prompt asked omp to call its `ask` tool with one question and
three options, and the dialog was then driven with `Up`/`Down`, `Enter`, `n` and typed text.

They exist for one screen: the free-text box the `ask` tool opens for `Other (type your own)` and
for `n note`. omp's prompt-style `HookEditorComponent` (pi-tui `overlays/hook-editor.ts`) REPLACES the
composer while it is open (`extension-ui-controller.ts` clears the editor container and mounts only
this), so before `omp/answer-editor.ts` the reply pre-flight saw no composer and refused every reply
typed into it.

The box is titled `Custom answer: <question>` or `Note for <option>: <question>`, the first answer row
carries the editor's `> ` gutter, continuation rows are indented by the gutter's width, and the hint
row reads `<enter> or <ctrl+q> submit  <esc> cancel  <ctrl+g> external editor`. The hint is the one row
that tells the two editor modes apart: hook-style joins its submit keys with `/` and inserts a newline
on plain Enter.

Keys live-probed on the real editor, not inferred. Plain `Enter` submits. **A raw newline submits
too**: `pane.send_text` of `line one\nline two` answered the question with `line one` and typed
`line two` into the composer behind it (HERDR_API.md: `send_text` writes raw bytes). `Escape` returns
to the Ask dialog with nothing recorded.

CRLF throughout with no trailing newline; `wc -l` is 38 for `empty`, `typed` and `note`, 39 for
`wrapped`, 61 for `long`, and 43 for both dialog captures. **No sanitization pass was needed**, and that is verified rather
than assumed: no username, hostname, home or `/tmp` path, email, session id or UUID appears, and the
box covers the statusline. Every row above the box is the sandbox session's own transcript and omp's
`Update Available` notice.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--select-menu-other.txt` | omp 18's single-choice Ask dialog with the pointer on `Other (type your own)`; footer `<enter> select · n note · ↑/↓ move · <esc> cancel`, in the Nerd Font preset (U+F0311, U+F12B7; pointer U+F054, radio U+F10C). A modal: `composerReady` false. Lifted since ADR 0077, the Nerd Font preset read from this capture | `working` |
| `omp--select-menu-noted.txt` | Back on the Ask dialog after a note was submitted with `Enter`: `Blue  ✎ note`. A modal: `composerReady` false. Lifted since ADR 0077, `✎ note` becoming Blue's description | `working` |
| `omp--answer-editor-empty.txt` | `Enter` on `Other`: `╭─ Custom answer: Pick a colour ─╮`, an empty `│ > ` row, the prompt-style hint | `working` |
| `omp--answer-editor-typed.txt` | The same editor holding `a deep teal, like the sea at dusk` | `working` |
| `omp--answer-editor-wrapped.txt` | A longer answer soft-wrapped onto a second row | `working` |
| `omp--answer-editor-long.txt` | A 700-word answer: the box grows with it, to 37 answer rows | `working` |
| `omp--answer-editor-note.txt` | `n` on `Blue`: the same editor titled `Note for Blue: Pick a colour`, holding `only if it is a warm blue` | `working` |

The answers were typed with `herdr pane send-text` into the sandbox session only, and the workspace was
closed afterwards.

### The same editor on omp 18.16.0 over herdr-core (captured 2026-11-05, issue 704)

Four captures of the same box on omp 18.16.0, read off a lab herdr-core with `hc read` through the
bridge's adapter, so they are plain text (no SGR). Each is cut to the tail from the Ask echo block
down, 200 columns wide, LF line ends. No path, user, host or key appears in them. Since #704 the omp
profile reads this box through a layout of its own (`answers`, `submit`, `newlineSubmits`,
`trailer.hint`), so the Send Protocol types a reply from the phone into it and submits it with
`Ctrl+Q`; `fold.answer-box.test.ts` reads each one as captured and unstyled.

| Fixture | State / what's in it | Label |
|---|---|---|
| `omp--v18-16-0-custom-answer-empty--w200.txt` | `Enter` on `Other (type your own)`: `╭─ Custom answer: …─╮`, an empty `│ > ` row, the hint `⏎ or Ctrl+Q submit  ⎋ cancel  …` | `idle` |
| `omp--v18-16-0-custom-answer-typed--w200.txt` | The same box holding `a ripe mango` | `draft` |
| `omp--v18-16-0-custom-answer-wrapped--w200.txt` | A long answer soft-wrapped onto continuation rows indented by the gutter's width | `draft` |
| `omp--v18-16-0-note-editor-empty--w200.txt` | `n` on an option: the box titled `Note for apple: …`, empty | `idle` |

## OMP 18.8 pi composer slash palette (captured 2026-10-07, oh-my-pi `omp` v18.8.0, scratch panes)

Two captures of one screen: the pi-shaped composer with a slash command typed into it, which is when
omp paints its command palette. They exist for one report — a phone send of `/resume` typed the
command into the pane and it then sat on the filter row unsubmitted, because the palette REPLACES the
status row on this shape (`pi-shape.ts`), so every verification read found no composer at the tail and
the submit key was never sent.

The palette draws its own chrome: a full-width rule, the filter row (` /resume` — one space in, the
draft itself), a second rule of the same colour, then the entries, the `❯ `-marked selection row
first and two-space-indented rows after it, with a wrapped entry's continuation indented to the
description column and a `█`/`│` scrollbar column at the right edge. `w48` is the wrapped, clipped
form; the wide capture is the unclipped one. `Enter` on this screen accepts the highlighted entry —
verified live, where `/resume` + `Enter` opened the Resume Session picker (`omp--menu-resume.txt`).

Not `scripts/capture-fixture.sh`: the panes were scratch tmux sessions, which no Collie bridge sees,
read with `tmux capture-pane -p -e -S -60`. The same screen was then read from a live Herdr pane
running the same version through `herdr pane read --format ansi` — identical rows, same markers — so
the shape these grammars match is the shape the bridge really serves. LF throughout, no `\r`, and the
trailing blank padding a top-anchored pane leaves below the palette is trimmed, so each buffer ends
on its last palette row the way a filled pane's read does. **No sanitization was needed**: these panes
carry only omp's welcome panel, its `Update Available` notice and the palette.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-8-slash-palette.txt` | `/resume` typed on a 168-column pi-shaped composer: eight palette entries and no scrollbar. `composerReady` true, `extractInputDraft` reads `/resume` off the filter row, and there is no statusline to lift | `idle` |
| `omp--v18-8-slash-palette-w48.txt` | The same screen on a 48-column pane: every entry wraps, continuations land on the description column, and the scrollbar column is on screen | `idle` |

## OMP 18.8 `ask` with option descriptions (captured 2026-10-07 and 2026-10-10, oh-my-pi `omp` v18.8.0 and v18.8.7, herdr 0.9.3, throwaway Herdr panes, #372)

Two captures of one `ask` call: a single-select question whose three options each carry a
`description`, Staging marked recommended. They exist for
[issue #372](https://github.com/AltanS/collie/issues/372): the grammar declined every description row,
so the phone showed the unread-dialog card, with only Esc, over a plain single-select. omp prints a
description on rows of its own under its option, six columns in, and wraps a long one at that indent
(the 18.4.10 source already did; these are the first captures). omp draws every option's
description wherever the pointer is, so the second capture's dialog matches the first byte for byte,
styles included, except the two rows the pointer left and reached; the stats and working rows above
it are each session's own.

The first is the capture attached to the issue: `herdr pane read <pane-id> --source recent --lines 200
--format ansi` while the phone showed the card, trimmed to the last turn (the rows above it were
unrelated test chatter). For the second, the same prompt went verbatim to omp 18.8.7 in a fresh
throwaway workspace, the same dialog came up, one `Down` moved the pointer, and
`scripts/capture-fixture.sh <pane> omp--v18-8-ask-single-described-moved 37` read it. Each buffer
holds that last turn at 217 columns: the prompt, omp's render of the tool call, the turn's stats row,
the working row with the session title, then the dialog at the tail. CRLF throughout, as the bridge
serves it. **No sanitization was needed**: neither capture carries a username, hostname or path. The
first one's session title is in Russian, left from an earlier test of that session.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-8-ask-single-described.txt` | `Which deploy target should the release use?`: `❯ ○ Staging (Recommended)` with a two-row description, `○ Production` and `○ Skip` with one row each, `○ Other (type your own)`, no padding rows, footer `⏎ select · n note · ↑/↓ move · ⎋ cancel`. Lifts as a `prompt-select` (`omp/ask.ts`), each description on its option | not recorded |
| `omp--v18-8-ask-single-described-moved.txt` | The same dialog after one `Down`: the pointer on Production. Staging walks `Up` | not recorded |

## OMP 18.10 draft lines under the open prompt (captured 2026-10-12, oh-my-pi `omp` v18.10.1, herdr 0.9.0, harness canary)

Three `format:ansi` captures from the harness canary's own Herdr session, each the whole screen the
canary saved: omp's welcome panel, the powerline, and the open-ended `╰─` prompt with a draft typed
into it. OMP 18.10 keeps a draft's first line on the prompt row and paints every later line BELOW
it, under a three-space gutter; a blank line of the draft is a blank row there. Before the reader
took those rows as the draft (`openDraftEnd`, `openDraftRowText` in `lib/harness/omp/`), they read
as autocomplete, so only the first line read back and every multi-line send stalled, and a blank
line refused the composer. CRLF line ends as read. The project folder is
`/tmp/collie-canary-project`; the model name on the powerline is set to `GPT-6-Sol`, the same width
as the one the canary ran. No username, hostname or session id is in any file.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `omp--v18-10-draft-two-lines.txt` | The draft `Reply with only OK.` / `Second line of the message.`: one row under the prompt. The whole draft reads back and `composerPrompt` binds the prompt row | `idle` |
| `omp--v18-10-draft-blank-line.txt` | `Reply with only OK.`, a blank line, then `A paragraph after a blank line.`: a blank row, then a gutter row | `idle` |
| `omp--v18-10-draft-indented.txt` | `Reply with only OK.` and two lines indented four more spaces past the gutter | `idle` |

## OMP 18.10 Ask controls (captured 2026-10-13, oh-my-pi `omp` v18.10.3, throwaway Herdr pane)

Real ANSI captures from neutral synthetic Ask calls, read with `herdr pane read <pane> --source
recent --format ansi --raw`. Only the dialog from `╭─ Ask` through its bottom border is retained;
the surrounding transcript and host/session metadata were removed. CRLF was normalised to LF,
with a final newline; SGR runs and row padding are retained. No work conversation is included.
The active batch tab is distinguished by its background/bold styling, not its text.

| Fixture | Captured state | Columns |
|---|---|---|
| `omp--v18-10-ask-single.txt` | Pick a colour; Red/Blue/Other; new `Alt+H hide` footer | 119 |
| `omp--v18-10-ask-batch.txt` | Location/Alternative/Confirm/Submit tabs; first question, Above pointed | 119 |
| `omp--v18-10-ask-batch-moved.txt` | Same first question after Down, Below pointed | 119 |
| `omp--v18-10-ask-batch-second.txt` | Enter saved Below and advanced to Alternative | 119 |
| `omp--v18-10-ask-batch-third.txt` | Enter saved Above and advanced to Confirm | 217 |
| `omp--v18-10-ask-batch-review.txt` | Below/Above/Separate recorded; Submit active; arrows scroll | 217 |
| `omp--v18-10-ask-long.txt` | Question truncated at four rows, description at two; `Ctrl+O expand` | 217 |
| `omp--v18-10-ask-long-expanded.txt` | After Ctrl+O, full question and description; `Ctrl+O collapse` | 217 |
| `omp--v18-10-ask-revisited.txt` | Answered Above then navigated back; saved `◉` and live pointer | 217 |

The desktop resized between the second and third batch steps; each capture keeps its actual width.
Choreography, live browser evidence and unsupported shapes: `lib/harness/omp/ASK_NOTES.md`.

## Lessons already encoded here (don't re-learn them)

- **Match on parsed text, not raw bytes**: SGR codes sit *between* glyphs (`❯` and `1.` are in
  different styled segments), so regexes over the raw buffer miss. Matchers run on
  `StyledLine`/segment text after `parseAnsi` (see `web/src/lib/blocks.ts`).
- **Chrome varies per install**: statusline is user-configured (this one shows
  `[Model] ctx:N% cwd … tokens`), hint footers differ per dialog kind, and a usage banner can sit
  above the input box. Don't anchor chrome detection to one exact string.
- **Menus are heterogeneous**: pointer rows (`❯ N.`), plain numbered rows, description sub-lines,
  and free-text escape rows ("Type something.", "Tell Claude what to change") all occur; footers
  are the most stable discriminator ("Enter to select/confirm", "Esc to cancel").


## agy corpus (captured 2026-08-26, Antigravity CLI 1.1.17, sandbox panes)

Byte-faithful `format:ansi` captures from running sandbox `agy` panes via `scripts/capture-fixture.sh <paneId> <name> 300`. Fastfetch system scrollback was trimmed, and all session identities were sanitized with length-preserving substitutions so row padding and column alignments stay byte-identical: account email (`developer.user@corp.test`) and session plan brain UUIDs (`00000000-0000-7000-8000-000000000000`).

AGY renders a framed input box bounded by horizontal rules (`─`), with status / hint lines below the bottom border (`? for shortcuts`, `esc to cancel`, model/effort metadata). Its dialogs use standard footers (`Enter to select · ↑/↓ to navigate`, `Tab to amend · Esc to cancel`, `Enter to confirm · Esc to cancel`, `ctrl+g to edit`).

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `agy--fresh-idle.txt` | Fresh session: Antigravity header logo and session info, idle input box between horizontal rules, statusline below (`? for shortcuts`) | `idle` |
| `agy--working.txt` | Mid-turn (the capture of 2026-08-20, restored 2026-10-16): tool calls, a `⣟  Generating...` spinner row with a tip line, the box, and `esc to cancel` under it | `working` |
| `agy--after-plan-idle.txt` | The 60-row capture of 2026-08-26 that stood as `agy--working.txt`: a `/plan` turn is over and the box is free, with `? for shortcuts` under it. Relabelled idle on 2026-10-16 (M56 spec 14), when the mid-turn capture below came back | `idle` |
| `agy--done.txt` | Completed turn: tool output, assistant summary, idle input box | `idle` |
| `agy--select-menu.txt` | AskUserQuestion single-select dialog: question, numbered options 1..3 with description sub-lines, free-text row "4. Write-in...", "↑/↓ Navigate · enter Select · esc Skip" footer | `blocked` |
| `agy--permission-bash.txt` | Bash execution permission dialog: command, "Requesting permission for: ls -la /tmp", options 1..4 (Yes / allow in conversation / persist / No), "↑/↓ Navigate · tab Amend · ctrl+g edit/expand command" footer | `blocked` |
| `agy--permission-edit.txt` | File edit / multi-line write permission dialog: multi-line heredoc preview, options 1..4, "↑/↓ Navigate · tab Amend · ctrl+g edit/expand command · ctrl+r Review" footer | `blocked` |
| `agy--trust-prompt.txt` | Workspace folder trust prompt: "Do you trust the contents of this project?", options "Yes, I trust this folder" / "No, exit", "↑/↓ Navigate · enter Confirm" footer | `blocked` |
| `agy--plan-approval.txt` | Plan approval dialog: plan question, options 1..3 (Execute plan / Request changes / Cancel) + "4. Write-in...", "↑/↓ Navigate · enter Select · esc Skip · ctrl+r Review" footer | `blocked` |
| `agy--slash-exact.txt` | agy 1.3.5, `/model` typed: the slash-command completion popup under the box's bottom rule, `> /model` highlighted, footer "↑/↓ Navigate · enter Select · tab Complete". Not a dialog; the draft reads `/model` | `done` |
| `agy--slash-partial.txt` | `/mo` typed: five suggestions with `> /model` highlighted and `↓ 1 more`. Enter would run `/model`, so the draft must not read `/mo` | `done` |
| `agy--slash-typed-arg.txt` | `/model x` typed: the popup says `No matches`; the draft reads `/model x` | `done` |
| `agy--resume-picker.txt` | agy 1.3.5 `/resume`: the `CLI  Other` tab row, the `Conversations` title, `Type to search conversations...`, ten conversations with `> ` at column 0 on the first, the `[1-10 of 305 items]` pager and the two-row `Keyboard: ↑/↓ Navigate … enter Select … f4 Delete …` / `esc Go back / Clear search` footer. Lifts as a menu: Up/Down, Select (Enter), Go back (Escape) | `blocked` |
| `agy--resume-picker-search.txt` | Same picker with `Reply with` typed: `Search: Reply with` and five matches, the first highlighted | `blocked` |
| `agy--resume-picker-search-moved.txt` | Same search after Down: the highlight on the second match, so the menu signature differs | `blocked` |
| `agy--resume-picker-nomatch.txt` | Same picker with `/resume` typed into its search: `No matching conversations.` and no highlighted row. Stays raw; the unread-dialog card offers Escape | `blocked` |
| `agy--ask-two-q1.txt` | agy 1.3.5, a two-question call: `Question 1/2: Which animal do you like?`, numbered options, `4. Write-in...`, footer `↑/↓ Navigate · → Next · enter Select · esc Skip`. Lifts with each option as its digit ALONE | `blocked` |
| `agy--ask-two-q2.txt` | The same call after `2`: `Question 2/2: Which drink do you want?`, footer `↑/↓ Navigate · ← Back · enter Submit All · esc Skip`. Lifts the same way | `blocked` |
| `agy--ask-multi.txt` | A checkbox question: `Question 1/1`, rows `1. [ ] apple` …, footer `↑/↓ Navigate · space Toggle · enter Submit · esc Skip`. Stays raw (no recipe here ticks with Space); the unread-dialog card offers Escape | `blocked` |
| `agy--plan-approval-135.txt` | agy 1.3.5, plan approval (`Question 1/1: Approve plan execution?`) with `1 artifact · /artifact to review` above the question, options 1..3 (`Execute plan` / `Request changes` / `Cancel`) + `4. Write-in...`, footer `↑/↓ Navigate · enter Select · esc Skip · ctrl+r Review`. Lifts with each option as its digit ALONE | `blocked` |

The three `agy--slash-*` captures of 2026-10-15 are visible-screen reads of agy 1.3.5 in a throwaway
Herdr session (`herdr pane read --source visible --format ansi`). The account email became
`developer.user@corp.test` and the temporary project path `/tmp/collie-agy-sandbox`, as in the
captures above; the popup lists agy's own commands only. Nothing was submitted while capturing.

The four `agy--resume-picker*` captures of 2026-10-15 are reads of agy 1.3.5 in a throwaway Herdr session
(`herdr pane read --source recent --format ansi`), with the same email and path swaps. In
`agy--resume-picker.txt` the conversations below the three canary ones, and in the two search captures
the two September rows below them, came from other local work:
each title and folder name was replaced by an invented string of the same width, so every column
keeps its place. In `agy--resume-picker-nomatch.txt` one sentence of the resumed canary turn's
thought, which quoted a local instruction file, was deleted. Measured at the time: Down moved the highlight,
a first Escape cleared a typed search and a second closed the picker, and Enter resumed the
highlighted conversation (a canary run).

The three `agy--ask-*` captures and `agy--plan-approval-135.txt` of 2026-10-15 are reads of agy 1.3.5 in a
throwaway Herdr session, with the same email and path swaps; in the `agy--ask-*` files the earlier canary
turns above the last question were cut, so each keeps the header and its own turn (`agy--plan-approval-135.txt`
was the session's first turn, so only the shell launch line above the header was cut). Measured at the time:
a digit alone answers. On a one-question call it submitted; on `1/2` it answered and moved to `2/2`; on `2/2`
it submitted the set; and on `agy--plan-approval-135.txt` pressing `3` alone submitted `Cancel`. The
digit-then-Enter recipe the reader used before answered `2/2` with its highlighted row, including when a
two-question call carried the plan's `ctrl+r Review` footer, so every family lifts with the digit alone now.


- **A free-text row's LABEL is not a stable marker**: it is the placeholder only while the box is
  empty. Type into the plan dialog's row 4 and the label becomes the user's own sentence. Its
  static `shift+tab to approve with this feedback` description is what identifies it in both
  states — and `❯` sitting on it means the field has focus, where every digit is swallowed as
  text rather than answering ([`PLAN_FEEDBACK_NOTES.md`](../../lib/grammar/PLAN_FEEDBACK_NOTES.md)).
  The row's DIGIT is install-dependent too (3 or 4), so it is read off the screen, never assumed.

## Muse corpus (captured 2026-09-18, Muse Code 1.3.0, sandbox pane)

Byte-faithful `format:ansi` captures from a throwaway Herdr pane in
`/tmp/collie-muse-sandbox`, taken through the tailnet front door (the sanctioned
`scripts/capture-fixture.sh` speaks loopback, which this host's bridge 403s —
same endpoint, same `jq -j '.text'` treatment). The session ran
`muse --approval-mode untrusted --approval-judge off` so every eligible approval
stopped on screen instead of auto-resolving (the paste-token capture ran in a second scratch pane
under default approvals — composer behavior only, no tool calls). All 18 files are CRLF throughout
with no trailing newline.

**One sanitization pass, LENGTH-PRESERVING.** The shell prompt names the
operator's cloud account, so all 34 occurrences of the real 24-character address
became `operator@example.test000` (24 chars either way, SGR untouched). Nothing
else needed it: no username, hostname, home path, session id, credential-shaped
string or UUID appears, and the cwd is the generic sandbox dir. Verified with
an email/path/UUID/secret-shape sweep, which returns only the fabricated token.

**The nine files added 2026-09-23 are hand-built, not captures** (#274 to #280):
`muse--draft-blank-row`, `muse--tip-loop`, `muse--palette-exact`, `muse--palette-partial`,
`muse--draft-image-chip`, `muse--draft-quoted-path`, `muse--tip-paste`,
`muse--approval-network` and `muse--approval-network-moved`. Each starts from one of the 18
captures above and swaps the box or dialog rows for the text the contributor saw live on Muse
1.3.0 under Collie 1.12.1. The transcript, the rules and the statusline are the capture's bytes;
the swapped rows reuse the styling of the rows they replace, so their colours are not evidence.

**The headline: Muse's questions are digit-MOVES, not digit-answers, and its
checkbox/review phases need pointer choreography.** A digit jumps the `›`
pointer; `Enter` selects (single), toggles (checkbox), or submits (review).
The approval and trust prompts are the opposite — digit alone. Every recipe
below was probed live, keystroke by keystroke; the full probe log is
[`DIALOG_NOTES.md`](../../lib/harness/muse/DIALOG_NOTES.md).

Three more things the captures pin. Muse pads every PTY row to full width and
opens content rows with a 2-column grey gutter, so detectors match rstripped
text and never colour (the palette answers OSC 10/11 — light, dark and none
responders paint different SGR). The composer tail — `── Voice input … ──`
rule, `❯` row, full-width `─` rule, `muse-spark-1.3 · …` statusline — stays on
screen UNDER question dialogs (only approval replaces the box, and trust is
pre-session), so `composerReady` is "box present AND no dialog claims the
screen". And the `Request user input` header carries a live `(Ns)` timer plus
spinner frames (`◇/◆/◈`), which anchors detection but must never enter a
signature.

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `muse--trust-prompt.txt` | Pre-session workspace trust: `Do you trust this workspace?`, `> 1  Trust and continue` / `  2  Quit` (two spaces, NO period — unlike every other Muse dialog), `Use Up/Down or 1/2, then Enter. Esc quits.` footer. Digit `1` live-probed: submits immediately | `blocked` |
| `muse--fresh-idle.txt` | Post-trust idle: banner, Voice rule, bare `❯`, bottom rule, `muse-spark-1.3 · max · <cwd> · Launch overrides` statusline | `idle` |
| `muse--palette-exact.txt` | Slash palette open under an exact command: `❯ /usage` + one suggestion row naming `/usage`. The read is the command alone, so verify passes and Enter submits it (#276) | `idle` |
| `muse--palette-partial.txt` | Slash palette open under partial input: `❯ /us` + the `/usage` suggestion. The read stays polluted on purpose — Enter would accept the suggestion, so verifying the typed text would bless another command (#276) | `idle` |
| `muse--draft-single.txt` | Stranded one-line draft on the `❯` row | `idle` |
| `muse--draft-wrapped.txt` | Long draft soft-wrapped onto a 2-space-indented continuation row (breaks at the hyphen in `soft-wrap`) | `idle` |
| `muse--draft-multiline-live.txt` | Live Muse 1.4.11 capture (2026-10-21): three-line prose draft typed but not sent, prompt row plus soft-wrapped continuation rows over the bottom rule. The frame is whole (the titled top rule is in view); before #552 the down-box dialog scan read `❯` and the rows under it as a pointed list (`unreadable`, Enter withheld). Muse's layout names `frame.draftLines` (its dialogs point with `›` and `⟩`, never with `❯`), so rows under the glyph with no option row, no key hint and no named command list read as the draft's own lines: `modal: none` / `composer: draft` (#552) | `idle` |
| `muse--draft-paste-token.txt` | A 3003-char single line collapsed to `[Pasted Content 3003 chars]` — per-LINE collapse (a 3300-char burst of short lines stayed literal), N in code points, threshold in (1000, 1200] | `idle` |
| `muse--draft-blank-row.txt` | Two-paragraph draft: a blank row between the `❯` head and the continuation. The tail walk steps over it, so the prompt binds, the draft folds, and no card draws (#274) | `idle` |
| `muse--draft-image-chip.txt` | An attached image path converted in place to `[Image #1]` (N in attach order). The read stays verbatim; the attach grammar maps it back for verify (#278) | `idle` |
| `muse--draft-quoted-path.txt` | A non-image path double-quoted in place (`"/tmp/…"`). Same split: verbatim read, attach grammar verifies (#278) | `idle` |
| `muse--working.txt` | A finished turn: the transcript ends `◆ Worked for 2m 57s · 4:24 PM` and the composer is free. The name is the first capture's; relabelled idle on 2026-10-16 (M56 spec 14), since no mid-turn screen was ever captured under it | `idle` |
| `muse--turn-running.txt` | Derived 2026-10-16 from `muse--working.txt`: its last transcript row is replaced by the running row `◇ Double checking (2m 40s · esc to interrupt)`, in the form of the `Calling tools (1m 01s · esc to interrupt)` row of `muse--approval-ls-147.txt`. Not a live capture; live ones landed 2026-10-18 as `muse--running-command-1410` and `muse--running-checking-1410` (#519) | `working` |
| `muse--done.txt` | Completed turn: `◆ Ran command …`, `◆` summary, `◆ Worked for 1m 06s`, idle composer holding the `Start a message with ! to run a shell command yourself` placeholder (grey, not a draft) | `idle` |
| `muse--tip-loop.txt` | The same idle composer holding the rotated `/loop 10m <prompt> schedules a recurring prompt` placeholder tip — the tip rotates, and an unlisted one reads as a ghost draft (#274) | `idle` |
| `muse--tip-paste.txt` | The same idle composer holding the `Paste an image with Ctrl+V — file paths and URLs work too` placeholder tip — the tip rotates per context (#278) | `idle` |
| `muse--prompt-hint.txt` | Derived from `muse--tip-loop.txt`: the tip text is replaced by a model's prompt suggestion (`Run the test suite and fix any failures`), in the same placeholder colour and no other byte changed (issue 510, derived, not a capture). No text list names a suggestion, so the box reads free by its colour alone (`idle.placeholders.fg`) | `idle` |
| `muse--prompt-hint-1410.txt` | Live Muse 1.4.10 capture with `tui.prompt_hint_enabled`: the empty composer holds `Press ? on an empty composer to see keyboard shortcuts` in truecolour `175,177,179` with no faint attribute. This confirms the colour inferred for the derived capture | `idle` |
| `muse--prompt-hint-typed-1410.txt` | The same live box after typing `hel`: the hint disappears entirely and the typed run is truecolour `31,35,40`, so it reads as a draft | `idle` |
| `muse--quoted-dialogs-bare.txt` | Model-printed facsimiles (approval + single-select + review) as the last reply above a bare box — the model paraphrased the review pointer (`│`), so no detector matches; nothing lifts and the reply stays allowed (#260) | `idle` |
| `muse--approval-ls.txt` | `Would you like to run the following command?`, `$` + `Stage 1/1` + `Current argv:` subject, `› 1. Allow this stage once (y)` / `2. Always allow … (p)` / `3. Abort … (esc)`. No footer row. Digit `1` live-probed: approves alone | `blocked` |
| `muse--approval-ls-moved.txt` | Same dialog after one `Down` (`›` on option 2) | `blocked` |
| `muse--approval-network.txt` | `Would you like to allow this network access?`, `network: host:port scheme` + `full URL:` subject, four options with `(y)`/`(p)`/`(esc)` hints and a `host:port (scheme)` scope on 2–3. Digit `1` live-probed: approves once, fetch runs (#280) | `blocked` |
| `muse--approval-network-moved.txt` | Same dialog with `›` on option 2, as seen live | `blocked` |
| `muse--ask-color.txt` | Single-select: `Request user input` header, question, `› 1. Red (Recommended)` / `2.` / `3.` / auto-added `4. None of the above`, `Enter to select · ↑/↓ to move · Tab for an optional note · Esc to interrupt` footer | `blocked` |
| `muse--ask-color-moved.txt` | Same dialog after one `Down` (`›` on option 2) | `blocked` |
| `muse--ask-color-notes-open.txt` | After `Tab`: inline `Note (optional): ▌` row under the pointed option, footer unchanged. The lift must decline: the note owns the keyboard | `blocked` |
| `muse--ask-color-notes-typed.txt` | After typing `x` into it (`Note (optional): x▌`) — the proof a digit would land there too | `blocked` |
| `muse--ask-toppings.txt` | Multi-select: `› 1. [ ] Cheese (Recommended)` … `4. [ ] None of the above` … `5. Submit answer (0 checked)`, footer wrapping mid-phrase (`Esc to` / `interrupt`) | `blocked` |
| `muse--ask-toppings-checked.txt` | After `Enter` on row 2: `[x] Pepperoni`, `Submit answer (1 checked)` | `blocked` |
| `muse--ask-toppings-notes-open.txt` | The same `Note (optional)` row on a checkbox dialog — declines the lift the same way | `blocked` |
| `muse--ask-toppings-review.txt` | Review phase: `Review answers before submit · Enter to edit or submit · …` lead, `Toppings: Pepperoni` summary, unnumbered `> Submit answers` / `Interrupt turn` rows. Digit `1` live-probed: swallowed; `Enter` on Submit submits | `blocked` |
| `muse--ask-drinks.txt` | The 2-option geometry (options + None + Submit are rows 1–4): nothing may key on a fixed option count or Submit digit. `None of the above` live-probed as a plain checkbox (`[x]`, counted) | `blocked` |
| `muse--tasks-popup.txt` | Background-tasks popup between the bottom rule and the statusline: `main · ↓ to select` header + one `└ ◆ … running … 24s` task row, bare `❯` above. The box stays live under it (probed: typing lands in the box), so the tail walk steps over the popup and no card draws. Captured 2026-09-26 on Muse Code 1.4.0; the same shape confirmed on 1.3.0-R3401.1 | `idle` |
| `muse--tasks-popup-draft.txt` | Same popup with `qq` in the box: the header drops its hint (bare `main`). The draft reads verbatim above the popup | `idle` |
| `muse--tasks-popup-approval.txt` | An `ls -la /tmp` approval with the popup under it: the approval still lifts (digit-alone keys), and the ticking elapsed stays out of the signature | `blocked` |
| `muse--ask-season.txt` | Muse Code 1.4.7, single question. The pointer is `⟩` (U+27E9) where 1.3.0 drew `›` (#424) | `blocked` |
| `muse--ask-toppings-147.txt` | Muse Code 1.4.7, multi-select with the `⟩` pointer (#424) | `blocked` |
| `muse--ask-toppings-147-moved.txt` | Same 1.4.7 multi-select with `⟩` on option 2 (#424) | `blocked` |
| `muse--ask-multi-q1.txt` | Muse Code 1.4.7, page 1 of a two-question dialog, with the new progress row (#424) | `blocked` |
| `muse--ask-multi-q2.txt` | Page 2 of the same dialog, `⟩` on option 1 (#424) | `blocked` |
| `muse--ask-multi-review.txt` | The review screen that closes the dialog, `⟩ Submit answers` (#424) | `blocked` |
| `muse--approval-ls-147.txt` | Muse Code 1.4.7 `ls` approval, `⟩` on option 1 (#424) | `blocked` |
| `muse--approval-date-147.txt` | Muse Code 1.4.7 `date` approval, `⟩` on option 2 (#424) | `blocked` |
| `muse--trust-prompt-147.txt` | Muse Code 1.4.7 workspace trust prompt (#424) | `blocked` |
| `muse--resume-picker.txt` | Muse Code 1.4.8 `/resume`: the same picker as Codex's, the highlighted session led by `⟩` at column 0 (the search field's `  ⟩ Search` is indented), footer ending `↑/↓ browse  pgup/pgdn page`. Lifts as a menu: Up/Down, Resume, Exit. Visible-screen read 2026-10-15; the sessions are earlier canary runs | `blocked` |
| `muse--resume-picker-moved.txt` | Same picker after Down: the highlight on the second session | `blocked` |
| `muse--palette-hint.txt` | Muse Code 1.4.8, `/model` typed: the box reads `❯ /model [<model-id>]`, the hint in the bottom rule's colour, over one `/model` suggestion. The read is `/model` | `idle` |
| `muse--palette-hint-skills.txt` | `/resume` typed: its hint, and three suggestions, the bold `/resume` first and two built-in `resume-*` skills under it. The read is `/resume`, since Enter runs the bold row | `idle` |
| `muse--palette-hint-moved.txt` | Same, after Down: the bold has moved to `/resume-claude`, so the read must not verify `/resume` | `idle` |
| `muse--palette-typed-arg.txt` | `/model x` typed: the hint is gone and `x` wears the typed-text colour. The read is `/model x` | `idle` |
| `muse--palette-skill.txt` | `/plan` typed: its one suggestion is a built-in skill row, `  /plan · built-in · default skill  On an explicit…`, tags between the command and the gap. The read is `/plan`. Visible-screen read 2026-10-15, cwd swapped for the sandbox path and model label renamed `mini` | `idle` |
| `muse--idle-1410.txt` | Muse Code 1.4.10 idle after finished turns: `── Voice input (⌥ + v to start) ──` top rule, bare `❯` (no hole hint showed), `muse-wonder-full-1.0 · xhigh · /private/tmp/collie-audit/work · YOLO` statusline. Reads free (#519) | `idle` |
| `muse--done-1410.txt` | Same session just after the `sleep 20` turn: `◆ Ran command · Run sleep 20 · ✓ · 20s · ctrl+o`, `◆ DONE-1410`, empty box. Reads free (#519) | `idle` |
| `muse--draft-1410.txt` | `❯ VERIFY-DRAFT-1410` typed and not sent, cleared with Ctrl+U after the read. Reads as a draft (#519) | `idle` |
| `muse--probe-draft-1410.txt` | The profile probe char `⌁` (U+2301) alone in the 1.4.10 box: it renders as draft text and one Backspace removed it (probed live, then cleared). A fixture, not a probed send: `probe.status` stays provisional until a live `SendProtocol` send passes (#519) | `idle` |
| `muse--slash-palette-1410.txt` | Bare `/` on Muse Code 1.4.10 (byte-faithful live capture, 2026-10-18, #519): seven command rows (`/bug` pointed, bold) and `↓ 72 more` painted inside the box between the prompt row and the bottom rule. The profile's inside `commandList` reads the palette pointing at `/bug`, so a bare `/` is no own list and the screen stays not-free; with the pointed command typed in full it reads as the typed command's own list (MUSE-03) | `idle` |
| `muse--running-command-1410.txt` | Live mid-turn 1.4.10: `◇ Running command · Run sleep 20 — running (10s · esc to interrupt)` + `└ (ctrl+b to send to background)`, framed empty box below. Reads running — the first live Muse running capture; `muse--turn-running.txt` above is derived (#519) | `working` |
| `muse--running-checking-1410.txt` | Same turn after the reply row printed: `◆ DONE-1410` and still `◇ Double checking (32s · esc to interrupt)` above the box. Reads running (#519) | `working` |
| `muse--filter-effort.txt` | `/effort` open: bare `❯`, bottom rule, `Effort  |  Select Meta reasoning effort`, `filter`, five rows with `⟩ xhigh … current`, footer `↑↓ move · type to filter · enter confirm · esc go back`; the statusline is gone (the picker holds its slot). Not lifted: the composer refuses and the unread-dialog card offers Escape (MUSE-16) | `blocked` |
| `muse--filter-effort-typed.txt` | Same picker after typing `xh`: `filter: xh`, one matching row left, the `❯` above still bare — typed text lands in the filter, never the box | `blocked` |
| `muse--filter-effort-nomatch.txt` | After typing `1` next: `filter: xh1`, `no matches for "xh1" — Backspace to clear`, no pointed row — the digit-is-filter-text proof | `blocked` |
| `muse--filter-hud.txt` | `/hud` open: `filter` under the rule, toggle rows, footer `↑↓ move · enter/space toggle · type to filter · esc close`, and the statusline still painted below the picker. (Its typed twin is not a fixture — see the provenance note below; the adapter test rebuilds it from these rows) | `blocked` |

**Nothing was approved blindly.** The one approved command was `ls -la` on the
empty sandbox (output verified); the trust prompt covered a throwaway `/tmp`
dir; every question was answered with the sandbox's own test data. The dialogs
left open at the end were dismissed with `Escape`. A second session
(2026-09-26, tasks popup, same throwaway sandbox) approved `sleep 120/100/110/150`
(backgrounded, no output) and `ls -la /tmp` (listing verified).

The four `muse--palette-*` rows of 2026-10-15 are visible-screen captures of Muse Code 1.4.8 in a
throwaway Herdr session (`herdr pane read --source visible --format ansi`). The statusline's
shortened cwd was swapped for `/private/tmp/collie-muse-sandbox`, the same 32 characters, and its
model label renamed `mini`. Nothing was submitted while capturing.

The six `muse--*-1410` rows PR 520 added on 2026-10-18 (idle, done, draft, probe draft and the two
running turns) are visible-screen captures of Muse Code 1.4.10
(`muse --version`: `Muse Code 1.4.10 (1.4.10-R6427.1)`) in a throwaway Herdr scratch pane in
`/private/tmp/collie-audit/work`, taken with `herdr pane read --format ansi --source visible` (#519).
CRLF throughout, no trailing newline, as the reader returned them. **One sanitization pass,
length-preserving:** the shell prompt above the banner named two of the operator's own folders, and
each became a placeholder of the same character count (`example-project-0000000` and
`example-projects0`, SGR untouched); an email/home-path/UUID/secret-shape sweep of the six files
returns nothing else. What was spent: one real turn (`sleep 20`, then the `DONE-1410` reply) for the
two running captures and `muse--done-1410`; the draft and probe reads submitted nothing and were
cleared with Ctrl+U and Backspace. `muse--slash-palette-1410` was on main before PR 520 and has its
own row above. These captures are
capture-grade evidence only: Muse has no harness-lab entry (see the lab README), so neither the
profile range nor `probe.status` moved with them.

The four `muse--filter-*` files of 2026-10-18 (MUSE-16, issue 519) are visible-screen reads
(`herdr pane read --source visible`, plain text — no SGR, and the adapter matches shape, never
colour) of a scratch Muse pane in `/private/tmp/collie-audit/work`, cut at the Voice rule: the
transcript above it held account/billing panes and was dropped, so each file is the probed tail
verbatim and nothing more. The probe typed only filter text and arrows inside the pickers and
left both with Escape; effort (`xhigh`) and every HUD flag were verified unchanged afterwards,
and Enter was never pressed inside a picker. The typed `/hud` screen (`filter: eff`, two rows
left) was probed but is deliberately not a fixture: under a foreign Surface profile its few
under-rule rows walk as a statusline and the generic corpus reads it free (its own profile
reads it unreadable, and the Muse adapter refuses it), so the adapter test rebuilds that
geometry from `muse--filter-hud.txt` instead. Full probe log:
[`DIALOG_NOTES.md`](../../lib/harness/muse/DIALOG_NOTES.md) §7.


## opencode corpus (captured 2026-09-26, opencode 1.18.32, herdr 0.9.0, private Herdr session)

Captures of **opencode 1.18.32** in a private Herdr session with a colour-answering client (the
canary's client, so the panes paint as a person's terminal would), read through the bridge's own
`readPane`. Scratch config only: `OPENCODE_CONFIG` pointed at a file in `/tmp` whose `permission`
block asks for `bash`, `edit` and `webfetch`, and the project was a fresh `git init` in `/tmp`. Two
widths: the Herdr pane's own 120 columns and 50 columns (`stty cols 50`, the canary's narrow
width). Byte-faithful `format:ansi`, no substitutions: every file was checked for user and host
names, home paths and keys, and holds only probe strings and `/tmp` paths. These replace the
contributor's captures of 2026-09-20, whose version string matched no opencode release.

The composer is a LEFT VERTICAL BAR run (`┃`, U+2503) with a `╹▀▀▀` rule under it and the status
rows below the rule. The transcript draws the same bar: each user message and each tool run is a
`┃` block of its own above the composer. Permission dialogs paint inside the composer's run. See
`web/src/lib/harness/opencode/PERMISSION_NOTES.md` for the probed recipe (Right and Left move and
wrap, Tab does nothing, Enter confirms, Escape declines, no digit).

| Fixture | State / what's in it | Herdr status |
| --- | --- | --- |
| `oc--fresh-idle.txt` | Splash logo, empty composer with an `Ask anything… "…"` placeholder, model row, rule, `tab agents  ctrl+p commands`, the cwd/version row at the foot | `idle` |
| `oc--draft-single.txt` | One draft row on a two-space-gutter interior row | `idle` |
| `oc--draft-wrapped.txt` | A long draft word-wrapped onto three interior rows | `idle` |
| `oc--draft-tree-glyphs.txt` | A four-line draft holding a pasted `tree`: a line, `├── src`, `└── web`, a last line. Captured at 226 columns on opencode 1.18.32, 2026-09-30, for the panel-border rule: a junction alone must not end the draft run, or three of these four lines are lost | `done` |
| `oc--draft-sidebar-overlay.txt` | The #337 reporter's capture, opencode 1.18.31 with the Models sidebar open: the panel's right edge (`│ … │`) and bottom border (`└──┘`) share rows with the composer's bar run, one draft line between them. Five rows only, plain text without ESC bytes (hand-extracted from the issue, not a `format:ansi` read). Sanitized: the cwd `~/repos/omarchy` became `~/repos/sandbox`, same width | `idle` |
| `oc--draft-multiline.txt` | A six-line draft typed with hard breaks: a line, a blank line (a bare bar row inside the composer), an indented line, `❯ ls -la`, a `────` rule, a last line. The draft reads whole across the blank line | `done` |
| `oc--draft-while-working.txt` | A draft typed while `sleep 10 && echo done` ran: the running command and its spinner sit in the transcript above, the status row reads `esc interrupt` | `working` |
| `oc--working.txt` | The same run with an empty composer | `working` |
| `oc--done--tool-run.txt` | After the run finished: the command's output in the transcript, the empty composer, the cwd/tokens/cost status row | `done` |
| `oc--composer-plan.txt` | The agent switched with `tab`: the model row reads `Plan · …` | `idle` |
| `oc--slash-palette.txt` | `/` typed: the command list painted inside the box, above the input row. The composer still holds the keyboard | `idle` |
| `oc--command-palette.txt` | The ctrl+p palette, `Commands … esc` over `Search`, over the middle of the screen; on 1.18.32 it also cuts through the rule | `idle` |
| `oc--agents-picker.txt` | The `/agents` picker, `Select agent … esc` over `Search`, floating over the splash while the composer's tail stays intact underneath. The picker-shape check refuses it | `idle` |
| `oc--update-available.txt` | opencode 1.18.34 at launch with a newer release out: the `Update Available … esc` confirm dialog, two body rows, and `Skip  Confirm` with Confirm highlighted, over the splash. No `Search` row, so it is not a picker; `confirmDialogUp` refuses the composer and the card offers Escape, which dismissed it live (2026-10-15). Recent-buffer read in a throwaway Herdr session; the wrapped cwd row became `/tmp/collie-oc-sandbox:master` at the same width and its second row blank, and the model and provider labels became `mini demo host`. Enter (Confirm) was never pressed | `blocked` |
| `oc--command-palette-query.txt` | The ctrl+p palette with the filter `mod` typed, which stands where `Search` was. A known gap, pinned as `it.fails`: `composerReady` answers true here | `done` |
| `oc--permission-bash.txt` | The bash permission dialog: `△ Permission required`, the heading `# Shell command`, the command `$ echo fixture-corpus-probe`, chips `Allow once` / `Allow always` / `Reject` with the pointer on `Allow once` | `blocked` |
| `oc--permission-bash--moved.txt` | After one `Right`: pointer on `Allow always`. The body does not change | `blocked` |
| `oc--permission-bash--reject.txt` | After a second `Right`: pointer on `Reject` | `blocked` |
| `oc--permission-bash--wrap.txt` | After a third `Right`: the pointer wrapped back to `Allow once` | `blocked` |
| `oc--permission-edit.txt` | The edit permission dialog: the heading `→ Edit probe.txt`, then the diff row `1 + hello` | `blocked` |
| `oc--permission-edit--moved.txt` | The same dialog, pointer on `Allow always` | `blocked` |
| `oc--permission-webfetch.txt` | The webfetch permission dialog: the heading `% WebFetch https://example.com`, then `URL: https://example.com` | `blocked` |
| `oc--permission-always-bash.txt` | `Allow always` + Enter opened the second step, `△ Always allow`, its body naming the pattern (`- echo *`), chips `Confirm` / `Cancel`, pointer on `Confirm` | `blocked` |
| `oc--permission-always-bash--cancel.txt` | The same step after one `Right`: pointer on `Cancel`, on two chips where no plurality of backgrounds exists | `blocked` |
| `oc--permission-always-edit.txt` | The second step for an edit: `This will allow edit until OpenCode is restarted.`, no pattern list | `blocked` |
| `oc--narrow--fresh-idle.txt` | 50 columns: the placeholder wraps over two rows, the model row squeezes its dots (`Build ·GPT-6 Astra Pro OpenRouter· medium`), a bare bar row sits between it and the rule, and a tip wraps over two rows under the key hints. `composerReady` must be TRUE | `idle` |
| `oc--narrow--draft-wrapped.txt` | 50 columns: a draft wrapped over three rows, the same bare bar row under the model row | `idle` |
| `oc--narrow--done.txt` | 50 columns, after a rejected command: the cwd/tokens/cost status row folds onto two rows | `done` |
| `oc--narrow--permission-bash.txt` | 50 columns: the chips on a bar row of their own, a bare bar row, then the hints on a row of their own | `blocked` |
| `oc--narrow--permission-always-bash.txt` | 50 columns, the second step: the body wraps over two rows, chips and hints on rows of their own | `blocked` |

## opencode question corpus (captured 2026-10-01, opencode 1.18.33, herdr 0.9.3, private Herdr session)

Captures of the `question` tool's dialog on **opencode 1.18.33**, in a private Herdr session run
headless (no client attached, so the pane is Herdr's own 120 by 40), with the user's normal opencode
config and a free model. The narrow files come from the same session with a client attached through
a private tmux, sized so the pane reads 50 by 40. Read with `herdr pane read --ansi --source recent
--lines 300`, which is the call the bridge's `readPane` makes (checked byte-equal against `/api/pane`
on a live pane), because the dev bridge does not watch a private session. Byte-faithful, no
substitutions: every file was checked for user and host names, home paths and keys, and holds only
probe strings, the model name and `/tmp/oc-question-lab`. The recipe, the focus marker and the
journal shapes are in `web/src/lib/harness/opencode/QUESTION_NOTES.md`. The status column was read
with `herdr pane get` once on the single-select dialog (`blocked`) and once after `Escape` (`idle`);
the other `blocked` cells repeat that by shape and were not read one by one.

The dialog paints in its own bar run (`┃`, purple here, `157;124;216`) at the buffer's tail, in
place of the composer: no model row, no rule, no status row. The pointer is a background chip on
the option's `N. label` run, one step lighter than the dialog (`30;30;30` on `20;20;20`).

| Fixture | State / what's in it | Herdr status |
| --- | --- | --- |
| `oc--question--single.txt` | One single-select question, three options with descriptions plus `4. Type your own answer`, pointer on `1. Red`, footer `↑↓ select  enter submit  esc dismiss`. No tab bar and no header row | `blocked` |
| `oc--question--single--moved.txt` | After one `Down`: the chip is on `2. Green`, nothing else changed | `blocked` |
| `oc--question--single--narrow.txt` | 50 columns: the same dialog, the same rows and footer, only the user message above it wraps | `blocked` |
| `oc--question--single--overlay.txt` | Live capture with the Models sidebar open (1.18.31): every dialog row shares its row with sidebar chrome, truncating text mid-word, and no bare padding row exists | `blocked` |
| `oc--question--free-text.txt` | Digit `4` on the free-text row: it opened an input row under it that shows the placeholder `Type your own answer` in the description grey, one row taller | `blocked` |
| `oc--question--free-text--typed.txt` | The same input with `hello` typed: the text sits on the input row in the bright foreground | `blocked` |
| `oc--question--multi.txt` | One multi-select question, four options: a tab bar (` Colour ` chip, `Confirm`), `(select all that apply)` after the question, `[ ]` boxes, footer `⇆ tab  ↑↓ select  enter toggle  esc dismiss` | `blocked` |
| `oc--question--multi--toggled.txt` | After `Enter` on `1. [ ] Red`: the row reads `1. [✓] Red`, the pointer stays on it | `blocked` |
| `oc--question--multi--confirm.txt` | After `Tab`: the `Confirm` chip is active, the body is `Review` and `Colour: Red`, footer `⇆ tab  enter submit  esc dismiss` | `blocked` |
| `oc--question--multi--narrow.txt` | 50 columns, a long question: the question wraps over four rows, the footer's two-space gaps shrink to one space, and two bare bar rows close the dialog | `blocked` |
| `oc--question--two--q1.txt` | Two questions in one call: tab bar ` Colour ` chip, `Size`, `Confirm`; footer `⇆ tab  ↑↓ select  enter confirm  esc dismiss` | `blocked` |
| `oc--question--two--q1-answered.txt` | Back on the first tab after answering it: the answered option reads `1. Red ✓` (green), the pointer chip stays where it was, the tab `Size` is bright | `blocked` |
| `oc--question--two--q2.txt` | After `Enter` on the first tab: the `Size` chip is active, `Which size?`, the first tab `Colour` is bright | `blocked` |
| `oc--question--two--review.txt` | After `Enter` on the last question: the `Confirm` chip, `Review`, `Colour: Red`, `Size: Small` | `blocked` |
| `oc--question--tall8.txt` | Eight options with descriptions: the question row sits 20 rows above the footer, past the permission lift's 16-row bound | `blocked` |
| `oc--question--tall9.txt` | Nine options: the pointer started on `2. Two`, not on `1`. Reproduced three times, see the notes | `blocked` |
| `oc--question--tall14.txt` | Fourteen options: the dialog fills the pane (rows 1 to 38), the pointer started on `7. Seven`, the user message above is cut to its first row | `blocked` |
| `oc--question--answered.txt` | After `Enter` on `1. Red` and the model's reply: the dialog is gone, a `# Questions` block shows `Which colour?` and `Red`, then `You chose Red (warm).` and the empty composer | not read |
| `oc--question--dismissed.txt` | After `Escape`: the dialog is gone, the transcript keeps `→ Asked 1 question`, nothing answers it, the turn has ended | `idle` |
| `oc--question--three--q2-multi.txt` | Round two, **opencode 1.18.34**. Three questions, `Colour` answered, now on `Toppings` (multi, untouched): tab bar `Colour   Toppings   Size   Confirm` with `Toppings` active and `Colour` bright, `(select all that apply)`, four `[ ]` rows plus the free-text row, footer `⇆ tab  ↑↓ select  enter toggle  esc dismiss` while the other two question tabs say `enter confirm` | `idle` (read on this shape, not `blocked`) |
| `oc--question--three--q2-multi--toggled.txt` | The same tab after digit `2`: `2. [✓] Olives`, the chip on it, still on `Toppings`. A digit toggles and never advances here | `idle` |
| `oc--question--three--review.txt` | The `Confirm` tab with all three answered: `Review`, `Colour: Red`, `Toppings: Ham`, `Size: Large`, footer `⇆ tab  enter submit  esc dismiss` | `idle` |
| `oc--question--three--review--incomplete.txt` | The `Confirm` tab with `Size` not answered: `Size: (not answered)` in red (`224;108;117`), `Colour: Green`, `Toppings: Olives`. `Enter` still submits, journal `[["Green"],["Olives"],[]]`. Only answered tabs are bright, `Size` is grey although it was visited | `idle` |
| `oc--question--multi--free-text.txt` | Round two, 1.18.34. A lone multi call, digit `5` on the free-text row: the input row under `5. [ ] Type your own answer` shows the placeholder `Type your own answer`, no toggle yet | not read |
| `oc--question--multi--free-text--committed.txt` | After `mine` and `Enter`: `5. [✓] Type your own answer`, the input closed, `mine` under the row in grey (`128`) | not read |
| `oc--question--multi--confirm--empty.txt` | The `Confirm` tab of a lone multi call with nothing toggled: `Review`, `Colour: (not answered)` in red, footer `⇆ tab  enter submit  esc dismiss` | not read |

The last seven rows were captured on opencode 1.18.34, the rest of this corpus on 1.18.33. Herdr read
`idle`, not `blocked`, under the question dialogs probed in round two (see "Round two" in
`QUESTION_NOTES.md`). Each of the seven was checked for user and host names, home paths, tokens and
session ids and holds only probe strings and the model name.

## opencode 2.1 question corpus (captured 2026-10-27, opencode 2.1.1, throwaway tmux pane)

Captures of the same `question` tool dialog on **opencode 2.1.1**, in a throwaway tmux session at
120 by 40, `OPENCODE_DISABLE_AUTOUPDATE=1`, with the prompts sent by hand. Read with
`tmux capture-pane -p -e`. Byte-faithful; the only text above the dialog is the probe prompts and
the model's own short replies. The differences from 1.18 are measured in
`web/src/lib/harness/opencode/QUESTION_NOTES.md` → "Round three": a `Questions` title row, the
pointer painted as an accent ink rather than a chip, `Submit` in place of `Confirm`, a bold active
chip, a review body with no `Review` heading, and a checkbox on the free-text row.

| Fixture | State / what's in it | Herdr status |
| --- | --- | --- |
| `oc--v211-question--single.txt` | One single-select question, `Which colour?`, three options with descriptions plus `4. Type your own answer`, `Questions` title above, pointer (accent ink on the digit and label) on `1. Red`, footer `↑↓ select  enter submit  esc dismiss` | not read |
| `oc--v211-question--single--moved.txt` | After one `Down`: the accent ink is on `2. Green`, nothing else changed | not read |
| `oc--v211-question--multi.txt` | One multi-select question, four options: tab bar `Toppings  Submit`, `[ ]` boxes, the free-text row reads `5. [ ] Type your own answer`, footer `⇆ tab  ↑↓ select  enter toggle  esc dismiss` | not read |
| `oc--v211-question--multi--toggled.txt` | After `Enter` on `1. [ ] Ham` and one `Down`: `1. [✓] Ham` (accent box, bright label, grey digit) and the pointer's accent ink on `2. Olives` | not read |
| `oc--v211-question--multi--review.txt` | The `Submit` tab of a lone multi call: `Toppings: Ham, extra` with no `Review` heading, footer `⇆ tab  enter submit  esc dismiss` | not read |
| `oc--v211-question--two.txt` | Two questions in one call: tab bar `Colour  Size  Submit`, `Colour` active (bold), footer `⇆ tab  ↑↓ select  enter confirm  esc dismiss` | not read |
| `oc--v211-question--two--answered.txt` | Back on `Colour` after answering it: `1. Red ✓`, the pointer on it, `Size` still unanswered | not read |
| `oc--v211-question--two--review.txt` | The `Submit` tab with both answered: `Colour: Red` and `Size: Small` on consecutive rows, no `Review` heading | not read |
| `oc--v211-question--multi--free-text.txt` | The free-text input OPEN: the row reads `5. [✓] <typed>`, the list's footer gives way to `⇆ tab  enter done  esc close`. Stays raw; the card with Escape covers it | not read |

## opencode 2.2.6 box corpus (captured 2026-11-09, opencode 2.2.6 and 1.19.5, private tmux server, #749)

Captures of the input box on **opencode 2.2.6** (the release tarball, checked against its
`SHA256SUMS`) and, for comparison, **1.19.5** (npm), both in a lab prefix under `~/.cache/collie-lab/`
with their own `HOME`, `OPENCODE_DISABLE_AUTOUPDATE=1`, an `OPENCODE_CONFIG` that asks for `bash` and
`edit`, and a fresh `git init` in `/tmp/collie-oc-749`. Run in a private tmux server
(`tmux -L <name>`, 120 by 40 and 50 by 40, `COLORTERM=truecolor`) and read with
`tmux capture-pane -p -e`, CRLF added, as the 2.1 corpus above. `oc--v226-herdr--slash-models.txt` is
a `herdr pane read --source recent --lines 40 --format ansi` of a pane in a private Herdr session
(`herdr --session <name> server`, its own config), the read the bridge makes: its rows run past the box
in the app's own fill. Pastes were bracketed (`tmux paste-buffer -p`); no text was submitted. The one
model turn (`Reply with only ok`, on the free model the fresh install picks, no cost) made the session
the `session-idle` and `slash-compact` captures show: `/compact` is listed only once a session exists.
Every file was checked for user and host names, home paths and keys.

The command list stands in the box's own edge run, right over the bare top edge row, each entry closed
by a `┃` of its own, in the same shape on 1.18.32 (`oc--slash-palette.txt`), 1.19.5 and 2.2.6. The
highlighted entry has no glyph: it stands on the accent fill, every other entry on the box's fill. A
whole paste folds to `[Pasted ~N lines]`, N the lines, on both versions.

| Fixture | State / what's in it | Herdr status |
| --- | --- | --- |
| `oc--v226-fresh-idle.txt` | Home screen: the recent-session row, the logo, the empty box with its `Ask anything… "…"` placeholder, the model row, the rule, then the cwd row with `shift+tab agents  ctrl+p commands`, and `2.2.6` alone at the foot | not read |
| `oc--v226-narrow--fresh-idle.txt` | The same at 50 columns: the placeholder is cut at the box's edge, the cwd row shortens to `/…/collie-…` | not read |
| `oc--v226-session-idle.txt` | After one turn: the transcript, then an empty box whose prompt row is bare (no placeholder in a session), the model row, the rule, the cwd and token row | not read |
| `oc--v232-herdr--esc-again.txt` | opencode 2.3.2 over Herdr 0.9.5, 57 columns, 2026-11-20: a turn running after ONE Escape. The status row under the box reads `esc again to interrupt` until a second Escape or about 5 s pass; the turn still runs | `working` |
| `oc--v226-slash-palette.txt` | `/` typed: ten list rows over the top edge, the fill on `/agents` | not read |
| `oc--v226-narrow--slash-palette.txt` | The same at 50 columns, descriptions cut before the closing `┃` | not read |
| `oc--v226-slash-comp.txt` | `/comp` typed on the home screen: one row, `/review`, with the fill. No session, so no `/compact`; Enter would run `/review` | not read |
| `oc--v226-narrow--slash-comp.txt` | The same at 50 columns | not read |
| `oc--v226-slash-compact.txt` | `/compact` typed in the session: `/compact` with the fill, `/review` under it | not read |
| `oc--v226-narrow--slash-compact.txt` | The same at 50 columns | not read |
| `oc--v226-herdr--slash-models.txt` | Herdr read, home screen, `/models` typed: one row, `/models`, with the fill | not read |
| `oc--v226-paste-200.txt` | A 200-character line pasted: `[Pasted ~1 lines]` | not read |
| `oc--v226-narrow--paste-200.txt` | The same at 50 columns | not read |
| `oc--v226-paste-600.txt` | 600 characters over four lines pasted: `[Pasted ~4 lines]` | not read |
| `oc--v226-narrow--paste-600.txt` | The same at 50 columns | not read |
| `oc--v226-command-palette.txt` | The ctrl+p palette: `Commands … esc` over `Search`, a `Suggested` group, cutting through the box | not read |
| `oc--v226-models-picker.txt` | The `/models` picker (Enter on its own list row opened it): `Select model … esc` over `Search`, the free models | not read |
| `oc--v1195-slash-comp.txt` | 1.19.5, `/comp` typed: the same one-row list on `/review`, the description column two cells narrower | not read |
| `oc--v1195-paste-600.txt` | 1.19.5, the same four-line paste: `[Pasted ~4 lines]` | not read |


## Claude Code box table with a VS16 emoji (captured 2026-10-13, Claude Code 2.1.296, herdr 0.9.0, sandbox pane)

One `format:ansi` read of a sandbox Claude asked to echo a markdown table, cut to the reply's eleven
rows (the `⏺` row through the bottom border); the rows above and the input box, statusline and
footer below are left out. CRLF line ends as read.

| file | what's on screen | read as |
|---|---|---|
| `claude--box-table-vs16-emoji.txt` | Claude's box table, three columns, a CJK cell in two rows. Row `build` holds `⚠️ warn` (U+26A0 U+FE0F), row `tests` holds `⚠ plain` (U+26A0 alone), plus `✅` and `❌`. Every row is 33 columns as Claude pads it: `⚠️` takes two columns, bare `⚠` one | one table, rows 0 to 10 |

Before `clusterWidth` gave a VS16 cluster two columns, the `build` row measured 32 and the table split
into rows 0 to 2 and 4 to 10. Checked for user and host names, home paths, tokens and session ids:
the rows hold only the probe table.

## Shell box table with VS16 emoji (captured 2026-10-12, Herdr 0.9.3, PR 417)

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `shell--box-table-vs16-emoji.txt` | A box table printed by a script in a plain shell pane (no agent), with `⚠️` (U+26A0 U+FE0F), `❤️` (U+2764 U+FE0F) and both in one boxed row. Herdr's own cursor position report after each sample says it draws each of these two columns wide, a bare `⚠` or `❤` one, and `a`, `é`, `→`, `€` followed by U+FE0F one. So every wall after an emoji stands at the anchor's column. `table-run.test.ts` pins one run over rows 2..9. `read --source visible --format ansi --raw`, cut to the heading line and the table, CRLF as read. Synthetic content, nothing to scrub | `idle` |

## Plain shell prompt under the Bluefin motd (captured 2026-10-17, Herdr, dev lane 8788, v1.22.4)

| Fixture | State / what's in it | Herdr status |
|---|---|---|
| `shell--starship-bluefin-motd--w117.txt` | A fresh `POST /api/workspace` pane with no agent (Herdr agent `shell`): the Bluefin motd box, then a starship prompt, `collie-queue-test on  master` and `❯ ` on the last row. The widest row is 117 cells; the read carries no column count. On v1.22.4 a send and a command here were refused `unconfirmed` with `no-match`, because a pane with no profile took the two-tap Send. `bridge/surface/protocol.test.ts` pins the fix: a pane with no profile is typed and Entered blind. The `text` field of the bridge's pane read, saved as JSON in the workspace's field notes, with the ANSI cut and CRLF as read. Nothing to scrub: a public motd and a test folder name | `idle` |

## Claude Code 2.1.299 task checklist under a dialog (captured 2026-10-14, herdr 0.9.4 on Windows, lab session)

While a session has tasks, Claude Code 2.1.299 draws their checklist as the very last rows of the
screen, UNDER an AskUserQuestion dialog's key-hint footer. Every Claude grammar anchors on the last
non-blank row being its footer, so each such dialog fell to the unread-dialog card, and a list long
enough pushed the footer out of the rows `modalOnScreen` reads, so the screen showed nothing at all.
The bridge's binding check refused every tap on it as `not_in_tail`, since the list filled its 6-row
tail window. `lib/task-checklist.ts` recognises the list, and both sides skip it: the Claude adapter's
entry points through `claude/task-checklist.ts`, and `bridge/prompt-binding.ts` before its tail check.

```
Enter to select · ↑/↓ to navigate · Esc to cancel

  8 tasks (2 done, 1 in progress, 5 open)
  ◼ Juliet step
  ◻ Kilo step
  ◻ Lima step
  ◻ Mike step
  ◻ November step
   … +1 pending, 2 completed
```

The header leaves out `P in progress` when P is 0 (`1 tasks (0 done, 1 open)`), in-progress and open
tasks get one row each (`◼`, `◻`), finished ones a `✔` row, and in every screen seen (these three
and one real session's four-row list) at most five task rows show, the rest folded into one
`… +N state` row, its parts joined by `, `. The counts agree with the header on all of them, and the
recogniser requires it.

The lab was a Haiku 5.5 session in a throwaway folder, driven to create and update tasks named after
the NATO alphabet and then to ask the questions below. The pane was 315 columns wide. Each capture is
the bridge's own `GET /api/pane/:id?lines=80` text, byte for byte, CRLF as read (what
`scripts/capture-fixture.sh` writes). A scan for the user name, account and e-mail address found none;
the only path on them is the lab folder, and nothing was altered.

| Fixture | State / what's in it |
|---|---|
| `claude--v2299-ask-under-task-list.txt` | One question, Red / Blue, over `1 tasks (0 done, 1 open)` and one `◻` row. Lifts `prompt-select` |
| `claude--v2299-ask-under-long-task-list.txt` | One question, Small / Large, over the eight-task list above: seven rows under the footer, past the bridge's tail window. Lifts `prompt-select`, and the tap binds |
| `claude--v2299-wizard-under-task-list.txt` | Two questions, first step, over `8 tasks (3 done, 1 in progress, 4 open)` ending `… +3 completed`. Lifts `wizard` |

**Not captured.** The permission, plan and pick-many dialogs with the list under them; `✔` rows on a
dialog screen (they appear in the unit tests, retyped from a real screen); and the idle screen, where
the list is not drawn under the input box at all.

## M56 lab checks (captured 2026-10-15, Codex 0.162.1 and Claude Code 2.1.301, herdr 0.9.4, private Herdr session)

Read through `herdr pane read --source visible --format ansi --raw` from a throwaway session in a folder
on disk. Panes were 82 columns wide (Claude) and 82 (Codex). Nothing was altered except the lab folder
name in the path row (`~/sandbox/collie-lab/m56slice0/work`, the same length as the real one). No user
name, account or e-mail address is on them. The Codex picker screens carry the model names the lab
account offered.

| Fixture | State / what's in it |
|---|---|
| `codex--v0162-idle.txt` | Codex 0.162.1 start screen and an empty input box (`›`), footer `GPT-6-Luna low · <cwd>` and the `← for agents · ? for shortcuts` hint row |
| `codex--v0162-picker-model.txt` | `/model` picker, title `Select Model and Effort`, eight numbered rows, `› ` on the current one, footer `enter select · esc back`. The corpus had no 0.16x picker. Lifts as a pointed list (`codex/picker.ts`): one option per row, the walk then Enter, never a digit, and `Back` sends Escape |
| `codex--v0162-picker-model-moved.txt` | **Derived**, not captured: the capture above with `›` and the reverse video moved one row down, onto `5. GPT-5.6-Sol`; `(current)` stays on row 4. Its walk pair |
| `codex--v0162-picker-permissions.txt` | `/permissions` picker, title `Update Model Permissions`, four numbered rows (`Ask for approval`, `Approve for me`, `Full Access`, `Read Only`), `› ` on the first. Three descriptions wrap onto rows indented to the description column; they belong to their row and are never options. Lifts as a pointed list (`codex/picker.ts`) |
| `codex--v0162-picker-permissions-moved.txt` | **Derived**, not captured: the capture above with `›` and the reverse video moved from row 1 (and its two wrapped rows) onto `2. Approve for me`. Its walk pair |
| `codex--v0172-picker-model-top.txt` | Codex 0.172.0 `/model` picker (2026-11-30), the top of an 11-model list drawn as a window of 8: title (indented two spaces), two blank rows, `1.` to `8.` (`› ` on `7. GPT-6-Luna (current)`), a row that holds only `↓` right above the footer. Only the picker rows are kept: the start banner and the blank screen above the title are cut away, so no Codex name is on it. Lifts as a pointed list (`codex/picker.ts`), eight options plus `Back` |
| `codex--v0172-picker-model-scrolled.txt` | The same list, pointer on `9. GPT-5.6-Terra`: title, one blank row, a row that holds only `↑`, the window `2.` to `9.`, the `↓` row, footer. Same cut as above |
| `codex--v0172-picker-model-unnumbered.txt` | The same list, pointer on row 10 (`GPT-5.6-Luna`): window `3.` to `9.` and one row with no number (the number column is blank, the label one column right of a numbered label), `↑` above, `↓` below. Codex prints numbers up to 9 only. Same cut as above |
| `codex--v0172-picker-model-end.txt` | The same list, pointer on the last row (`GPT-5.5`, unnumbered): `↑`, window `4.` to `9.` and two unnumbered rows, then a blank row instead of `↓`, then the footer. One more Down on the last row wraps to row 1 (captured, not kept). Same cut as above |
| `codex--v0172-picker-permissions.txt` | `/permissions` picker on 0.172.0: title, two blank rows, four numbered rows (`› ` on `1. Ask for approval (current)`), a blank row, the footer. The `(current)` mark is part of the label. Same cut as above |
| `codex--v0172-picker-effort.txt` | Codex 0.172.0 reasoning-effort list (2026-11-30), the second list after Enter on a model in `/model`: title `Select Reasoning Level for GPT-6-Luna` (indented two spaces), two blank rows, five numbered rows (`1. Low` to `5. More reasoning…`, `› ` on `2. Medium (default) (current)`), a blank row, the footer `enter default · s session · esc back`. Only the picker rows are kept, as for the 0.172.0 `/model` fixtures. Lifts as a pointed list (`codex/picker.ts`), five options plus `Back` |
| `codex--v0172-picker-effort-moved.txt` | The same list with the pointer one row down, on `3. High`; `(current)` stays on row 2. Captured (one Down), not derived. Its walk pair |
| `codex--v0162-resume-search.txt` | `/resume` list with the `Type to search` field, the filter row and the two-row key hint |
| `claude--v2301-idle.txt` | Claude Code 2.1.301 fresh idle box: placeholder `Try "..."`, one footer row with the mode text and `◐ medium · /effort` on its right |
| `claude--v2301-hold-subagent.txt` | A background subagent has a permission request pending (a PermissionRequest hook is holding it) and the main screen shows NO dialog: a free-looking box with a suggestion, `Waiting for 1 background agent to finish`, and the agents panel |

The last one is the reason a hook ask cannot be derived from the screen: the screen says free while
the request waits.

## A send during a running turn (captured 2026-10-16, Claude Code 2.1.301, Codex 0.163.0, herdr 0.9.4)

Read through `herdr pane read --source visible --format ansi --raw`, byte for byte except one glyph,
from a throwaway Herdr workspace (closed after) in `~/.cache/collie-lab/m56-queue-lab/project`. The pane was 120 columns
by 40 rows; Claude Code was started under `stty cols 100 rows 40`, Codex used the full 120. Claude Code
ran with the operator's own statusline (two rows: usage gauges, then model, folder and branch). The
captures answer two questions: does the running sign fire on a finished turn's row, and does each
harness take a message typed and entered while its turn runs. The one change: in the two
`working-draft` and `working-queued-message` files the tip row's dash (`branch - 3 free reviews left`)
is a hyphen, where Claude Code drew a long dash; the cell width is the same.

| Fixture | State / what's in it |
|---|---|
| `claude--v2301-working-quiet--w100.txt` | A turn waiting on a shell command. The live row is `* Wibbling… (4s · ↓ 304 tokens)`: a spinner glyph, a verb with `…`, and a timer in brackets. 2.1.301 prints no `esc to interrupt` anywhere while it runs. Reads `running` |
| `claude--v2301-spinner-no-timer--w100.txt` | The first second of the same turn: `✶ Wibbling…` with no bracket and no timer yet. Reads `idle`: the running sign needs the timer. A send here goes ahead as a free send and the harness queues it all the same |
| `claude--v2301-done-shell-running--w100.txt` | The turn ended while a background shell still runs: `✻ Worked for 6s · done 12:36 PM · 1 shell still running`, and `· 1 shell` in the footer. A finished row, no `…`, no bracket. Reads `idle` |
| `claude--v2301-idle-after-turn--w100.txt` | The turn is over: `✻ Churned for 1s · done 12:37 PM`. Reads `idle` |
| `claude--v2301-working-draft--w100.txt` | A running turn (`✽ Germinating… (4s · thinking with high effort)`) with `then give it a title` typed into the box and not entered. The footer drops its `· ← 11 agents` tail while the box holds text. Reads `running`, composer `draft` |
| `claude--v2301-working-queued-message--w100.txt` | The same turn after Enter: the message stands above the spinner as `❯ then give it a title` with `ctrl+enter to send now` under it, and the box shows the faint placeholder `Press up to edit queued messages`. Claude Code queued it. Reads `running`, composer `empty` |
| `claude--v2301-queued-taken--w100.txt` | After the turn: the queued message became the next turn and was answered, `✻ Cogitated for 1s · done 12:38 PM`. Reads `idle` |
| `codex--v0163-working-draft--w120.txt` | Codex 0.163.0 mid-turn, `• Working (6s • esc to interrupt) · 1 background terminal running · …`, with `also say hello` typed into the box; the hint row reads `tab to queue message` |
| `codex--v0163-working-steered--w120.txt` | The same turn after Enter: `› also say hello` stands in the transcript above `• Working (8s • esc to interrupt)` and the box is empty again. Enter took the message into the running turn (Tab would have queued it for after); the turn answered it before it ended |

The running sign (`isRunningRow` in `lib/surface/cues.ts`) fires only on the live rows above. The
finished rows (`✻ Worked for 6s · done …`, `✻ Churned for 1s · done …`, and the older `✻ Crunched for
2s · done 7:10 PM` of `claude-lab--idle-after-turn--w82.txt`) never fire: they carry no `…` before a
bracketed timer and no interrupt hint.

pi 0.87.1 and opencode were measured in the same lab and gave no answer: pi's providers answered 401,
and opencode updated itself on start and covered the turn with its update dialog. Neither has a
profile, so neither ever reads `running`.

## The agents panel under the box (2026-10-16 incident on lane 8788, Claude Code 2.1.301)

On the operator's phone, 37 sends in three minutes were refused `unconfirmed` with `modal: unreadable`, and
no key went out. The main turn was idle while a `/subtask` fork ran. Claude Code drew its agents
panel under the box: `● main`, one `◯` row per agent, and the hints `↓ to view` and `↓ to manage`.
Those rows did not walk as statusline and footer rows, so the cues read the `◯` rows as a checkbox
list and `↓ to view` as a key hint. The fix names the panel rows and hints in the Claude profile
(`idle.volatile.below.footerRows`). The frame walk steps over them, and no cue reads them. All three
files are labelled `idle` and read free.

| Fixture | Source | What's in it |
|---|---|---|
| `claude--v2301-fork-running-main-idle.txt` | Captured in the read-only investigation's sandbox pane | The main turn idle after a fork, the statusline, and a panel of `● main` and one `◯` agent row. Two private strings were replaced, same length: the account name in the reply became `demo-u`, and the sandbox path became `~/.cache/sample-lab/incident-0000/sandbox` |
| `claude--v2301-synth-agents-panel.txt` | Hand-built from the incident screen | The incident shape: three statusline rows, a blank row, then `● main` and two `◯` agent rows |
| `claude--v2301-synth-agents-panel-walk-fails.txt` | Hand-built from the incident screen | The same panel with `· ↓ to view` on the mode row and `↓ to manage` under the panel. Before the fix the walk failed here and the screen read `unreadable` |
| `claude--v2301-lab-agents-panel-empty.txt` | Captured in the scratch-bridge lab, `tmux capture-pane -e` | A background agent runs. The box is empty, with a grey suggestion. The mode row ends `← for agents · ↓ to manage`, then a blank row, `● main` and one `◯` row. A plain send went in on this screen |
| `claude--v2301-lab-agents-panel-draft.txt` | Same lab, one paste later | The same panel under a typed draft. The mode row drops its two hints, and the panel stays. Labelled `draft`, it reads `composer: draft` |
| `claude--v2301-lab-agents-panel-more.txt` | Same lab, eleven agents | The panel shows `● main`, five `◯` rows and `↓ 6 more`. The profile names that row `agents-panel-more` |
| `claude--v2301-lab-agents-panel-tasks-pill.txt` | Same lab, one ↓ from the box | The tasks pill is focused: the mode row ends `Enter to view tasks` |
| `claude--v2301-lab-agents-panel-focused.txt` | Same lab, two ↓ from the box | The panel is focused: the mode row reads `↑/↓ to select`, and `❯ ● main` points at main. A typed key goes back to the box, so the label is `idle` |

The two hand-built files carry a real reply from the transcript above the box. The folder in their
statusline became `~/projects/sample-workspace`, the same length.
The lab could not draw `↓ to manage` on a row of its own under the panel. In each lab screen it stood on
the mode row. The hand-built walk-fails file keeps that shape.

In the lab files the project folder became `~/.cache/sample-lab/lab-0000-00/work`, padded to the
same length, and the session name on the box became `lab-sample`.

## Surface corpus: labels and quoted-dialog transcripts (M56 spec 04, built 2026-10-15)

`web/src/fixtures/surface-labels.json` gives every fixture in this folder one hand-checked row:
the harness id it was captured under, the harness version (`unversioned` when the capture does not
say), and a state: `idle`, `draft`, `running`, `popup`, `dialog`, `screen` (a full-screen view such
as a picker, search box or shell prompt) or `other`. `web/src/lib/surface/fold.corpus.test.ts` fails when a
fixture has no row or a row names a fixture that is gone. `dialog` and `screen` are the negative set:
none may ever read `free`. The file also maps the eight incident commits of the reader-stability
research to fixtures that show them. Where no capture shows an incident, the row rebuilds it from a
captured screen with named row edits (`synthetic`), so the test reads a real screen with one change.

`bun scripts/surface-corpus.ts` prints the table per harness and version from these labels.

`web/src/fixtures/surface/` holds three transcripts that quote a dialog. Each is a real idle Claude Code
2.1.291 screen at 82 columns with plain rows spliced into the transcript. The ANSI of every other row
is unchanged. The cues must read them `free`, because a quote sits above the input box and not in the
bottom cluster.

| Fixture | Base | What the transcript quotes |
|---|---|---|
| `claude-transcript-quoted-permission--w82.txt` | `claude-lab--idle-after-turn--w82.txt` | A reply quoting the Bash permission dialog: `Do you want to proceed?`, a pointer on `1. Yes`, two more numbered options and `Esc to cancel · Tab to amend`. It replaces the one reply row |
| `claude-transcript-quoted-picker--w82.txt` | `claude-lab--idle-after-turn--w82.txt` | A reply quoting the `/model` picker: a pointer on `Default (recommended)`, two more rows, `Enter to confirm · Esc to exit` and a closing sentence. It replaces the one reply row |
| `claude-transcript-quoted-trust--w82.txt` | `claude-lab--interrupted--w82.txt` | The folder trust prompt (`❯ 1. Yes, proceed`, `2. No, exit`, `Enter to confirm · Esc to exit`) added mid-reply, five rows over the interrupted line |

The files below rebuild screens that 1.21.3 sent to and 1.22.0 did not (the 1.22.1 audit).
Each is a captured pane fixture with named rows changed, not a capture of its own. They sit
here, not in `panes/`, so the harness readers' corpus lists stay as they are.

| Fixture | Base | What changed |
|---|---|---|
| `agy--statusline-four-rows.txt` | `agy--done.txt` | The `? for shortcuts` row became the four rows of a custom `statusLine` command (`host-1 [Flash] user@example.com`, `C 91%`, `~/project`, `main`), the screen of issue 374. 1.22.0 searched three rows under the box for its bottom rule and found no box. Reads idle and free |
| `pi--v0871-idle-windows-drive.txt` | `pi--v0871-idle.txt` | The folder row became `C:\work\pi-cap-cwd`, as pi prints a folder outside the home folder on Windows. 1.22.0 did not take a row that starts with a drive letter as pi's status row and found no box. Reads idle and free |
| `omp--done-yn-question.txt` | `omp--done.txt` | The last transcript row became `Shall I push the branch now? (y/n)`, flush on the open box. The `(y/n)` reads as a single-key prompt and hides the box, so the screen is never free. 1.22.0 also called the whole box `torn` and refused every send; it now takes the confirm path, as pi and Muse do |

## A list in the turn's answer, and the agents panel (captured 2026-10-17, Claude Code 2.1.302, Herdr, lane 8788)

Read through `GET /api/pane/:id` (the visible screen, 119 columns by 40 rows) from a throwaway pane in
`/tmp/collie-queue-test`, byte for byte. The statusline is the operator's own (usage gauges, then model,
folder and branch). The captures belong to the 2026-10-17 field case: a send during a turn whose answer
holds a numbered list, a menu and a `(y/n)` line was refused `not_free`, or typed and left in the box.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-heads-up-above-box--w142.txt` | Claude Code 2.1.302's `you-should-know` plugin notice above a live box during a turn: `✦ Heads up · ` head, one wrapped row, the key row `1: Learn more   2: Knew this already   0: Dismiss`, a blank row, then the box and two status rows. Its keys act only on a box holding one digit, so the Surface reads `modal: "none"` and the notice lifts as a menu card that leaves the box live (ADR 0109). **Derived** from a bridge read: the transcript and the statusline had every letter replaced by neutral words of the same width, every escape sequence, glyph, space and row kept; the notice, the spinner, the tip and the mode row are as captured. Labelled `running`, and reads it: the running sign allows the spinner's ` · tool use` words before its bracketed timer |
| `claude--v2302-working-list-echo--w119.txt` | The answer streams: the prompt echo, then a numbered list growing row by row above an empty box, and the last turn's `Confirm (y/n)` at the top. Claude Code 2.1.302 draws no spinner while the answer streams, so the screen alone reads `idle`. Labelled `running` |
| `claude--v2302-turn-ending-stop-hooks--w119.txt` | The last read of a turn: the whole answer drawn, a numbered list, the menu `41. Apple`, `42. Pear`, `43. Quit` and `Confirm (y/n)` above `✢ Simmering… (running Stop hooks… 0/2 · 5s · ↓ 621 tokens)`. Labelled `running`; the screen alone reads free, since the words before the timer keep the running sign off (listed in `knownMismatches`) |
| `claude--v2302-turn-ended-yn--w119.txt` | The next read, 112 ms later: the same rows with `✻ Churned for 5s · done 12:17 PM` in the spinner's place. The turn is over and the `(y/n)` line is the agent's text, not a dialog: the box is free. Reads `idle`. The pair is the round-3 field case: a send typed between the two reads must still be sent |
| `claude--v2302-working-agents-panel--w119.txt` | A running turn (`✶ Noodling… (7s · ↓ 592 tokens)`) after two background agents started, with the last turns' list, menu and `Confirm (y/n)` above, and the agents panel (`● main`, two `◯ general-purpose` rows with timers) under the box. Reads `running` |

## The notice over the agents panel, 69 columns (derived, Claude Code 2.1.302, PR 493)

**Derived** from a bridge read, not kept byte for byte: the transcript and the statusline had their
letters replaced by neutral words of the same width. The notice, the spinner and the panel are as
captured.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-notice-over-agents-panel--w69.txt` | A running turn (`✶ Hashing… · tool use (4s · thinking with high effort)`) at 69 columns with the `✦ You should know · ` notice above the box, its three wrapped rows and the key row `1: Learn more   2: Knew this already   0: Dismiss`, then the box, two status rows, and the agents panel (`● main`, three `◯ general-purpose` rows) under them. The notice and the agents panel are vanilla Claude Code; the spinner's ` · tool use` suffix, the `[-]` row over the notice and the reply boxes come from a theme plugin (ui-themes). The panel is the footer run the Claude profile names (`frame.volatile.named`), so it is not counted against the six-row tail and the notice lifts its card (ADR 0109). Labelled `running` |

## Heads up follow-ups, 2.1.304, derived

**Derived** from `herdr pane read --ansi` captures of a plain `claude` 2.1.304 session, not kept byte for byte: every letter of the transcript above the notice (the welcome banner included) and of the statusline was replaced by neutral words of the same width, every escape sequence, glyph, digit, space and row kept. The notice rows, the `[-]` row over them, the box and the mode row are as captured. The notices, the `[-]` row and the box are vanilla Claude Code. Each is the follow-up the `you-should-know` plugin draws after a key on its `✦ Heads up · ` notice. Its keys act on a box holding one digit, as the first notice's do, so the Surface reads `modal: "none"` and the notice lifts as a menu card that leaves the box live (ADR 0109). The turn is over in each: labelled `idle`.

| Fixture | State / what's in it |
|---|---|
| `claude--v2304-heads-up-dismissed--w135.txt` | After **Dismiss**: one row, `✦ Dismissed.   1: That was helpful   2: Not relevant   3: Couldn’t understand   4: Turn off suggestions   0: Dismiss`, the head and its keys on the same row, a blank row, then the empty box |
| `claude--v2304-heads-up-dismissed--w65.txt` | The same at 65 columns, wrapped onto three rows: `✦ Dismissed.   1: That was helpful   2: Not relevant`, `  3: Couldn’t understand   4: Turn off suggestions`, `  0: Dismiss`. The last row holds one key |
| `claude--v2304-heads-up-dismissed-after-explain--w65.txt` | After **Learn more**, then **Dismiss**, at 65 columns: `✦ Dismissed.   1: That was helpful   2: Didn’t understand`, then `  0: Dismiss`. The box holds Claude Code's dim prompt suggestion |
| `claude--v2304-heads-up-explained--w135.txt` | After **Learn more**: the `✦ Heads up · ` head and one continuation row, a blank row, the explanation (a title row and `  - ` bullets, a wrapped bullet indented by four), a blank row, the key row `  1: Understood   2: Chat in main session   0: Dismiss`, a blank row, then the empty box |
| `claude--v2304-heads-up-explained--w65.txt` | The same at 65 columns: the head and three continuation rows, a blank row, sixteen rows of explanation, a blank row and the key row. The box holds Claude Code's dim prompt suggestion |

## Cursor CLI input box (captured 2026-10-17, Cursor CLI 2026.10.14 and 2026.10.16, Herdr)

Read through `GET /api/pane/:id` with `scripts/capture-fixture.sh` from a throwaway pane in
`/tmp/collie-cursor-lab`, then scrubbed: the shell prompt and the CLI's tracing line above the agent
were cut off the top, and the user skills in the slash list were replaced by neutral example rows with
the same styling. The two rows under the box (`📁 … · ⎇ … · <model>` and `ctx N% · …`) are the
operator's own statusline. The captures back the `cursor` input profile.

| Fixture | State / what's in it |
|---|---|
| `cursor--trust-prompt.txt` | The folder trust prompt in a `╭` box, `▶ [a] Trust this workspace`, before the input box is drawn. Labelled `dialog` |
| `cursor--fresh-idle.txt` | A new session: the `▄` rule, `→ Plan, search, build anything` in grey with the cursor on the first letter, the `▀` rule. Labelled `idle` |
| `cursor--draft.txt`, `cursor--draft-wrapped.txt`, `cursor--draft-multiline.txt` | A one-row draft, a draft wrapped onto a row indented four columns, and a draft with a Ctrl+J newline. Labelled `draft` |
| `cursor--slash-popup.txt` | The box holds `/`; the command list under it, the pointer `   → /model [filter]` at three columns, entries at five, `↓ more below` last. Labelled `popup` |
| `cursor--slash-exact.txt` | The box holds `/model` and the list points at `/model`: the command's own typeahead. Labelled `popup` |
| `cursor--working.txt`, `cursor--working-draft.txt` | A running turn: a braille spinner row `⠀⠞ Running  203 tokens` above the box, `1 task` under it. The first still shows the sent text in the box (Enter came too soon after the text); the second holds a new draft. Labelled `running` |
| `cursor--working-queued.txt` | Enter in a turn queued the draft: a `┌─ follow-ups` box above the input box with `│ ○ queued note` and `│ enter steer · ↑ select/edit · esc cancel`, and `ctrl+c to stop` at the right end of the `→` row. Labelled `running` |
| `cursor--ask-question.txt`, `cursor--ask-question-moved.txt` | The agent's question in a `┌` box that replaces the input box, with the pointer on the first and the second option. Labelled `dialog` |
| `cursor--idle-after-turn.txt` | The turn is over: `→ Add a follow-up` in grey. Labelled `idle` |
| `cursor--idle-bottom-docked.txt` | **Derived, not captured** (issue 640): `cursor--idle-after-turn.txt` cut after the prompt row, so `→ Add a follow-up` is the last row of the screen with no `▀` rule and no statusline under it, as ceb3 describes a bottom-docked prompt. The profile's open-bottom frame alternate (`idle.frameAlternates`, interior walk) reads it. Replace it with a real capture when one exists. Labelled `idle` |
| `cursor--permission-shell.txt` | A shell command approval (Run Everything off) that replaces the box: `Run this command?`, `→ Run (once) (y)` and three more options. A probe character and a Backspace typed here changed nothing. Labelled `dialog` |
| `cursor--after-skip.txt` | Escape on that approval: a box with `→ Tell the agent what to do instead (Enter to send, empty to skip, Esc to cancel)` and no statusline under it. That hint is the box's placeholder in this state (typing replaces it, Enter sends), and the profile lists it in `idle.placeholders.texts`, so the box is free. Labelled `idle` (issue 640) |
| `cursor--shell-mode-empty.txt`, `cursor--shell-mode-draft.txt` | `!` turned the box into a shell prompt: a yellow `!` and the grey hint `Run a command — e.g., git status`, then `! echo hi`. The hint is not a placeholder of the profile, so an empty shell prompt reads as a draft and a message never goes into it. Labelled `draft` |
| `cursor--v20261016-idle-after-queued.txt` | 2026.10.16: a send held during a turn went out when the turn ended (`queued note from collie` in the transcript), and the box is empty again. Labelled `idle` |

## The slash list under the box, 2.1.302 (reconstructed 2026-10-17, not captured)

Rebuilt by hand from a masked field capture (letters read `a`, digits `0`), the screen of the
2026-10-17 field case on a crew member pane: the phone sent `/model` as a command from the actions
belt, Claude Code 2.1.302 opened its command list under the box, and Collie 1.22.3 withheld Enter.
The shape follows the masked rows: the box, then the list right under its bottom edge, the pointer row
indented two columns, every other entry four, the description in a second column at column 43, and a
long description wrapped onto rows indented to that column. The entries are real command names with
plausible descriptions, fitted to the masked widths where a name matched; the header rows above the box
are the usual welcome rows.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-slash-model-list--w119.txt` | 119 columns: the box holds `/model`, and under it eleven entries with the pointer on `❯ /model  Set the AI model for Claude Code (currently Sonnet 5.5)`. That description fits on its row, so the next entry sits right under the pointer row: the generic cue read took the pointer and its aligned rows as a pointed list (strong), the Surface said `unreadable`, and a command's S1 kept Enter back. The 2.1.291 capture `claude-lab--popup-slash-model-exact--w82.txt` wraps the pointed description, which broke that alignment and hid the bug. Claude's profile names the list (`idle.volatile.below.commandList`), and a list that points at the command the box holds now reads as the command's own typeahead. Labelled `popup` |

## The slash list over the box, 2.1.302 (captured 2026-10-17, lane 8788)

Read live from the dev lane's pane during the round-2 check of the fix above (Claude Code 2.1.302,
Herdr, 119 columns by 40 rows, the operator's statusline on), with the ANSI escapes stripped; the
rows are otherwise as read. On this tall pane Claude Code draws the command list OVER the box, not
under it: the minibuch field screen above, a shorter pane, had it under the box.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-slash-model-list-above--w119.txt` | The box holds `/model`. Right over its top rule: `❯ /model  Set the AI model for Claude Code (currently Sonnet 5.5)`, `/auto-mode-setup` and `/typescript:structure-module` with its description wrapped onto a fourth row. Under the box the two statusline rows, `[Sonnet·high] /tmp/collie-queue-test on HEAD` and `⏸ manual mode on`. 1.22.3 and the first round of the fix read the list as a pointed list over the box (strong), the Surface said `unreadable`, and a command's S1 kept Enter back. The profile's command list is now read on both sides of the box. No reader lifts a block here (the autocomplete reader looks under the box only). Labelled `popup` |

## AskUserQuestion pickers beside a theme's gutter (captured 2026-10-17, Claude Code 2.1.302, Herdr)

Read through the bridge from two live sessions, byte for byte, CRLF kept; the project words, issue keys, names, paths, task rows and the diff lines above the preview dialog were swapped for plain words of the same display width, every escape sequence, glyph and column left as it was.

Both sessions ran a theme plugin that draws a two-column gutter beside every AskUserQuestion dialog: a background-coloured cell in column 0, then a blank column, then Claude Code's dialog untouched. Vanilla Claude Code draws no gutter. The gutter narrows the dialog by two columns while Claude Code still draws the dialog's rule at the full pane width, so each rule overflows by the gutter's width and wraps: a full `──…` row, then a stub row of the last `─` glyphs, above the chip row and above `Chat about this`.

The grammars read the stub as part of the rule above it (`isRuleRow` and `ruleTop` in `harness/claude/markers.ts`). This is hardening against a user theme, and `harness/claude/dialog-gutter.test.ts` checks it against synthetic gutters of one to four columns beside every vanilla picker fixture. The rows themselves are never rewritten, so the bridge's binding match still finds the region.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-wizard-long-question--w54.txt` | A two-question wizard at 54 columns, under a task checklist: the question wraps to nine rows in the `│` gutter, so the stepper `←  ☐ Branch  ☐ Ranger dies  ✔ Submit  →` sits eleven rows above `❯ 1.`. Vanilla behaviour: a long question does this with or without a theme, and the wizard grammar (`wizard.ts`) reaches the stepper because its scan stops at the dialog's rule, not at a row count. Theme hardening: the rules above the stepper and above `4. Chat about this` wrap into a `──` stub |
| `claude--v2302-preview-wrapped-rule--w141.txt` | A single-question preview select at 141 columns: four options whose labels wrap in the left column, the preview pane, `Notes: press n to add notes`, then `Chat about this`. Theme hardening: the rules above the chip row and between the Notes line and `Chat about this` wrap into a `──` stub, which the preview grammar (`preview-select.ts`) reads as part of the rule. Vanilla behaviour: the question is the whole two-row paragraph under the chip row |

## The wizard's review step with `│ ●` bars (captured 2026-10-17, Claude Code 2.1.302, 140 columns)

On the Submit review step Claude Code 2.1.302 draws its own `│` bar down the left of an echoed question: `│ ● <question>`, then `│   <continuation>` rows, then the unbarred `→ <answer>` row. The review grammar (`wizard.ts`) reads every echoed row without that bar (`questionRowText`, `claude/markers.ts`), the way the question step does. Before it did, a barred item never opened, so its question and answer were dropped from the card.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-wizard-review-long-q--w140.txt` | A three-question review at 140 columns under the theme's two-column gutter (the section above): the long first question wraps to three barred rows, `→ Restore with banner`, then two bare items, `● How should changes be saved?` / `→ Save button` and `● Where should the reset-to-defaults control live?` / `→ Page footer`. The card lists all three. Captured with its escapes, line endings LF; the two transcript replies and the one user message above the dialog were swapped for neutral settings-page text, each row kept at 140 cells: the two bullet rows keep their styled bullet and bold name with the words changed, the inline command `/clear` became `/settings`. The dialog rows and the earlier neutral turns are as read |
| `claude--v2302-wizard-review-barred--w140.txt` | **Derived**, not captured. The layout is a plain `claude` 2.1.302 review read as text at 140 columns, no theme, where every item is barred, a one-row question included: ` │ ● …` at column 1, `   → …` at column 3, `Ready to submit your answers?`, `❯ 1. Submit answers` / `  2. Cancel`. That read had no stepper and no escapes, and its question text came from the operator's workspace. Spliced in: the stepper row of `claude--v2302-wizard-review-long-q--w140.txt` with its two gutter columns removed (the stepper is the grammar's discriminator and needs its chip background), a 140-glyph `─` rule above it in that capture's rule colour, the same three questions and answers, and that capture's styles on the heading, the dim `│`, the green `→` rows and the Submit pair. Above the dialog, the neutral user prompt from the plain read. Before the fix the card listed none of the three |

## The slash list on a short pane, 2.1.302 (captured 2026-10-17, harness lab)

Read through the scratch bridge's `GET /api/pane/:id` by the harness lab's phone leg (tmux, 120 columns
by 40 rows, Claude Code 2.1.302, Haiku 5.5), the ANSI escapes stripped and the last 40 rows kept, the
viewport the Send Protocol reads. The lab path in the shell prompt is redacted as `<lab>`; the rows at
the top are the lab host's shell banner. On this pane the list stands under the box and pushes the whole
screen up: the box moved up eleven rows between the read before the write and the read after it.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-slash-model-list--w120--h40.txt` | The box holds `/model`, and under it seven entries, the pointer on `❯ /model  Set the AI model for Claude Code (currently Haiku 5.5)`, five of them with a wrapped description. The shell banner, the welcome rows and the tip row stand over the box, scrolled up. The first round of the fix read the list as the command's own and still kept Enter back: the rows above the box had moved up more rows than the box grew, plus one, so S1 read a changed screen (`typed_not_submitted (changed)`). Labelled `popup` |
| `claude--v2302-slash-effort-list--w120--h40.txt` | The same pane after `/help`: the box holds `/effort`, and under it two entries, `❯ /effort  Set effort level for model usage` and `/code-review` with its description wrapped. Labelled `popup` |

## The slash list from a full screen, 2.1.302 (captured 2026-10-17, fix rig)

Read with `herdr pane read --source visible --format ansi --raw` from an isolated Herdr session (120
columns by 36 rows, Claude Code 2.1.302, Haiku 5.5, a scratch config), the escapes kept, LF line ends.
The project path on the welcome row is replaced by a neutral path of the same length. No user, host,
key or token remains. Claude Code draws blank rows under its command list, down to a height the pane
sets: five here, eight under the twelve list rows of the h40 capture above. When the rows before the
write already reach the bottom of the pane, the terminal scrolls for those blank rows too.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-idle-full-screen--w120--h36.txt` | An empty box under nine `/model` and `Kept model as Haiku 5.5` pairs. The status row is the pane's last row. The read before the write. Labelled `idle` |
| `claude--v2302-slash-model-list-padded--w120--h36.txt` | The same pane once the box holds `/model`: the list's twelve rows under the box, then five blank rows to the bottom, which the read leaves out (31 rows). The box moved up 16 rows, and the list's rows plus one allowed 13, so S1 read a changed screen and left `/model` typed (`typed_not_submitted (changed)`) until the blank rows counted too. Labelled `popup` |

## A multiSelect step with the pointer on its text field, 2.1.302 (field capture 2026-10-17, sanitised)

Read through lane 8788's `GET /api/pane/:id` from a live Claude Code 2.1.302 session (Herdr, 160 columns
by 45 rows), the ANSI kept. The words are replaced, the rows, styles and widths are the capture's own:
the transcript above the dialog, the stepper, the question, four ticked options with a description row
each, the pointer on the empty field, `Submit`, the rule, `Chat about this` and the footer with its
`ctrl+g to edit in nano` hint. Until 1.22.5 the multiSelect grammar declined any screen with the pointer
on the field, so the phone showed the unread-dialog card and the Surface read `modal: unreadable`. The
grammar now claims it with `pointer: "field"`, and a toggle first moves the pointer off the field.

| Fixture | State / what's in it |
|---|---|
| `claude--v2302-multiselect-field-focused--w160.txt` | Stepper `←  ☒ Next step  ✔ Submit  →`, four `[✔]` options, `❯ 5. [ ] Type something`, `Submit`, a rule, `6. Chat about this`, footer `Enter to select · ↑/↓ to navigate · ctrl+g to edit in nano · Esc to cancel`. Lifts `multi-select` with the pointer on the field; the Surface reads `modal: ask`. Labelled `dialog` |

## A session name in the box's top edge, 2.1.303 (captured 2026-10-19, lane 8788, Herdr)

Claude Code 2.1.30x writes a named session's name into the right end of the box's top edge:
`──────…──────── 1.23.0 ─`. Read with `herdr pane read <pane> --source visible --format ansi --raw`
from a live session (160 columns), CRLF line ends and escapes kept, cut to the last tool call above the
spinner. The two `●` rows and their tool rows have every letter replaced by neutral words of the same
width; every escape, glyph, digit, space and row is kept. The right-aligned `✔ Update installed · Restart
to update` row, the operator's three-row statusline and the agents panel are as captured. The profile's
top edge already reads a label (`(?<label>…)` in claude.json, `isInputBoxTopBorder` in the chrome
reader), so all four read their box with the label `1.23.0`, and the name is never draft or transcript.
The field case: every send to that pane was refused `unconfirmed` with `modal: "unreadable"`. The cause
was the rating survey, not the name: its key row stood on the update row right over the edge, one run of
rows with it, so the single-key cue read it. The same day the survey became a notice (ADR 0109 addendum)
and the update row a notice gap, so the screen now reads free and lifts the survey's card.

| Fixture | State / what's in it |
|---|---|
| `claude--v2303-titled-edge-working--w160.txt` | As captured: `✻ Zigzagging… (3m 21s · ↓ 11.6k tokens · still thinking with high effort)`, the update row, the titled edge, an empty `❯`, the bottom rule, three statusline rows, a blank row, and the agents panel (`● main`, three `◯ general-purpose` rows). Reads `running`, free of any modal. Labelled `running` |
| `claude--v2303-titled-edge-idle--w160.txt` | **Derived**: the spinner row replaced by the field screen's own `✻ Brewed for 4m 14s · done 6:51 AM · 1 shell still running`. Reads idle and free. Labelled `idle` |
| `claude--v2303-titled-edge-draft--w160.txt` | **Derived** from the idle file: the box holds `ok merge the five, running the crew update now`. Reads the draft without the name. Labelled `draft` |
| `claude--v2303-titled-edge-survey--w160.txt` | **Derived** from the idle file to the layout of the field read (the masked rows in the lane's refusal example): a blank row, `● How is Claude doing this session? (optional)` and `  1: Bad    2: Fine   3: Good   0: Dismiss` right on the update row. The field receipt read `idle`, `unreadable`, `empty`; since the ADR 0109 addendum it reads `idle`, `none`, `empty`, the same with a plain edge or a blank row under the keys, and lifts a card with Bad, Fine, Good and Dismiss. Labelled `idle` |

## An AskUserQuestion whose question has no question mark, 2.1.304 (captured 2026-10-20, 135 columns)

Inherent to vanilla Claude Code: the model writes AskUserQuestion's question text and Claude Code prints it as written, so a question may carry no `?`. The prompt-select grammar took a question only from a row with a `?`, so neither screen lifted a card and the phone showed the unread-dialog card. A `select` whose first row under the dialog's rule is the single-question chip now takes its question by position, every non-blank row between the chip and the first option, the way the wizard grammar does (`findQuestion` in `harness/claude/prompt-select.ts`). Every other dialog still needs its `?`.

| Fixture | State / what's in it |
|---|---|
| `claude--v2304-ask-no-question-mark--w135.txt` | **Derived** from the field report's `display` (an unread-dialog report from a `cui` session), escapes kept, line endings LF. Hardening against a user theme (ui-themes): the coloured strip and blank column left of the dialog, the rules wrapped into a `──` stub above the chip and above `Chat about this`. The chip ` ☐ Green #29`, a five-row question in the `│` gutter ending in `.`, two options with two-row descriptions, `3. Type something.`, `4. Chat about this`, the footer, then a task checklist. Every letter of the transcript, the chip label, the question, the option labels and descriptions and the checklist items was replaced by neutral words of the same width; every escape, glyph, digit, space, `│` and rule is kept, and no `?` was added. `Type something.`, `Chat about this`, the footer and the checklist's count rows are as captured. Lifts a `select` card. Labelled `dialog` |
| `claude--v2304-ask-no-question-mark-plain--w135.txt` | **Derived** from a plain `claude` 2.1.304 capture (lab, 135 columns, escapes kept, line endings LF): the transcript above the dialog's rule, the lab prompts included, replaced by neutral words of the same width. The dialog is as captured: ` ☐ Ship it`, `The release branch has passed every check. Pick how to proceed with the merge.`, `Merge now (Recommended)`, `Hold the merge`, `3. Type something.`, `4. Chat about this` and the footer. Lifts a `select` card. Labelled `dialog` |
| `claude--v2304-ask-chip-question-mark.txt` | Plain `claude` (`--safe-mode --setting-sources ""`) at 120 columns, read through `readPane` and trimmed to the prompt bubble and the dialog: the chip ` ☐ Deploy?` ends in `?` while the question row `The staging build passed every check. Pick how to proceed with the rollout.` ends in `.`. `singleSelectChipUnderRule` anchors on the `☐` chip under the top rule and `questionUnderChip` reads only the rows below that chip, so the question is the row under the chip and never `☐ Deploy?`. Labelled `dialog` |
| `claude--v2304-ask-two-paragraph--w80.txt` | Plain `claude` (`--safe-mode --setting-sources ""`) at 80 columns, trimmed to the prompt bubble and the dialog: ` ☐ Release`, a two-paragraph question across seven `│` gutter rows (paragraph 1 carries `https://ci.example.test/runs/42?tab=checks`, a bare `│` row separates the paragraphs, and paragraph 2 ends in `?`), pointer on `1. Production`. `questionUnderChip` joins all non-empty rows below `☐ Release` so the first row is neither dropped at `MAX_QUESTION_ROWS = 6` nor leaked into `model.subject`, and the bare `│` row does not insert a double space. Labelled `dialog` |
| `claude--v2312-draft-upload-path--w100.txt` | Claude Code 2.1.312 in tmux at 100 columns (lab 2026-10-30, after the field case of 2026-10-29): one bracketed paste of a two-paragraph message whose first paragraph ends with a Collie upload path (`/uploads/w7C_pF-mvtrpn7j-e4f81595.png`, an existing file). 2.1.312 keeps the path as TEXT on a row of its own after the space and drops the blank line; 2.1.305 attached it as `[Image #1]`. The box reads as a draft of all four rows joined, and `boxMatches` takes this literal form beside the image form (`WholePaste.literal`). A path that is the whole paste still becomes `[Image #1]` on 2.1.312. Labelled `draft` |
| `claude--v2312-weekly-limit-row--w120.txt` | Claude Code 2.1.312 in tmux at 120 columns (live check 2026-10-30, release 1.25.0, a scratch bridge's watch read, plain text): a fresh pane on Haiku with an empty box, the footer `⏸ manual mode on · ? for shortcuts`, and under it the usage row `You've used 75% of your weekly limit · resets Nov 4, 2am (…) · /usage-credits to keep using Claude Code`. Claude Code drops the row once the box holds two rows, so the rows under the box went from 2 to 1 and a send ended typed_not_submitted (changed). The profile names the row a hint (`idle.volatile.below.hints`), so the Send Protocol leaves it out of that count. The time zone was replaced with `Europe/Lisbon`, same width. Reads idle, no dialog, the composer empty. Labelled `idle` |
| `claude--v2317-survey-context-row--w160.txt` | Claude Code 2.1.317 at 160 columns (issue 705, 2026-11-05), **reconstructed**, not captured: the issue gave the screen as a redacted row-shape table, not text, so this is the 2.1.303 survey screen (`claude--v2303-titled-edge-survey--w160.txt`) with the update row replaced by Claude's right-aligned context field `4% until auto-compact`, the colours of that fixture kept (SGR). Rows: `● How is Claude doing this session? (optional)`, `  1: Bad    2: Fine   3: Good   0: Dismiss`, the field right-aligned on the row under the keys, the titled top edge (`main`), the empty box, one footer row. Without the profile's notice gap `^ +\d{1,3}% until auto(?:-[\w…]*)?$` the Surface read the key row as a dialog and refused every send (`unconfirmed`, then `stale_surface`). Reads idle, modal none, the composer empty, free, and lifts the survey card over a live box. Labelled `idle` |
| `claude--v2317-survey-context-row-plain--w160.txt` | The same screen with every SGR byte stripped, as herdr-core hands it out (`readIsUnstyled` holds). Same reading, same label. Labelled `idle` |
| `claude--v2317-verbose-tokens-notice-idle--w154.txt` | Claude Code 2.1.317 at 154 columns with `verbose` on (field case of 2026-11-03, PR 668): built from the PR's synthetic screen, plain text, the statusline words neutral. A `Brewed for` row, the right-aligned `[-]` mark, a `✦ Heads up · ` notice with its key row `  1: Learn more   2: Knew this already   0: Dismiss`, then the session's token count `230267 tokens` right-aligned on a row of its own, the empty box and two footer rows. Without the profile's notice gap `^ +\d+ tokens$` the Surface read the key row as a dialog and refused every send. Reads idle, modal none, the composer empty, free. Labelled `idle` |
| `claude--v2317-next-steps-suggestions-empty-box--w100.txt` | Claude Code 2.1.317 at 100 columns with the `next-steps` plugin (discussion 659, 2026-11-03, SGR kept): after a finished turn the plugin draws `next:` and three numbered prompts plus `0: dismiss` above the box, and puts the top suggestion into the empty box as dim ghost text. Claude Code draws its cursor as one reverse-video cell on the ghost's first letter (`ESC[7m` + `A`, then `ESC[0m ESC[2m` + the dim rest). The `next:` block reads `modal: none`. The reverse-video cell is neither dim nor ghost-coloured, so before the cursor rule in `readPlaceholder` (`holeEvery`) the hole counted as typed text and the box read `composer: draft`. Reads idle, the composer empty, free. Labelled `idle` |
| `claude--v2317-next-steps-suggestions-one-line-draft--w100.txt` | The same screen with the person's one-line draft `also add a docstring` in the box: typed text in the default ink, the cursor a reverse-video blank after it. The `next:` rows stay above the box. Reads a draft of `also add a docstring`, not a placeholder (typed cells are not dim). Labelled `draft` |
| `claude--v2317-next-steps-suggestions-dismissed--w100.txt` | The same pane after `0` dismissed the suggestions: the `next:` block and its `[-]` mark are gone, and the box still holds the dim ghost suggestion with the cursor on its first letter. Reads idle, the composer empty, free. Labelled `idle` |
| `claude--v2304-select-preview-cjk.txt` | Plain `claude` (`--safe-mode --setting-sources ""`) at 120 columns, trimmed to the prompt bubble and the dialog: single-question preview AskUserQuestion (` ☐ デザイン`, `どのウィジェットのデザインにしますか？`), pointer on `1. カード型`, options `2. コンパクト` and `3. ミニマル` left of the boxed preview at display column 34. `splitAtDisplayColumn` splits by terminal display width so double-width CJK option labels do not shift the cut into the preview box's left border. Labelled `dialog` |
| `claude--v2304-select-preview-cjk-moved.txt` | The same live pane after sending one `Down` key (`herdr pane send-keys <pane> Down`): pointer moved onto `2. コンパクト`, right-hand preview updated to option 2's compact box. Labelled `dialog` |

## The survey's transcript question, 2.1.306 (captured 2026-10-21, 153 columns, Herdr)

After a key on the rating survey (`● How is Claude doing this session? (optional)`) Claude Code 2.1.306
asks a second question over the same live box: `● Can Anthropic look at your session transcript to help
us improve Claude Code?`, a `Learn more:` row with the docs link, and the keys `y: Yes    n: No     d:
Don't ask again`. The 2.1.306 bundle reads them through the same hook as the rating survey's digits: a
key acts only when the box's whole value is that letter, lowercased first. Read with `herdr pane read
<pane> --source visible --format ansi` from a live session, CRLF line ends and escapes kept, cut to the
last 16 rows. The git branch in the statusline is replaced by `fix/transcript-survey-probe-01*` of the
same width; every other row is as captured. The field case: every phone send to the pane was refused
`unconfirmed` (`modal: "unreadable"`) until the question was answered by hand.

| Fixture | State / what's in it |
|---|---|
| `claude--v2306-transcript-survey--w153.txt` | The transcript question over an empty box, a blank row between; under the box the statusline, `✔ Update installed · Restart to apply` and `new task? /clear to save 289.5k tokens`. Reads `idle`, `none`, `empty` and lifts a card with Yes, No and Don't ask again (`letters` head in claude.json). Labelled `idle` |

## The slash list under pi's and omp's box (captured 2026-10-17, pi 1.3.0, pi 0.87.1, omp 18.6.1, isolated Herdr)

Read through a scratch bridge's `GET /api/pane/:id` (ANSI kept, CRLF rows) from an isolated Herdr
session with its own config, one pane per harness, no model key. Each harness ran with a scratch
home, so the welcome rows show no model. The user name in paths is replaced with `/home/demo/user`;
the omp captures needed no change. The pane was 120 or 80 columns wide (`--w120`, `--w80`, read from
the rule).

pi draws the list under its bottom rule without the slash (`→ model`, then two-space entries and a
`(1/N)` count row), and its folder and stats rows under the list. omp draws it under its open box
(`╰─ /model`) with an icon column (`❯ ⬢  model`), wrapped descriptions at 80 columns and a scrollbar
column, and nothing after it. Until 1.22.5 neither profile named that list. On pi the pointer row and
the slash query read as a strong cue; on omp the list pushed the box out of the frame's reach. The
Surface read `unreadable`, and the phone's Model shortcut stopped at `typed_not_submitted (modal_cue)`.
Both profiles now name the list (`idle.volatile.below.commandList` with `lead: "/"` and
`sides: ["under"]`, and pi's `footer`), so a list that points at the typed command is its own typeahead.

The same reading moves three older omp captures, whose list points at the typed command, from
`dialog` to `popup`: `omp--slash-palette--filtered.txt` (`/new`), `omp--v18-8-slash-palette.txt` and
`omp--v18-8-slash-palette-w48.txt` (`/resume`). Enter on them runs that command, the send commit 9acc1502 let
through.

| Fixture | State / what's in it |
|---|---|
| `pi--v130-slash-model-list--w120.txt`, `--w80.txt` | pi 1.3.0, the box holds `/model`, under it `→ model` and `scoped-models`, then the folder and stats rows. Labelled `popup` |
| `pi--v130-slash-settings-list--w120.txt`, `--w80.txt` | The box holds `/settings`, one entry `→ settings`. Labelled `popup` |
| `pi--v130-slash-mod-partial--w120.txt` | The box holds `/mod`, the pointer on `model`: the list points at another command. Labelled `popup` since issue 638 (pi's `leadOpens`, see the pi fuzzy list section below); `dialog` before |
| `pi--v130-model-selector-empty--w120.txt` | The selector `/model` opens, drawn between the box's two rules: `Only showing models from configured providers`, a `>` search row, `No matching models` and the key hints. Labelled `dialog` |
| `pi--v130-settings-screen--w120.txt` | The settings screen `/settings` opens, in the box's place. Labelled `dialog` |
| `pi--v0871-slash-model-list--w120.txt`, `--w80.txt` | pi 0.87.1, the same `/model` list on a pane that is not full. Labelled `popup` |
| `pi--v0871-slash-settings-list--w120.txt`, `--w80.txt` | pi 0.87.1, the `/settings` list. Labelled `popup` |
| `pi--v0871-model-selector-empty--w120.txt` | pi 0.87.1, the selector `/model` opens. Labelled `dialog` |
| `omp--v18-6-slash-model-list--w120.txt`, `--w80.txt` | omp 18.6.1, the box holds `/model`, under it ten entries from `❯ ⬢  model` to `↻  loop`, a scrollbar column; at 80 columns the descriptions wrap. Labelled `popup` |
| `omp--v18-6-slash-settings-list--w120.txt`, `--w80.txt` | The box holds `/settings`, its list pointing at `settings`. Labelled `popup` |
| `omp--v18-6-slash-mod-partial--w120.txt` | The box holds `/mod`, the pointer on `model`. Labelled `popup` since 1.24.1 (omp's `leadOpens`, see the omp fuzzy list section below); `dialog` before |
| `omp--v18-6-model-selector-empty--w120.txt` | The Models picker `/model` opens, a full-screen box with providers and models. Labelled `dialog` |
| `omp--v18-6-settings-screen--w120.txt` | The settings screen `/settings` opens. Labelled `dialog` |

## omp 18.11 box composer (captured 2026-10-18, oh-my-pi `omp` v18.11.3, scratch tmux, issue 497)

Read with `tmux capture-pane -p -e` from a scratch tmux server on its own socket. omp ran stock
(`--no-extensions`) from a scratch install, with a scratch home, the box composer
(`composer.shape: box`, the shape the issue's reporter uses) and either the `nerd` symbol preset
(`nerd` in the name) or the default `unicode` preset. The project folder is `/tmp/c497/project`, so
no user name is in them. The width is in the name (`--w130`, `--w80`). The four running captures took
one model turn (a cheap model through OpenRouter, a bash call to `sleep 85`).

What they show, by the issue's parts. The box draws its right border on every draft row, and a
wrapped row leaves fewer than eight spaces before it, so the draft read `│` and `─╯` as text (part 1);
the prompt and continuation patterns now leave one trailing border out. The image chip is `🖼 #1`
under `unicode` and U+F03E `#1` under `nerd` (part 2), and the paste chip U+F15C under `nerd`. The
slash list's pointer is U+F054 under `nerd` (part 3). A skill is listed as `skill:<name>`: `/wrap-up`
puts the pointer on `skill:wrap-up`, while `/ship` with a command `ship` and a skill `ship` lists
only the command (part 4, `commandList.namespaces`). The working row names the tool's intent with a
Nerd Font glyph, so the box's top edge (`╭── ⠋ 13s …`, `1m` past a minute) is the running sign
(part 7). The word completion paints `ed` after `please push` in the titanium theme's `dim`
(`#6b7280`), which `idle.inlineHint` names (part 6).

| Fixture | State / what's in it |
|---|---|
| `omp--v18-11-nerd-box-wrapped--w130.txt`, `--w80.txt` | A 202-character line wrapped over two or three box rows. Labelled `draft` |
| `omp--v18-11-nerd-box-two-lines--w130.txt`, `--w80.txt` | A two-line draft, one `│` row and the `╰─` row. Labelled `draft` |
| `omp--v18-11-nerd-box-path-text--w130.txt`, `--w80.txt` | An upload path inside a message, wrapped so a row fills the box to two spaces before `│`. Labelled `draft` |
| `omp--v18-11-nerd-image-chip--w130.txt`, `--w80.txt` | A pasted upload path alone: omp draws its image card over the box and the chip U+F03E `#1` in it. Labelled `draft` |
| `omp--v18-11-image-chip--w130.txt` | The same with the `unicode` preset: `🖼 #1`. Labelled `draft` |
| `omp--v18-11-nerd-slash-model--w130.txt`, `--w80.txt` | The box holds `/model`, ten entries under it, the pointer U+F054 on `model`. Labelled `popup` |
| `omp--v18-11-nerd-skill-pointed--w130.txt`, `--w80.txt` | The box holds `/wrap-up`, one entry `skill:wrap-up` under the pointer. Labelled `popup` |
| `omp--v18-11-skill-pointed--w130.txt` | The same with the `unicode` preset: `❯ ✦ skill:wrap-up`. Labelled `popup` |
| `omp--v18-11-nerd-skill-and-command--w130.txt` | A command `ship` (a file in `commands/`) and a skill `ship`: `/ship` lists the command only, the pointer on it. Labelled `popup` |
| `omp--v18-11-nerd-skill-long-form--w130.txt` | The box holds `/skill:ship`, the pointer on `skill:ship`. Labelled `popup` |
| `omp--v18-11-nerd-running-tool--w130.txt`, `--w80.txt` | A bash call runs: the working row reads `󱊷 Working…` at 11 s, then `󱊷 Running sleep and echo command` at 13 s; the top edge reads `╭── ⠸ 11s …`. Labelled `running` |
| `omp--v18-11-nerd-running-tool-minute--w130.txt`, `--w80.txt` | The same turn past a minute: the top edge reads `⠋ 1m`. Labelled `running` |
| `omp--v18-11-nerd-ghost-word--w130.txt`, `--w80.txt` | The box holds `please push` with the ghost `ed` after it. Labelled `draft` |
| `omp--v18-11-ghost-word--w130.txt` | The same with the `unicode` preset. Labelled `draft` |

## omp 18.12 band composer, nerd preset (captured 2026-10-18, oh-my-pi `omp` v18.12.1, scratch tmux, issue 505)

Read with `tmux capture-pane -p -e` from a scratch tmux server on its own socket. omp ran stock
(`--no-extensions`) under `env -i` with a scratch `HOME`, in a fresh `git init` sandbox at
`/tmp/collie-band/project`, with `PI_CODING_AGENT_DIR` on a scratch folder whose `config.yml` set only
`setupVersion`, `composer.shape: band` (omp's default shape) and the `nerd` symbol preset, or no preset for the
`unicode` control. The running captures took one model turn (`anthropic/claude-haiku-4-5`, a bash call to
`sleep 75`). The width is in the name (`--w130`, `--w80`). No home path, host or account appears.

The band draws the status line as the composer's top row, with no `╭──` edge, and the prompt row `╰─` under it.
Under the `unicode` preset that row is ` π > … ▶─4%───…200K─`, which the profile's top pattern already read.
Under the `nerd` preset it opens on the powerline cap U+E0B6 and the pi glyph U+F0D57, separates segments with
U+E0B1 and closes them with U+E0B0 before the context meter, so no `π` and no `▶`: the frame was never found and
every send was refused `unconfirmed` ("Collie cannot read this screen"). A running turn puts the spinner and
its time where the pi glyph sits (`U+E0B6 ⠏ 14s U+E0B1 …`).

| Fixture | State / what's in it |
|---|---|
| `omp--v18-12-nerd-band-idle--w130.txt`, `--w80.txt` | A fresh session, the empty `╰─` row under the band. Labelled `idle` |
| `omp--v18-12-band-idle--w130.txt` | The same with the `unicode` preset, the shape the profile already read. Labelled `idle` |
| `omp--v18-12-nerd-band-draft--w130.txt`, `--w80.txt` | The box holds `please check the build`. Labelled `draft` |
| `omp--v18-12-nerd-band-two-lines--w130.txt`, `--w80.txt` | A two-line draft, the second line `and report back` with omp's ghost `end` after it. Labelled `draft` |
| `omp--v18-12-nerd-band-wrapped--w130.txt`, `--w80.txt` | A 169-character line wrapped over two or three rows. Labelled `draft` |
| `omp--v18-12-nerd-band-running--w130.txt`, `--w80.txt` | A bash call runs: the band reads `⠋ 14s` where the pi glyph sits. Labelled `running` |
| `omp--v18-12-nerd-band-running-minute--w130.txt` | The same turn past a minute: `⠼ 1m`. Labelled `running` |
| `omp--v18-12-nerd-band-done--w130.txt`, `--w80.txt` | The turn ended (`Done.`), the empty box under the band: the follow-up send's screen. Labelled `idle` |

## omp 18.11.1 band, any status line style (captured 2026-10-19, oh-my-pi `omp` v18.11.1, scratch Herdr pane, issue 505)

Read with `herdr pane read <id> --source recent --format ansi` from a scratch Herdr tab, 120 columns, CRLF
normalised to LF. omp ran stock (`--no-extensions`) under `env -i` from an isolated npm prefix, with a scratch
`HOME` and `PI_CODING_AGENT_DIR` whose `config.yml` set `setupVersion: 2`, `startup.checkUpdate: false` and the
style in the name. The project folder is a fresh `git init` at `/tmp/omp-18-11/project`. No model is set up,
so the band reads `no-model`. No home path, host or account appears.

The composer is omp's default `band`. The stock row (`nerd` preset, `powerline-thin` separator) closes its
segments with U+E0B0 before the `─` run, which the profile already read. `statusLine.transparent: true` drops
the caps: no U+E0B6 in front and no U+E0B0 before the `─` run, the shape the issue's row shows. The `slash`
separator draws U+E0BB and no closer. The `minimal` preset has no pi glyph and opens on the folder icon. The
`ascii` preset writes ` pi > … >---`. Before this fix only the stock row was read as the top edge.

| Fixture | State / what's in it |
|---|---|
| `omp--v18.11.1-powerline-idle--w120.txt` | Stock band, empty `╰─` row. Labelled `idle` |
| `omp--v18.11.1-powerline-draft--w120.txt` | Stock band, the box holds `please check the build` with the ghost `ing`. Labelled `draft` |
| `omp--v18.11.1-powerline-transparent-idle--w120.txt` | `statusLine.transparent: true`, empty box. Labelled `idle` |
| `omp--v18.11.1-powerline-transparent-draft--w120.txt` | The same with `please check the build` and the ghost `ing`. Labelled `draft` |
| `omp--v18.11.1-slash-idle--w120.txt` | `statusLine.separator: slash`, empty box. Labelled `idle` |
| `omp--v18.11.1-minimal-idle--w120.txt` | `statusLine.preset: minimal`, empty box. Labelled `idle` |
| `omp--v18.11.1-ascii-idle--w120.txt` | `symbolPreset: ascii`, empty box. Labelled `idle` |

## omp 18.12.2 `/goal` in a goal turn (captured 2026-10-22, real OMP, private Herdr 0.9.5, PR 577)

The screens of a real OMP 18.12.2 (`omp --version` reads `omp/18.12.2`) while a goal turn streams, taken
as Collie sends: the probe `⌁`, Backspace, the command text, then Enter, with a read between each step.
They are the evidence behind `keys.commandsRunInTurn` in `omp.json`, and the screens
`bridge/surface/protocol.test.ts` ("OMP 18.12.2 `/goal` in a goal turn, replayed from the real capture")
and `command-list.test.ts` read.

How they were made: a private Herdr 0.9.5 server (its own `HOME`, XDG folders and socket), one pane of
119 columns by 40 rows (a read keeps the rows down to the last one that holds text, 20 to 34 of them). OMP ran stock
(`--no-lsp --no-title`) from the installed binary with a scratch `HOME`, so no user credential or
setting was used, and a config that held `goal.enabled`, `setupVersion: 2` and `startup.checkUpdate: false`.
The model was `lab/slow`, a local OpenAI-compatible endpoint that streams one word a second and calls no
model; it received one request. The goal was `/goal Lab objective: keep streaming ticks`, set before the
first screen. Every file is `herdr pane read <pane> --source visible --format ansi --raw`, escapes and
CRLF line ends kept, no row cut or changed. The only path on a screen is the lab folder, shown in the
status line as `collie-goal-capture-lab/work`. No user, host, key or token is in any file.

| Fixture | State / what's in it |
|---|---|
| `omp--v18-12-2-goal-turn-running--w119.txt` | Before `/goal pause`: the goal's first ticks streaming, `⎋ Working…`, the status line `⠙ 11s … 🎯 Goal 0 …`, an empty `╰─` box. The screen S0 reads. Labelled `running` |
| `omp--v18-12-2-goal-turn-running-probe--w119.txt` | The probe `⌁` in the box. Labelled `draft` |
| `omp--v18-12-2-goal-pause-typed--w119.txt` | The probe cleared and `/goal pause` typed: `╰─ /goal pause`, and under it the list of the command's arguments, one row `❯ pause   Pause the current goal`. Labelled `popup` |
| `omp--v18-12-2-goal-pause-result--w119.txt` | 0.4 s after Enter: ` Goal mode paused.` over `⎋ Working…`, the status segment `⏸ Goal 0`, the stream still going. Labelled `running` |
| `omp--v18-12-2-goal-pause-result-later--w119.txt` | 3 s after Enter: the stream has gone on (`tick 17`), `Goal mode paused.` is still the last status row. Labelled `running` |
| `omp--v18-12-2-goal-resume-before--w119.txt` | Before `/goal resume`: paused, `⏸ Goal`, the box empty. Labelled `running` |
| `omp--v18-12-2-goal-resume-probe--w119.txt` | The probe in the box, paused. Labelled `draft` |
| `omp--v18-12-2-goal-resume-typed--w119.txt` | `/goal resume` typed, the argument list's row `❯ resume   Resume a paused goal`. Labelled `popup` |
| `omp--v18-12-2-goal-resume-result--w119.txt` | After Enter: ` Goal mode resumed.`, the segment back to `🎯 Goal 0`, the stream going. Labelled `running` |
| `omp--v18-12-2-goal-bare-before--w119.txt` | Before a bare `/goal`: resumed, `🎯 Goal`, the box empty. Labelled `running` |
| `omp--v18-12-2-goal-bare-probe--w119.txt` | The probe in the box. Labelled `draft` |
| `omp--v18-12-2-goal-bare-typed--w119.txt` | `/goal` typed: ten command rows under the box, the pointer on `🎯 goal   Goal: active (Lab objective: keep streaming ticks)`. Labelled `popup` |
| `omp--v18-12-2-goal-bare-menu--w119.txt` | After Enter: the goal menu, a rounded box `Goal: Lab objective: keep streaming ticks (active)` with `❯ Show details`, `Adjust budget…`, `Pause`, `Drop` and `↑/↓ navigate  ⏎ select  ⎋ cancel`, the stream's last rows above it. It owns the keyboard. Labelled `dialog` |

Each send's step after the probe (Backspace) read the same screen as the one before it, so that read
has no file of its own. The Escape that closed the menu was the lab's own and is not in a file.

What the screens show. Enter pressed during the goal turn ran the command at once and never queued or
steered it: no `Steering` or `After yield` row came up, and the status line changed with the command.
OMP's own words are `Goal mode paused.` and `Goal mode resumed.`. A `/goal pause` or `/goal resume` typed
into the box brings up the list of that command's arguments under the box, with the pointer on the
argument typed (`commandList.argumentList`, `command-list.ts`).

## omp 18.12.6 tool-approval panel (captured 2026-10-25, real omp, rig pane, issue batch 1.24.1)

Two screens of a real omp 18.12.6 (`omp --version`) with its tool-approval panel up for a `bash` call
(`echo gang-test`), under a Collie rig bridge (port 18703, `approval` mode, model `anthropic/claude-haiku-4.5`
on OpenRouter, a scratch `HOME` and project folder under `~/.cache/collie-lab/`). Each is the rig's plain
pane read, 120 columns, copied unchanged: the rig's read carries no SGR, so these two files hold no escape
sequences (every other omp approval capture here does). The reader looks at text only, the pointer is the
`❯` glyph, so the missing paint costs nothing. No user, host, key or token appears; the one path on a
screen is the lab's own, cut to `…ng/04-dialogs/state/harness/omp/project` by omp.

The panel is a new layout (the pi-tui overlay panel): no blank spacer rows, the choices under the body, a
third row `Approve bash for this session`, a divider over a new footer (`↑/↓ choose · ⏎ select ·
Ctrl+⏎/Ctrl+Q approve · ⎋ deny · Ctrl+O details · type to deny and steer`), and the composer's band (the
status row and the empty `╰─`) still drawn under the box. Enter approves, Escape denies and Down then Enter
approves for the session; all three were proved by raw keys in the lab. Before the reader of
`web/src/lib/harness/omp/approval.ts` learned this shape the Surface said `modal: unreadable` on it and
every send was refused `unconfirmed`.

| Fixture | State / what's in it |
|---|---|
| `omp--v18-12-6-approval-bash--w120.txt` | A fresh session in its first turn: the `What's New` banner, the user line, the model's short reasoning, the finished `$ echo gang-test` tool box, and the panel with the pointer on `Approve`. Labelled `dialog`, lifts as `Approve`, `Approve bash for this session`, `Deny` |
| `omp--v18-12-6-approval-bash-later--w120.txt` | The same panel 18 s into the turn, taken after a refused `Type here` tap: the reasoning's tail above a boxed tool call, the `⎋ Run echo gang-test` row with omp's title tag to its right, and the panel with the pointer still on `Approve`. Labelled `dialog` |

No capture holds the pointer on another row, so the moved states in the tests are the capture with the `❯`
moved (`bridge/surface/ask.test.ts`) or drawn the way the source lays the rows out (`approval.test.ts`).

## omp skill chip and pasted image chip (captured 2026-10-25, real omp 18.6.1 and 18.12.6, rig pane)

Plain pane reads from the same Collie rig as the approval panel above (no SGR, 120 columns), cut to whole
rows. omp rewrites a box that holds `/skill:<name> <arg>` into a chip, `✦ <name> <arg>`, as soon as a space
follows the name; a skill with no argument stays as typed. Before the profile's `collapse.pattern` knew the
chip every skill with an argument ended `typed_not_submitted / mismatch`, on both versions. A pasted image
path becomes a chip too, `🖼 #N` (U+1F5BC) on 18.6.1 and `📷 #N` (U+1F4F7) on 18.12.6; only the first matched.

| Fixture | State / what's in it |
|---|---|
| `omp--v18-6-skill-chip--w120.txt` | omp 18.6.1, cut to its last two rows: the band (`π > ◒ Haiku 4.5 > 🗺 Plan ⏸ > … > $0.05 ▶──6%─…`) and the prompt row `╰─ ✦ darius-work-plan reply with the single word OK and call no tools`. Typed text was `/skill:darius-work-plan reply with the single word OK and call no tools`. Labelled `draft` |
| `omp--v18-12-6-skill-chip--w120.txt` | The same on omp 18.12.6, cut to its last two rows: the band with no cost segment and the same chip row. The rows above held a 402 banner of the run, left out. Labelled `draft` |
| `omp--v18-12-6-image-chip--w120.txt` | omp 18.12.6 after a bracketed paste of one image path: the title tag `🎨 COLOR: …` at the right, omp's image card `╭── 📷 #1 ───╮` with its `200x200` footer, the band, and the prompt row `╰─ 📷 #1`. CRLF normalised to LF. Labelled `draft` |

## Hermes corpus (captured 2026-10-16, Hermes Agent v0.22.2 classic CLI, Herdr 0.9.1, sandbox pane)

`hermes--*.txt` come from one disposable Herdr pane running the installed `hermes --cli` with a
scratch `HERMES_HOME` and a local zero-inference model endpoint that answers a keyword with a
scripted tool call (`clarify`, or a `terminal` call that Hermes flags as dangerous). The panels are
Hermes's own rendering of those calls; no provider was called. Read through a second Collie bridge
on loopback (`GET /api/pane/:id?lines=40`, `scripts/capture-fixture.sh`), so the bytes are what the
phone reads: SGR kept, CRLF as Herdr returns it. Herdr named the pane `agent: hermes`. The pane was
120 columns; the `-w60` files ran under `stty cols 60`, below the 64-column line where Hermes drops
the spinner row and the rule under the input. Six files began inside Hermes's startup banner, whose
last rows name the scratch path and session id; those rows were cut off the top, which is what a
smaller `lines=` read returns. Nothing else was changed. The Ink TUI (`hermes --tui`) is not in
this corpus. Recipes: [`hermes/CLARIFY_NOTES.md`](../../lib/harness/hermes/CLARIFY_NOTES.md) and
[`hermes/APPROVAL_NOTES.md`](../../lib/harness/hermes/APPROVAL_NOTES.md).

| Fixture | State | Reads as |
| --- | --- | --- |
| `hermes--idle` | Idle input, italic placeholder, status bar above the rules | composer, no draft |
| `hermes--idle-w60` | The same at 60 columns: no rule under the input | composer, no draft |
| `hermes--draft` | `CLARIFY-OPEN` typed, not sent | composer, draft read back |
| `hermes--draft-w60` | `CLARIFY-ONE` typed at 60 columns | composer, draft read back |
| `hermes--draft-wrapped` | One long line wrapped onto a second row | composer, rows joined |
| `hermes--draft-multiline` | Three lines typed with raw newlines, none submitted | composer, newlines kept |
| `hermes--draft-six-lines` | Six lines typed in one write: no paste placeholder | composer, all six read back |
| `hermes--running` | A turn streaming, `☤ ❯` and the busy placeholder | composer, turn running (a send is held) |
| `hermes--done` | The turn finished after a clarify answer | composer |
| `hermes--slash-popup` | `/mo` typed, grey auto-suggestion `a`, completion menu under the input | composer, draft `/mo` |
| `hermes--model-picker` | `/model`, the model list; status slot blank, input still idle | picker, Ctrl+C card |
| `hermes--palette` | Ctrl+P palette; status slot blank, input still idle | picker, Ctrl+C card |
| `hermes--tui-idle-hint` | Ink TUI (`hermes --tui`), issue 549, a fresh session: status row ` ─ 就緒 │ … ─ ~/workspace` one column in, ` ❯ 有什麼想問的？…` under it, no rule rows. From NCheuk's plain-text capture of 2026-11-04 (no SGR); the two transcript rows above are invented and the rows are padded to one width | composer, hint read as an empty box, free |
| `hermes--tui-idle-title` | The same once the session has a title: the status row ends in the title and ` ❯` is bare (Ink shows no hint after the first turn) | composer, empty, free |
| `hermes--tui-idle-en` | The English idle screen of the issue body (MigueMercedes, Hermes 0.22.2): ` ─ ready │ …` over ` ❯ Try "explain this codebase"`; the shell row above is the capture's | composer, hint read as an empty box, free |
| `hermes--tui-draft` | A one-line draft ` ❯ testing idle with draft` under the status row, no title (NCheuk, 2026-11-04) | composer, draft read back |
| `hermes--tui-draft-title` | The same with a titled status row | composer, draft read back |
| `hermes--tui-busy` | A turn running: ` ─ (⊙_⊙) formulating…   · 13m 32s │ …` over ` ❯ Ctrl+C 中斷…`. NCheuk's capture of 2026-11-03 (issue 549 and PR 661): plain text, 215 columns, transcript rows invented | composer, turn running, the busy hint no draft (a send is held) |
| `hermes--tui-busy-echo` | The same with an echoed ` ❯ some earlier echoed command` row in the transcript above | same read: the lowest box wins |
| `hermes--tui-busy-fresh` | A turn running in a fresh session, ` ─ ヽ(>∀<☆)☆ deliberating…  · 0s │ …` (NCheuk, 2026-11-04) | composer, turn running |
| `hermes--tui-busy-title` | The same with a titled status row | composer, turn running |
| `hermes--exited` | The shell after `/exit` | no input, no card |
| `hermes--v0225-title-idle` | Hermes 0.22.5, issue 657: the session title sits in the top rule, `── Session Title ─`, over the `❯` row and a 120-cell bottom rule. Three rows only, from the reporter's report; the styling, the placeholder row and the bottom rule's width (Hermes draws it across the pane) come from `hermes--idle`, and the rows start in column 0 (the report's one-space indent is Markdown, and a leading space fails the column-0 anchors). Not a `herdr pane read` of ours | composer, no draft, free |
| `hermes--clarify-choices` | One question, three choices and Other, `❯` on 1, countdown `(3547s)` | digits 1 to 4 |
| `hermes--clarify-choices-moved` | The same after Down, `❯` on 2 | digits 1 to 4 |
| `hermes--clarify-choices-w60` | The same at 60 columns, prompt `?` | digits 1 to 4 |
| `hermes--clarify-four` | Four choices and Other | digits 1 to 5 |
| `hermes--clarify-long` | A question and a choice that wrap inside the panel | digits 1 to 3 |
| `hermes--clarify-two` | Two questions, the first active, the second pending | digits for the first |
| `hermes--clarify-two-second` | The first locked as `Green`, the second active | digits for the second |
| `hermes--clarify-multi` | A multi-select question, nothing toggled | raw, Keys pad, no card |
| `hermes--clarify-multi-toggled` | The same after `2` toggled `Tests` | raw, Keys pad, no card |
| `hermes--clarify-other` | After `4`: `Other (type below)`, prompt `✎ ❯` | composer: a send answers the question |
| `hermes--clarify-other-draft` | `CockroachDB 23.2` typed as the answer, not sent | composer, draft read back |
| `hermes--clarify-other-w60` | The typed-answer screen at 60 columns, prompt `✎` | composer |
| `hermes--clarify-other-draft-w60` | `Firebird` typed at 60 columns | composer, draft read back |
| `hermes--clarify-open` | A question with no choices: typed answer from the start | composer |
| `hermes--approval` | `rm -rf` on a scratch path, four choices, `❯` on Allow once | Allow once, Deny |
| `hermes--approval-moved` | The same after Down, `❯` on Allow for this session | Allow once, Deny |
| `hermes--approval-w60` | The same at 60 columns, prompt `⚠` | Allow once, Deny |
| `hermes--approval-long` | A 120-character command, `5. Show full command` | Allow once, Show full command, Deny |
| `hermes--approval-long-full` | After `5`: row 5 gone, `❯` on Deny | Allow once, Deny |

## Steer and queue mid-turn (captured 2026-10-23, M69 spec 01, pi 1.3.0, OMP 18.6.1, Codex 0.164.0, scratch tmux, 120 columns)

Real screens of three harnesses while a slow turn runs (a bash call, `for i in $(seq 1 40); do echo $i; sleep 1; done`). A line,
`also say hello at the end`, was typed into the box and sent with the harness's steer key (Enter on all three), and in a second run
with its queue key (pi Alt+Enter, OMP Ctrl+Q, Codex Tab). Each run has five captures: `typed` (the line in the box, no key pressed),
`after-now` (read straight after the key, about 0.1 s), `after` (2 s later) and `done` (the turn ended and the line was answered).
Taken with `tmux capture-pane -p -e` in a private tmux server (`tmux -L`), isolated `HOME`, no Herdr; the lab's folder was replaced with
`/home/demo/sandbox/collie-labs/steerqueue`, a path of the same length. Findings table: `experiments/harnesses/steer-queue-2026-10-23.md`.

The `<h>` is `pi--v130`, `omp--v18-6` or `codex--v0164`; every name ends in `--w120.txt`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `<h>-steer-typed` | Turn running, the line in the box | pi `── ⠙ Working ──` rule, OMP spinner and seconds in the status bar, Codex `tab to queue message` hint |
| `<h>-steer-after-now` | Enter pressed, read at once | pi: box empty, no row yet. OMP: box still holds the line. Codex: `Messages to be submitted after next tool call` over `↳ <line>` |
| `<h>-steer-after` | 2 s after Enter | pi `Steering: <line>` row. OMP: the line stands in the transcript and the tool box says `Backgrounded early to handle an incoming message`. Codex: the line stands in the transcript as `› <line>`, no `↳` row |
| `<h>-steer-done` | Turn ended | The agent answered the line after the tool call (pi, Codex) or after the backgrounded job (OMP). Idle |
| `<h>-queue-typed` | Turn running, the line in the box | As the steer-typed capture |
| `<h>-queue-after-now` | Queue key pressed, read at once | pi: box empty, no row yet. OMP: box still holds the line. Codex: `Queued follow-up inputs` over `↳ <line>` |
| `<h>-queue-after` | 2 s after the key | pi `Follow-up: <line>`. OMP `After yield · 1`, `1. <line>`. Codex `Queued follow-up inputs`, `↳ <line>`, `shift+← edit last queued message` |
| `<h>-queue-done` | Turn ended | The agent finished the first task, then ran the line as a second turn. Idle |

## Steer witness gaps from the live rerun (captured 2026-10-23, pi 1.3.0, OMP 18.6.1, Claude Code 2.1.309, scratch tmux, 120 columns)

Real screens, taken after the int/edge-5 live rerun found three receipts or turn states wrong. Taken with `tmux capture-pane -p -e` in
a private tmux server (`tmux -L`), isolated `HOME` or `CLAUDE_CONFIG_DIR`, no hooks, no Herdr. pi and OMP ran on
`openrouter/anthropic/claude-haiku-4.5`, Claude Code on Haiku. The lab's folder was replaced with `/home/demo/sandbox/collie-labs/steer-queue-fix`,
a path of the same length (OMP's shortened `…che/collie-lab/edge5fix-lab` became `…collie-labs/steer-queue-fix`, Claude's
`~/.cache/collie-lab/edge5fix-lab` became `~/sandbox/collie-labs/steerq-fix`).

| Fixture | State | What it shows |
| --- | --- | --- |
| `pi--v130-steer-after-queued--w120.txt` | `running` | A slow bash call runs; `ok` was queued with Alt+Enter, then `say banana` sent with Enter. pi draws `Steering: say banana`, then `Follow-up: ok`, then `↳ Alt+Up to edit all queued messages`: the queued row stands between the Steering row and the hint |
| `omp--v18-6-steer-pending-block--w120.txt` | `running` | OMP streams a long plain-text answer (no tool runs); `say banana` sent with Enter waits for the next step in a block `Steering · 1` / `1. say banana` / `└ Alt+↑ to edit` over the spinner row. The queue draws the same rows and hint under `After yield · 1` (`omp--v18-6-queue-after`): only the header tells them apart. Taken while streaming, not during a tool batch: during a parallel bash batch OMP backgrounded the calls at once and took the line, with no block |
| `omp--v18-6-steer-over-queued--w120.txt` | `running` | OMP writes a long file (the write tool's body streams); `ok` was queued with Ctrl+Q, then `say banana` sent with Enter. Two blocks stack over one hint: `Steering · 1` / `1. say banana`, then `After yield · 1` / `1. ok`, then one `└ Alt+↑ to edit`. Second live pass: the steer witness took the `After yield · 1` header for a wrapped row and the receipt said unknown. The lab folder replaced as above; taken in a second private tmux server |
| `claude--v2-1-309-interrupted--w120.txt` | `idle` | Claude Code 2.1.309 (Haiku, the operator's three-row statusline): a turn read a file with its Read tool, then Escape while it thought. `⎿  Interrupted · What should Claude do instead?` over an empty box; no Stop hook fires. The same screen 2 s and 8 s after the key. Before the first output Escape takes the turn back instead and puts the prompt into the box |
| `claude--v2-1-309-permission-denied--w120.txt` | `idle` | Claude Code 2.1.309: a Bash permission dialog answered `4. No`. `● Bash(…)`, `⎿  Interrupted · What should Claude do instead?`, `✻ Crunched for 2s · done 3:49 PM` over an empty box; no Stop hook fires |
| `claude--v2-1-309-interrupted-fresh-session--w120.txt` | `idle` | Claude Code 2.1.309 under the operator's fullscreen TUI (`"tui": "fullscreen"`), a fresh session (`/clear`): a Bash call (`find /usr /opt -type f \| xargs md5sum \| wc -l`) interrupted with Escape. The short transcript stands at the top, `⎿  Interrupted · What should Claude do instead?` on row 14, then blank rows down to the box on row 35: the stopped row stands outside the six-row band above the box. Second live pass; taken in a second private tmux server, no hooks, isolated `CLAUDE_CONFIG_DIR` |
| `claude--v2-1-309-permission-denied-fresh-session--w120.txt` | `idle` | The same fresh fullscreen session: a Bash permission dialog answered `4. No`. `Ran 1 shell command`, the Interrupted row and `✻ Crunched for 2s` at the top, blank rows, then `◐ medium · /effort` over the box |
| `claude--v2-1-309-stopped-prompt-restored--w120.txt` | `draft` | The same fresh fullscreen session: `Write 700 numbered lines, …` sent, Escape 1.2 s later, before the first token. Claude takes the turn back and puts the prompt into the box; no Interrupted row and no Stop hook. Only Collie's own Stop receipt tells the fold the turn ended |

## The prompt echo over a running turn (captured 2026-10-25, Claude Code 2.1.310, 120 columns, Herdr)

Claude Code echoes each sent prompt in the transcript as `❯ ` and the text, and a long prompt wraps to
rows indented to column 2. The bridge's whole-screen cue read over a found box took that echo for a
pointed list, and with a numbered list in the answer under it for a dialog: a phone send into the
running turn was refused `not_free` and held until the turn ended, where it should have gone in with
Enter for Claude's own queue (`idle.promptEchoes` in claude.json). Taken from a disposable pane in
the harness lab's own Herdr session (collie-rig), read through its scratch bridge's
`GET /api/pane/:id?lines=60`, ANSI kept, CRLF rows, Haiku, the operator's three-row statusline. The
exec row's `/var/home/<user>` is replaced with `/home/demo/user`, a path of the same length; every
other byte is as read. Each screen is the S0 read of a send that a turn running `for i in $(seq 1 40);
do echo $i; sleep 1; done` took.

| Fixture | State / what's in it |
|---|---|
| `claude--v2-1-310-working-echo-numbered--w120.txt` | A three-row echo (`❯ First reply with a numbered list of 6 colors…`, two rows at column 2), the answer's list `1.` to `6.`, the Bash call counting, the spinner over an empty box. Reads `running`, `none`, `empty`; the whole-screen cue read was strong (the send held), now weak (it queues). Labelled `running` |
| `claude--v2-1-310-working-echo-bullets--w120.txt` | The held case with no number near the box: the earlier turns (the numbered one among them) above, then a three-row echo (`❯ First reply with a bullet list of 6 colors…`), a bullet list (`- red - …`), the Bash call and the spinner. The echo alone read as a pointed list of three rows: strong (the send held), now none. Labelled `running` |
| `claude--v2-1-310-working-echo-one-line--w120.txt` | The same pane with a one-row echo (`❯ Run this exact bash command…`): the whole-screen read was already none and the send queued. Labelled `running` |

## A walky talky message queued in a running turn (captured 2026-10-26, Claude Code 2.1.310, 120 columns, Herdr)

Browser leg case 16: a walky talky message sent while a turn streams a numbered list. Claude queues it
and draws it over the box in the echo's shape: `❯ ` and the header line, the body and
`ctrl+enter to send now` at column 2, a blank row, then the box with the faint placeholder
`Press up to edit queued messages`. The framed cue read took those three rows for a pointed list, so
the Surface claimed `unreadable` at S2 and the send ended `unknown(dialog_after_enter)`; the framed read
now leaves out an echo-shaped run too (cues.ts `readCuesFor`). Both are the Send Protocol's own reads of
that send in the rig's scratch bridge, cut to the last 24 rows, ANSI and trailing blanks stripped. They
live in `web/src/fixtures/surface/` and are pinned by `cues.test.ts` and
`bridge/surface/protocol.claude-queued.test.ts` only.

| Fixture | State / what's in it |
|---|---|
| `claude--v2-1-310-walky-turn-empty-box--w120.txt` | S0: the answer's list up to `15.`, the empty box, `⏸ manual mode on · esc to interrupt` under it. Reads `running`, `none`, `empty` |
| `claude--v2-1-310-walky-queued-two-rows--w120.txt` | S2, after Enter: the list up to `18.`, the three-row queued block, a blank row, the box with the placeholder. Reads `running`, `none`, `empty`; it read `unreadable` before |

## Several queued messages, and pickers with no box (captured 2026-10-26, Claude Code 2.1.310, 119 columns, Herdr)

A throwaway Herdr server in its own `XDG_CONFIG_HOME`, a scratch git project under
`~/.cache/collie-lab/claude-queued/`, a copied `CLAUDE_CONFIG_DIR` (credentials without the refresh token,
deleted after the run), `claude --model haiku --permission-mode default --strict-mcp-config`, and
`stty cols 119 rows 40` (the headless pane shows 119 columns). Messages were typed with
`herdr pane send-text`, `ctrl+j` between lines, and Enter, while a turn streamed a numbered list of fruits.
Each file is `herdr pane read --source visible`, cut to the last 24 rows, trailing blanks stripped; no
path is on them.

What 2.1.310 draws: each queued message is its own block, `❯ ` and its first line, the later lines at
column 2, and a blank row between two blocks. Only the last block carries `ctrl+enter to send now`. While
the answer streams the blocks stand straight over the box; while the model still thinks they stand over
the spinner and its tip row. A `- [ ]` line is no checkbox to the cues (the dash comes first). A numbered
line under the first line no longer makes the block a list (cues.ts `withoutPromptEchoes`: only the
pointer row decides). Escape with messages queued ends the turn and sends them as the next prompt; Up
puts them all back into the box, joined. `/resume` and the rewind list replace the box, as the 208 older
Claude dialog captures do, so the echo rule never reads them. Pinned by `cues.test.ts` and
`bridge/surface/protocol.claude-queued.test.ts`.

| Fixture | State / what's in it |
|---|---|
| `claude--v2-1-310-queued-three-blocks--w119.txt` | Streaming: a two-line block, then `❯ Queued two: reply B.`, then `❯ Queued three: reply C.` with the hint, blank rows between, the box with the placeholder. Reads `running`, `none`, `empty` |
| `claude--v2-1-310-queued-over-spinner--w119.txt` | Thinking, no answer yet: the turn's own prompt echo, then four queued blocks (two-line, one-line, a numbered body, a `- [ ]` body) over `✽ Wandering… (5s · thinking)` and a tip row. Reads `running`, `none`, `empty` |
| `claude--v2-1-310-queued-checkbox-body--w119.txt` | Streaming, the last block `❯ Checklist:` over `  - [ ] reply F`, `  - [ ] reply G` and the hint. Reads `running`, `none`, `empty` |
| `claude--v2-1-310-queued-numbered-body--w119.txt` | Streaming, the last block `❯ Please do these:` over `  1. reply D`, `  2. reply E` and the hint. Reads `running`, `none`, `empty`; it read `unreadable` before |
| `claude--v2-1-310-queued-numbered-first--w119.txt` | The known limit: the last block `❯ 1. reply H first` over `  2. reply I second` and the hint, the shape of a dialog's pointer on its first option. Reads `running`, `unreadable`, `empty` |
| `claude--v2-1-310-resume-two-sessions--w119.txt` | `/resume` with two past sessions: `  ❯ Fruit taste descriptions list` over `    1 minute ago · master · 196KB`, the second session, the two-row key footer. No box. Lifts an ask; the cues alone read strong |
| `claude--v2-1-310-rewind--w119.txt` | Escape Escape on an empty box: `Rewind`, one earlier prompt, `  ❯ (current)`, `Enter to continue · Esc to cancel`. No box. Lifts an ask; the cues alone read strong |

## The Remote Control row under the box (built 2026-11-11, Claude Code 2.1.319, 100 columns)

**Built, not captured.** A phone screenshot of a pane on Claude Code 2.1.319 with Remote Control on
showed four rows under an empty box: a custom statusline, the mode row, `✔ Update installed · Restart
to update`, and a lone `/rc`. A send to that pane was held "Something is open at the box" while Claude
sat idle. The file rebuilds that footer in the corpus's colours over a neutral transcript; no row of
the screenshot's transcript or titles is in it. The statusline is a stand-in of the same shape.

`/rc` is Claude Code's Remote Control status row. The 2.1.319 bundle labels it `/rc connecting…`,
`/rc active`, `/rc reconnecting` and `/rc failed`, and shortens `/rc active` to `/rc` once the badge
has been seen five times. It is drawn only at 60 columns or more. Focused from the keyboard it reads
`/rc · enter to view`, and Enter then opens the Remote Control view. The screen reads free with the
row there; the bridge's own count of rows under the box (`idle.volatile.below.hints`) leaves the
unfocused labels out, so the row coming or going while Collie types fails no probe. Pinned by
`bridge/surface/protocol.claude-rc-footer.test.ts` and `fold.corpus.test.ts`.

| Fixture | State / what's in it |
|---|---|
| `claude--v2319-rc-footer-idle--w100.txt` | An empty box under a finished turn; under it the statusline, `⏵⏵ bypass permissions on (shift+tab to cycle)`, the update notice and `/rc`. Reads `idle`, `none`, `empty`. Labelled `idle` |

## Claude Code 2.1.323 with Remote Control on and off (captured 2026-11-13, 100 columns)

**Captured**, in a private tmux server (`tmux -L`, `capture-pane -p -e`, 100 x 40, LF line ends, 256-colour SGR), with an
isolated `CLAUDE_CONFIG_DIR` holding only an access token, no hooks and no plugins, in a scratch git folder,
`--permission-mode default`. Remote Control came from `claude --remote-control <name>` or `/remote-control`, and every
session was ended with its Disconnect row afterwards. One sanitization pass, length-preserving: the scratch path
under the home directory became `/home/dev/rc-lab/sample-project` padded with `-` (it wraps the option row of the
Bash dialog, so its length is kept), the Remote Control session code in the link text and in the OSC 8 hyperlink
(`https://claude.ai/code/session_…`) became zeros, and the weekly-limit row's time zone became `Europe/Lisbon`.
No account name, e-mail address or host name was on any screen.

What Remote Control draws, which the 2.1.319 field report only guessed at: the pill `/rc active` (it shortens to
`/rc` after five sightings, and the banner's header carries the same pill) in the **footer under the box**, right-aligned
to the last column, as an OSC 8 hyperlink (`ESC ] 8 ; id=… ; <url> ESC \ /rc active ESC [ 39 m ESC ] 8 ; ; ESC \`) in
colour 114. It sits on the **mode row** when that row leaves room (`⏸ manual mode on · ? for shortcuts` plus the
pill), and takes **a row of its own** when a full-width row is above it: the tmux focus-events notice, the usage row, a
running turn's mode row with `Ctrl+Y to paste deleted text`. So the count of rows under the box moves between one
and three as a notice comes or goes, which is what the profile's `idle.volatile.below.hints` pattern
`^\s*/rc(?: …)?$` (issue 767) answers: it matches the row of its own, leading spaces and all. The pill drops out of
dialogs: a dialog (AskUserQuestion, a Bash permission, `/rewind`, the slash list) replaces the footer, so no `/rc`
row stands under one, and the readers need nothing for it.

| Fixture | State / what's in it |
|---|---|
| `claude--v2323-rc-on-idle-notice--w100.txt` | Empty box, mode row, the focus-events notice (cut by `…`), the pill on a row of its own. Reads `idle`, `none`, `empty`. Labelled `idle` |
| `claude--v2323-rc-on-idle-usage--w100.txt` | The same with the weekly-limit row where the notice was (`Europe/Lisbon`). Labelled `idle` |
| `claude--v2323-rc-on-idle-joined--w100.txt` | Empty box after a turn, no notice: the pill shares the mode row, one footer row. Labelled `idle` |
| `claude--v2323-rc-on-draft--w100.txt` | `hello there` in the box, mode row, notice, pill on its own row. Labelled `draft` |
| `claude--v2323-rc-on-running--w100.txt` | A turn running (`✶ Ruminating…`), the mode row `esc to interrupt`, the pill on its own row. **One edit:** the mode row also carried `Ctrl+Y to paste deleted text` (a hint Claude draws after Ctrl+U), which the unread-dialog card read as a modal key; it was blanked, same width, because it is no part of the Remote Control case. Labelled `running` |
| `claude--v2323-rc-on-ask-single--w100.txt` | An AskUserQuestion select (`Drink`, Tea or Coffee, two described options, `Type something.`, `Chat about this`) with Remote Control on. No footer, no pill. Labelled `dialog` |
| `claude--v2323-rc-on-permission-bash--w100.txt` | A Bash permission (`touch demo2.txt`, four options) with Remote Control on. Labelled `dialog` |
| `claude--v2323-rc-on-slash-list--w100.txt` | `/` in the box, the command list filling the screen (ten rows plus wrapped descriptions). Reads as an autocomplete block; the surface read is `unreadable` as on `claude--v21314-core-slash-list--w120.txt`, with Remote Control off too. Labelled `popup` |
| `claude--v2323-rc-on-rewind--w100.txt` | `/rewind` with three turns listed (`↑ 11 more` is left out by the capture: this build shows a few at a time). Lifts a menu with Continue and Cancel. Labelled `dialog` |
| `claude--v2323-rc-off-idle--w100.txt`, `-ask-single--`, `-permission-bash--` | The same idle box, ask and permission dialog with Remote Control off. The dialogs read as the on-captures do (`remote-control.test.ts`). Labelled `idle`, `dialog`, `dialog` |

The Send Protocol is pinned over these footers in `bridge/surface/protocol.claude-rc-footer.test.ts` (the footer
changing from the joined shape to the own-row shape, and back, while Collie types fails without the hint). The
tall `/rewind` list in `region-top.test.ts` is **constructed** from `claude--v2323-rc-on-rewind--w100.txt` (the
extra turns are copies of its own entries): a rewind taller than 30 rows under its plain `─` border is the case the
border window of 60 rows (`BORDER_SCAN_WINDOW`) reads.

## omp fuzzy command list under the box (captured 2026-10-25, omp 18.6.1 and 18.12.6, omp-gang testers 01 and 02)

Real pane reads from the testers' rig: a scratch Herdr with its own bridge, `omp` on `openrouter/anthropic/claude-haiku-4.5`,
120 columns, read through `GET /api/pane/:id` and cut to the last 16 rows (`omp--v18-6-1-slash-open-tall--w120.txt` is the
whole read). Rows are kept as read, with their CRLF line ends. The scratch working folder is already cut by omp's own `…`.
omp draws a fuzzy list of up to ten rows under the open box for any text that starts with `/`: `/help`, which omp does not
have, lists ten commands that match it in part, the pointer on the first; `/mo` points at `model`; `/` points at the
skills row. Enter would run the pointed command, not the typed one. Until 1.24.1 the box past such a list was found only
when the pointer rested on the typed text, so these read `unreadable/torn`. `commandList.leadOpens` makes the list the
typed text's own popup.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-slash-open-tall--w120.txt` | `popup` | 18.6.1, `/` typed: the whole read, ten rows from `✦ skill:` to `⤵ login`, a scroll bar column |
| `omp--v18-6-1-slash-help-unlisted--w120.txt`, `omp--v18-12-6-slash-help-unlisted--w120.txt` | `popup` | `/help` typed (omp has no such command): ten rows, the pointer on `plan-review` |
| `omp--v18-6-1-slash-mo-fuzzy--w120.txt`, `omp--v18-12-6-slash-mo-fuzzy--w120.txt` | `popup` | `/mo` typed: ten rows, the pointer on `model`, which a bare Enter runs (checked by hand on 18.6.1) |
| `omp--v18-6-1-slash-nothere-fuzzy--w120.txt`, `omp--v18-12-6-slash-nothere-fuzzy--w120.txt` | `popup` | `/nothere` typed: nine rows, the pointer on `skills` |
| `omp--v18-12-6-slash-comment-loop-row--w120.txt` | `popup` | 18.12.6, `//comment` typed in command mode: one row, `❯ ↻ loop`. The 402 notice's key id is zeros |
| `omp--v18-12-6-stale-list-row-empty-box--w120.txt` | `idle` | 18.12.6 after a cancelled `//comment` (Ctrl+C): the box is empty and the last list row, `❯ ↻ loop`, stays under it. omp 18.6.1 redraws that row away; 18.12.6 keeps it until the next key. `commandList.staleWhenEmpty` leaves it out of the rows under the box that a send compares. The 402 notice's key id is zeros |

## pi fuzzy command list under the box (captured 2026-11-01, pi 1.4.0, issue 638)

Captured from a scratch Herdr session (`collie-canary`, its own server), pi 1.4.0 started with `--approve`
in a scratch agent folder, 120 columns, 39 rows, read through Collie's own Herdr adapter while the Send
Protocol ran a `mode=command` send (the read after the text was typed). Rows kept as read, CRLF. pi
shortens the home folder to `~`, so no user name shows. Herdr types the text as keys, so pi's list opens;
a tmux bracketed paste does not open it. pi 1.3.0 draws the same lists. pi draws a fuzzy list under the
box for a text that starts with `/`: a half-typed command lists the commands that match it in part, and
a command with an argument lists the matching arguments. Enter would run or pick the pointed entry, not
the typed text. Until issue 638 the pi profile did not name `leadOpens`, so these screens read
`unreadable`, the send ended `typed_not_submitted (modal_cue)` with the generic detail, and every later
send on the pane was refused `unconfirmed` until a person pressed Escape in the terminal. With
`commandList.leadOpens` the list is the typed text's own popup, and the rows of that list no longer
count as rows under the box, so the probe that closes the list is no moved screen.

| Fixture | State | What it shows |
| --- | --- | --- |
| `pi--v140-slash-model-list--w120.txt` | `popup` | `/model` typed: `→ model` and `scoped-models`, then the folder and stats rows. The pointer rests on the typed command, so Enter runs it |
| `pi--v140-slash-s-fuzzy--w120.txt` | `popup` | `/s` typed: five rows from `→ settings` to `resume` and a `(1/8)` count |
| `pi--v140-slash-model-arg-list--w120.txt` | `popup` | `/model haiku` typed: the matching models, `→ anthropic/claude-haiku-4.5` first, and a `(1/23)` count |

The two older captures of `/` alone with the whole palette, `pi--v110-slash-palette.txt` and
`pi--v120-slash-palette-padded.txt`, move from `dialog` to `popup` with the same rule: the box holds the
person's `/`, and the palette is its own.

## OMP drafts taller than the box (captured 2026-10-25, omp gang reports 06 and 07, OMP 18.6.1, Herdr rig)

These two live in `fixtures/surface/`: the Send Protocol's tests read them (`idle.frame.scroll` in
`omp.json`), and the phone's omp adapter corpus, which pins every capture in this folder, does not.
OMP caps its editor at 17 draft rows on a pane of 30 rows or more and keeps the cursor's rows in view,
so a long draft shows only its last rows. Plain text (the rig read the visible rows without SGR),
transport CRLF normalized to LF, trailing blanks cut. The lab folder path is the rig's own scratch
folder; no secrets were present.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--draft-scrolled-2000-chars--v18.6.1.txt` | `draft` | 33 rows: a 2,000-character draft Collie typed (`... w0 w1 ... w401  END`), left by `typed_not_submitted(mismatch)`. The box starts at `╰─ w7 w8 ...`; the head of the text is out of view (07 F1) |
| `omp--draft-scrolled-26-lines--v18.6.1.txt` | `draft` | The last 45 rows of a 130x45 pane: a 26-line draft the person typed, at the 17-row cap, `draft line 2` to `draft line 18` in view. A Replace on this box once pressed 1,536 Backspaces and left 39 characters of the draft (06 C5) |

## A queued message that Stop gives back to the box (captured 2026-10-25, OMP 18.6.1, Collie's rig, 119 columns, ADR 0122)

Two screens of tester 03's case 0 (`~/.cache/collie-lab/omp-gang/03-running-turn/captures/c0-18.6.1.log`), read through
the rig bridge's own pane read, so they are plain text with no SGR bytes. A slow plain-text turn ran ("List 120 different
fruits"); `second message` was sent into it, and Collie queued it with Ctrl+Q (receipt `sent`, `queued: true`). Then Stop
pressed Escape. OMP ended the turn and moved the queued text back into its input box, and it never became a prompt. The
lab folder stands as OMP shortened it (`…-running-turn/state/harness/omp/project`); no user, host or key is in either file.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-queued-before-stop--w119.txt` | `running` | The answer streams; `After yield · 1` / `1. second message` / `└ Alt+↑ to edit` over `⎋ Working…` and the spinner row; the `╰─` box is empty. Taken 3 s after the queued send |
| `omp--v18-6-1-stop-returned--w119.txt` | `draft` | 1.5 s after Stop: the list and the Working row are gone, the status row is at rest (`π >`), and the box reads `╰─ second message`. The same screen 18 s later. The next plain send is refused `draft_present` |

## A stale bottom frame below the live editor (captured 2026-10-25, OMP 18.6.1 under Herdr, 120 columns)

One screen of Robin's own OMP pane on the dev lane, read through Herdr's pane read with its SGR bytes
(`~/.cache/collie-lab/omp-gang/09-stale-frame/w78p5-stale-frame.ansi`). The file is byte-faithful in
layout, not in content: every row, column, SGR sequence and frame character is as captured, and the
conversation text, the project names and the folder in the status row are replaced with neutral text
of the same length. A layout change never reached the pane in full: OMP drew its live editor higher
up, on row 35, right under the answer, and the bottom two rows still show the status row and the box
of the earlier layout, with an old draft in it. `xy` was typed before the capture, and it shows in the
live editor, not in the bottom box.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-stale-frame-below-live--w120.txt` | `draft` | Labelled as the reader reads it today: idle, no dialog, and a draft, because the box at rows 38-39 reads `╰─ and what about the design`. That box is a stale image and takes no keys; the live editor is the `╰─ xy` row 35 with no frame of its own. Every send on this screen was refused `draft_present`, and a Replace pressed 41 Backspaces into the live editor and ended `unknown`. The Send Protocol now probes a draft before it refuses or clears one; a probe that does not land in the box, on a screen that reads the same once more, ends `stale_screen` with nothing deleted |

## OMP widget and status rows under the box (captured 2026-10-25, omp gang tester 15, OMP 18.6.1 and 18.12.6, Collie's rig)

These live in `fixtures/surface/`: the Send Protocol's tests and the Surface's read read them
(`idle.frame.maxWidgetRows` and `commandList.footer` in `omp.json`), and the phone's omp adapter corpus, which pins every capture in
this folder, does not read a widget under the box. Plain text through the rig bridge's pane read, transport
CRLF normalized to LF, the rig's header line cut. An extension's `ctx.ui.setWidget` with `placement:
"belowEditor"` draws its rows straight under the box's `╰─` row, with no blank row; the lab folder is the
rig's own scratch folder, and no secret was present.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-widget-below-3.txt` | `idle` | 18.12.6, three widget rows under the box: within the tail bound, free before and after the change |
| `omp--v18-12-6-widget-below-4.txt` | `idle` | 18.12.6, four widget rows: the read was `torn` and a send was held 30 minutes |
| `omp--v18-6-1-widget-below-6.txt` | `idle` | 18.6.1, six widget rows under the box and the "Update Available" panel higher up |
| `omp--v18-12-6-status-row-idle.txt` | `idle` | 18.12.6, an extension's `ctx.ui.setStatus` row (`PLAN 3/6`, flush left) directly under the empty box |
| `omp--v18-12-6-status-row-palette-4.txt` | `popup` | 18.12.6, `/wx` typed: a four-row list, the pointer on `wx`, and the status row under the list. The read was unreadable and torn, and the send stopped at `modal_cue` |
| `omp--v18-6-1-status-row-palette-4.txt` | `popup` | 18.6.1, the same four-row list and status row |
| `omp--v18-12-6-status-row-palette-10.txt` | `popup` | 18.12.6, `/w` typed: ten list rows with a scrollbar column, the pointer on `wx`, the status row under the list |

Gang three, 01-regression (captured 2026-10-26, omp 18.6.1 and 18.12.6, 120 columns; the status row's folder names the lab only): the same
four-row `/wx` list over an extension's widget. A widget row is drawn with ONE leading space, so `commandList.footer` (`^ ?\S`, at most
`idle.frame.maxWidgetRows` + 1 rows) takes it as it takes a flush-left status row. Before, the footer was `^\S` and four rows, and these read as a dialog.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-palette-widget-below-6.txt`, `omp--v18-12-6-palette-widget-below-6.txt` | `popup` | `/wx` typed over `/wb 6`: the list, then six widget rows (` below row 1` to ` below row 6`) |
| `omp--v18-6-1-palette-widget-and-status.txt`, `omp--v18-12-6-palette-widget-and-status.txt` | `popup` | The same, and the flush-left status row `PLAN 3/6` under the widget |
| `omp--v18-6-1-palette-tick-below.txt`, `omp--v18-12-6-palette-tick-below.txt` | `popup` | `/wx` typed over `/tfb`: the list, then one ticking widget row |

A live band over the box (captured 2026-10-28, OMP 18.13.1 and Codex 0.163.0, Collie's rig; in `fixtures/surface/`; the folder names
the lab only). The OMP pair is plain text; the Codex pair keeps its SGR, so the empty box's faint placeholder reads as one. A lab
extension's eight-row widget over the editor ticks its top row every 100 ms, seven rows over the status row and outside
`idle.volatile.above.maxRows`: every `/command` refused `probe_failed` and a message went in, until `idle.volatile.above.ticks`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-13-1-live-band-8.txt` | `idle` | The widget's rows (`⠦ waiting on 1 job · 15.3s · 962 tok/s · 2938 tok`, then `band row 2 of 8` to `band row 8 of 8`) over the status row and the empty box |
| `codex--v0-163-0-welcome-idle.txt` | `idle` | A fresh Codex: the header, the braille welcome picture, the empty box |
| `codex--v0-163-0-welcome-slash-status.txt` | `popup` | The same with `/status` typed: the picture's rows went blank and the command list stands over the box. A command here was left typed (`changed`) until its S1 compare took `idle.volatile.above.losesText` |

A Codex 0.163.0 idle footer with a warning (captured 2026-10-28 in Collie's rig; in `fixtures/surface/`; plain text, so the empty box's placeholder carries no faint paint, and the cwd became `~/project`). The footer row reads `? for shortcuts` and, after wide spacing, `⚠ 1 warning · f2 to view`. A command sent in a turn was refused `probe_failed` ("The probe character changed more than the box") until `idle.volatile.below.hints` took that trailing segment, because the footer then becomes `tab to queue message`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `codex--v0-163-0-idle-warning.txt` | `idle` | A turn's `Waiting for background terminal` row over the empty box; the footer row carries the warning segment |
| `codex--v0-163-0-in-turn-probe.txt` | `idle` | The same screen with the probe character typed: `› ⌁`, and the footer row now `tab to queue message` |

A pasted box drawing in the draft (gang three, 01-regression W1, same date and versions; in `fixtures/surface/`; the rows keep their padding to 120 columns, which is what tells the person's `│` from a border):

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-quoted-box-draft--w120.txt`, `omp--v18-12-6-quoted-box-draft--w120.txt` | `draft` | `Here is what omp showed me:` then a quoted `Allow tool: bash` box (`╭─ ... ─╮`, `│ ❯ Approve │`, `│   Deny │`, `╰──╯`) and `why did it ask?`. omp's box has no right border here, so every `│` and `╯` is the person's text. The row pattern named a trailing glyph as a border and cut it, so the Send Protocol saw `mismatch`; now `border` in `omp.json` is a border only when no white space follows it |

omp's `claude` composer shape (`composer.shape: claude`: a prompt glyph on the first row of a draft, the others indented) with a two-line draft (gang three, 01-regression W2, same date and versions; in `fixtures/surface/`): the rows read as a pointed list, the Surface says `unreadable`, and a read without colours is a known gap (with them, the draft is told from a list by its one ink: `idle.frame.draftInk`, `omp--v19-9-0-shape-claude-draft-multiline--w114.txt`). A plain send is refused `unconfirmed` and a Clear is refused `unreadable` (it was `dialog_open`, though nothing opened).

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-composer-claude-two-lines--w100.txt`, `omp--v18-12-6-composer-claude-two-lines--w100.txt` | `unreadable` | The rule, `❯ draft line 1`, `  draft line 2`, the rule and the status row. Cut to those six rows |

## omp's composer shapes (captured 2026-12-30, OMP 19.9.0, a lab with a stub model, 114 columns)

These live in `fixtures/surface/`, named `omp--v19-9-0-shape-{shape}-{state}--w114.txt`, with their SGR. The text is invented
and the status row's folder was replaced by a neutral one of the same width. `{shape}` is omp's `composer.shape`; two names are
not: `footer-rule` is an extension's own shape (a full rule, a `❯` row, a full rule, then footer rows split by ` │ `), and
`fullscreen-band` is the default shape under `tui.screen` full screen.

| Fixture | State | What it shows |
| --- | --- | --- |
| `box`, `claude`, `pi`, `borderless`, `rule`, `field`, `rail`, `footer-rule`: `ask-single` | `blocked` | A one-question Ask form over the shape's empty composer |
| the same eight: `approval-bash` | `blocked` | A bash approval, its box directly on the composer's first row |
| the same eight: `draft-multiline` | `draft` | A two-line draft. `claude`, `rule`, `borderless` and `footer-rule` draw the glyph on its first row only, `field` and `rail` on both, `pi` none |
| the same eight: `at-popup` | `popup` | `@` typed at the end of a draft: the file list. `claude`, `pi`, `field` and `rail` drop the status row while it is open |
| the same eight: `path-popup` | `popup` | `show me /etc/hosts` typed: the folder's names. One footer segment of `footer-rule` was cut from the capture |
| `footer-rule`: `ask-several`, `ask-checkbox`, `ask-four` | `blocked` | A form of several questions, a checkbox question, a form of four questions |
| `footer-rule`: `approval-write`, `approval-edit` | `blocked` | The two summary approvals |
| `footer-rule`: `idle`, `after-ask`, `draft`, `slash-list` | `idle`, `draft`, `popup` | The empty box, the empty box after an answered form, a one-line draft, and `/usage` with its command list between the box and the footer |
| `fullscreen-band`: `idle`, `slash-list` | `idle`, `popup` | One pane before and after `/usage` is typed: the list fills the view, and a scrollbar (`│`, thumb `┃`) appears in the transcript's last column |
| `fullscreen-rail`: `recap` | `draft` | `rail` in full screen: omp's `※ recap:` line straight over the box, no blank row between them |

## A pane that is still a shell while the agent starts (captured 2026-10-25, omp gang tester 15, OMP 18.12.6, Collie's rig)

| Fixture | State | What it shows |
| --- | --- | --- |
| `shell--omp-launch-window.txt` | `screen` | 737 ms after the rig typed `exec '…/start.sh'` into a fresh shell: the image banner and the command table, then the typed line on the starship prompt row. omp is not up (it boots in about 20 s on 18.12.6), the multiplexer names no agent, and the box is not on screen. A send here went in blind (`sent`, Enter into the shell) and the text later sat as an unsent draft in omp's box |

## omp file popup under a path typed in the box (captured 2026-10-25, omp 18.6.1 and 18.12.6, omp-gang testers 05 and 12)

Real pane reads from the testers' rig, the same setup as the fuzzy list section above, cut to the last 16 rows (the
`~` one is a fresh pane, cut to 12), rows kept as read with their CRLF line ends. A text that is a file path at the
start of the box makes omp draw its file popup under it: one `❯ name.png` row for the path of one file, with no
description. The phone sends an upload path as a command (it starts with `/`). A file name has the shape of a
command name, so until 1.24.1 the row read as a command list pointing at another command and the send ended
`typed_not_submitted (modal_cue)` (issue 497, part 5). `commandList.notForText` in `omp.json` says a path at the
start of the box opens no command list. The testers' home folder `/var/home/<user>` became `/home/demo/lab1`, a path
of the same length, so no row moves. Source (pi-tui `editor.ts`, 18.12.6): with this popup open and the typed path
equal to its only entry, Enter cancels the popup and submits the text; the tester's own Enter on 18.6.1 did.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-path-popup--w120.txt`, `omp--v18-12-6-path-popup--w120.txt` | `popup` | An upload path alone in the box, `❯ w2_p1-....png` under it |
| `omp--v18-12-6-path-popup-two-paths--w120.txt` | `popup` | Two upload paths on two rows (the second wrapped), the popup for the last one |
| `omp--v18-6-1-path-popup-tilde--w120.txt` | `popup` | 18.6.1, `~/.../x.png` typed in a fresh pane: `❯ x.png` under it. Read as a draft with no list. A plain send of it (it is no command) still stops at `changed`, as the row under the box is new |

## omp 18.6.1 `Allow tool: goal` (captured 2026-10-25, omp-gang tester 02)

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-approval-goal--w120.txt` | `dialog` | The last 16 rows of a `/goal` turn: the transcript row `⏳ Goal: complete`, then `Allow tool: goal` with no body (two blank rows), `Approve` pointed, `Deny`, and the first shape's footer. Lifts as Approve, Deny, Cancel with no description on Approve (approval.ts, `BODYLESS_TOOLS`) |

## omp 18.12.6 Ask with option previews (captured 2026-10-25, omp-gang tester 04)

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-ask-previews--w120.txt` | `dialog` | The echo block `╭─── Ask 1 questions`, then the panel: three options, each with a description row and a `│ ` preview row, `Other`, and the footer ending `Alt+H hide`. Pointer on the first row. Lifts with the preview on each option (ask.ts, OPTION PREVIEWS) |

## omp 18.16.0 Ask with the glyph hide keycap (captured 2026-11-05, herdr-core `hc read`, 200 columns)

A real one-question `ask` call (Claude Haiku 4.5 in omp 18.16.0, the `unicode` symbol preset), trimmed to the dialog;
the status row above it named the operator's accounts and was dropped.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-16-0-ask-single-glyph-hide--w200.txt` | `dialog` | `과일을 고르세요` with 사과, 배, 포도 and `Other`, pointer on the first row, the footer ending `⌥H hide` instead of `Alt+H hide`. Lifts (ask.ts) |
| `omp--v18-16-0-ask-single-glyph-hide-moved--w200.txt` | `dialog` | The same dialog after one `Down` (`hc keys … down`), pointer on 배. Its walk pair |
| `omp--v18-16-0-answer-editor-empty--w200.txt` | `idle` | `Enter` on `Other` opened `Custom answer: 과일을 고르세요`, hint `⏎ or ⌃Q submit  ⎋ cancel  ⌃G external editor`: the same prompt-style box as the `custom-answer-*` rows above, in the glyph keycap dialect, with no Ask box above it. Reads as a free box since #704 |

## omp 18.18.2 Ask batch with a background-only current tab (captured 2026-11-09, tmux 3.8 `capture-pane -e`, 120 columns)

A real three-question `ask` call (Claude Haiku 4.5 in omp 18.18.2, the `unicode` symbol preset), trimmed to
the dialog; the status row above it named the operator's accounts and was dropped. omp 18.18 paints the
current tab with a background only, where 18.10 painted it bold on a background. A plain read (herdr-core
0.1.19 `hc read`) carries no style, so none of these lifts there (`fold.plain.allow.json`).

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-18-2-ask-batch--w120.txt` | `dialog` | Fruit/Color/Size/Submit tabs, Fruit current, `Which fruit?` with Apple pointed. Lifts |
| `omp--v18-18-2-ask-batch-moved--w120.txt` | `dialog` | The same question after `Down`, Pear pointed. Its walk pair |
| `omp--v18-18-2-ask-batch-second--w120.txt` | `dialog` | `Enter` saved Pear and advanced to Color |
| `omp--v18-18-2-ask-batch-third--w120.txt` | `dialog` | `Enter` saved Red and advanced to Size |
| `omp--v18-18-2-ask-batch-review--w120.txt` | `dialog` | `Enter` saved Small: Pear/Red/Small recorded, a blank row, `❯ Submit`. Lifts as the review |
| `omp--v18-18-2-ask-batch-review-unanswered--w120.txt` | `dialog` | `→ → →` from the first question with nothing answered: `3 unanswered questions; ⏎ still submits.` and `unanswered` on every row. Never lifts; takes the card |

## omp 18.16.0 plan review (captured 2026-11-07, Herdr 0.9.5, 80 and 140 columns)

A real plan-mode turn in a scratch repo (Claude Haiku 5.5 over OpenRouter, the `unicode` symbol preset),
captured with `herdr pane read --source recent --format ansi`. The overlay fills the pane, so each capture
is the whole screen. omp 18.18.0 draws the same overlay (its `plan-review-overlay.ts` is unchanged). No
private text was present. Grammar: `omp/plan-review.ts`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-16-0-plan-review--w80.txt` | `dialog` | `Plan Review` box, the plan, then `Plan mode - next step` and the five options, pointer on `Approve and execute`, footer `↑/↓ select · ⏎ confirm · c copy · ⇥ regions · Ctrl+G editor · ⎋ cancel`. Lifts |
| `omp--v18-16-0-plan-review-moved--w80.txt` | `dialog` | The same review after one `Down`, pointer on `Approve and compact context`. Its walk pair |
| `omp--v18-16-0-plan-review-regions--w80.txt` | `dialog` | After `Tab`: focus on the plan body, the footer names scroll keys and no `⏎ confirm`. Declines, and names no way out |
| `omp--v18-16-0-plan-review-contents--w140.txt` | `dialog` | A plan with two headings: the Contents sidebar splits the top border (`┬`) and the divider (`┴`). Lifts |
| `omp--v18-16-0-plan-review-slider--w140.txt` | `dialog` | Two role models: the `continue with  ◂  smol  ◀ default ▶  ▸` slider and its `↳ Claude Haiku 5.5` row above the options, footer with `←/→ model`. Lifts, the tier in the question |
| `omp--v18-16-0-plan-review-slider-moved--w140.txt` | `dialog` | The same after two `Down`, pointer on `Approve and keep context`. Its walk pair |
| `omp--v18-16-0-plan-review-slider-clipped--w80.txt` | `dialog` | The slider at 80 columns: omp cuts the footer with `…` before `⎋ cancel`. Declines, and names no way out |

## omp's rewind picker, Esc Esc (captured 2026-10-25, omp-gang tester 04 case 7)

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-rewind-picker--w120.txt` | `dialog` | The last 22 rows of an 18.6.1 turn behind the picker: the transcript, a dashed `╭┄┄` frame holding the chosen turn, and the footer `64/64  ↑/↓ step  ←/→ user turns  f filter  ⏎ rewind  Ctrl+O expand  ⎋ cancel`. No box, no status row. Reads `unreadable` from `idle.overlayRows` in the profile |
| `omp--v18-12-6-rewind-picker--w120.txt` | `dialog` | The same picker on 18.12.6 (`29/29`) |

## omp 18.6.1 typeahead popups under the box (captured 2026-10-25, omp-gang tester 12)

All are composers, labelled `popup`. The profile names them in `idle.volatile.below.popups` (rules `file`, `issue`, `emoji`, `path`, `actions`); the Surface leaves their rows out of the cue read and the Send Protocol out of its row count, and a send committed with Ctrl+Q goes out with the popup open (omp's key handler for it runs before the autocomplete handler). The emoji rule is written from omp 18.12.6's `emoji-autocomplete.ts` and has no capture yet.

| Fixture | What it shows |
| --- | --- |
| `omp--v18-6-1-at-popup--w120.txt` | `please read @READ`, one popup row `❯ README.md   README.md` |
| `omp--v18-6-1-at-popup-path--w120.txt` | `@/tmp/x.png`, one popup row `❯ x.png` |
| `omp--v18-6-1-hash-popup--w120.txt` | `fix item #1`, two popup rows `PR #1` and `Issue #1`: a pointer list, the weak cue that read `modal: unknown` |
| `omp--v18-6-1-hash-popup-single--w120.txt` | `see PR #12`, one popup row |
| `omp--v18-6-1-hash-popup-stale--w120.txt` | an EMPTY box after Ctrl+C with `PR #1` and `Issue #1` still under it; they go with the next key |

A text that ends in a bare `#` (`ends with hash #`) makes omp draw its editor-action list (`Copy current line`, a key-chord column, seven rows). That list is the `actions` rule (omp-gang three, 2026-10-26, omp 18.6.1 and 18.12.6, cut from the 120-column captures; the status row's path names the lab folder only):

| Fixture | What it shows |
| --- | --- |
| `omp--v18-6-1-hash-end-actions--w120.txt` | `ends with hash #`, seven action rows, the pointer on `Copy current line` |
| `omp--v18-12-6-hash-end-actions--w120.txt` | The same list on 18.12.6 |

`tag:#abc` ends in a word, not a bare `#`: it opens no popup, and its screens read as before.

## omp 18.6.1 a draft that quotes a dialog (captured 2026-10-25, omp-gang tester 12)

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-quoted-dialog-draft--w120.txt` | `draft` | A nine-row prompt in the box that asks for a permission box printed in a code fence (`╭─ Allow tool: bash`, `❯ Approve`, `Deny`, a footer), then `my notes`. The quoted rows are the person's text. omp draws the draft's rows under the prompt at three columns, which `idle.frame.draftIndent` says, so the modal cues (`dialogsInBox` reads the box rows) leave them out. A dialog omp draws in the box's place starts at the box's column and stays a dialog. The draft is taller than the bridge's tail window, so no prompt region binds (the sweep goes out unbound) |

## omp 18.12.6 plan-mode Ask (captured 2026-10-25, omp-gang tester 14)

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-ask-plan-mode--w120.txt` | `dialog` | The last 20 rows when `x` was sent with plan mode on: a status row `⎋ Gather task for plan mode`, then the Ask panel `What work should I plan?` with four choices, each with a description row and a preview row, `Other (type your own)` and the footer ending `Alt+H hide`. Lifts like the previews dialog (ask.ts, OPTION PREVIEWS) |

## Status rows the profile did not read (captured 2026-10-25, OMP 18.6.1 and 18.12.6, omp gang 11-geometry)

Captures of tester 1 (`~/.cache/collie-lab/omp-gang/11-geometry/captures/1.3-*`), read through the rig bridge's pane read, so
plain text with no SGR bytes, cut to the rows that matter (the last rows of the screen). The host name in the status row is
replaced with `example`, a word of the same length. `config.yml` held `statusLine: {preset: full, separator: slash}` or
`{preset: ascii, separator: ascii, symbolPreset: ascii}`. Until 1.24.1 `idle.frame.top` wanted a run of three rule glyphs in
the status row and a symbol as its first token: the full preset at 80 columns draws `─5%─┃200K─` for its gauge, and the ascii
preset starts on `[high]` and draws its rule with `-`. Both read `unknown/unknown/unknown`, and a send was refused `unconfirmed`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-status-full-slash-idle--w80.txt` | `idle` | 18.12.6, 80 columns, preset `full`, separator `slash`: the gauge keeps `─5%─┃200K─` |
| `omp--v18-12-6-status-full-slash-draft--w80.txt` | `draft` | The same screen with `abc` typed |
| `omp--v18-6-1-status-full-slash-idle--w80.txt` | `idle` | 18.6.1, the same preset, with the update notice over the box |
| `omp--v18-12-6-status-ascii-idle--w130.txt` | `idle` | 18.12.6, preset `ascii`, symbols `ascii`: the first token is `[high]`, the rule is `-`, the compaction tick is `|` |
| `omp--v18-12-6-status-ascii-draft--w80.txt` | `draft` | 18.12.6, the same preset at 80 columns with `abc` typed: `-5%------|200K-` |
| `omp--v18-6-1-status-ascii-idle--w80.txt` | `idle` | 18.6.1, the same preset at 80 columns: `-4%------|200K-` |

## The command list with `symbolPreset: ascii` (captured 2026-10-25, OMP 18.6.1 and 18.12.6, omp gang 11-geometry)

`config.yml` held `symbolPreset: ascii`. `/session` typed in command mode, as the rig bridge's pane read it (plain text, no
SGR), cut to the status row, the box and the list. The list draws its cursor with the theme's `nav.cursor`, which is `❯` in the
unicode preset, U+F054 in the nerd preset and `>` in the ascii preset. Until 1.24.1 `commandList.pointer` knew the first two,
so the list was no popup of the typed command, and `/session` ended `typed_not_submitted (modal_cue)` with its text left in
the box.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-ascii-symbols-session-list--w130.txt` | `popup` | 18.12.6, `/session` typed: the pointer row is `> session     Session management commands`, nine more rows under it |
| `omp--v18-6-1-ascii-symbols-session-list--w130.txt` | `popup` | 18.6.1, the same list, status row `pi > [high] Haiku 4.5 > [D] ... >--4%----` |

## Drafts the box wraps by cutting a token (captured 2026-10-25, OMP 18.6.1 and 18.12.6, omp gang 11-geometry)

Typed through the rig bridge, then read from the pane at 80 columns, cut to the status row and the box. OMP wraps a draft at a
break and drops the break. A token wider than a row, and a run of double-width cells, are cut where the row is full instead, so the
draft has no space at that wrap. Until 1.24.1 the reader joined every wrap with a space (Clear's Restore text came back with one
extra character).

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-draft-cjk-wrapped--w80.txt` | `draft` | 67 CJK characters, no spaces: the first row ends one cell short of the width |
| `omp--v18-12-6-draft-url-wrapped--w80.txt` | `draft` | a 140-character URL: the first row is full, the cut is inside the token |

## `composer.shape: field` (captured 2026-10-25, OMP 18.12.6, omp gang 11-geometry)

The editor shape `field` has no rule and no border. Every draft row opens with the block `▐` and closes with `▌` on the last
column, a blank row and the status row follow. The empty box is one `▐` row with the hint `⇧⇥ to change thinking effort` before
the cap. The profile reads it as an interior frame under a blank row (`idle.frameAlternates`), and the
adapter reads it through the profile, so `composerReady` is true on both.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-12-6-composer-field-idle--w130.txt` | `idle` | the empty box with its effort hint |
| `omp--v18-12-6-composer-field-two-lines--w130.txt` | `draft` | two typed lines, one `▐` row each |

The shape `claude` (rule, `❯`, rule) reads empty and with one line, but not with two, and has no fixture here on purpose: a two-line draft read without its colours is `unreadable` because the cue reader takes the `❯` row and the indented row under it, between two rules, for a pointer on a listed row. `ownPrompt` is not safe on that edges entry. The wanted read is an expected-fail test, and the gap a `todo`, in `fold.pi-omp.test.ts` ("omp's composer.shape field"). With its colours it reads as a draft since `idle.frame.draftInk`.

## omp: a path-like command over one fuzzy entry (captured 2026-10-26, omp 18.6.1 and 18.12.6, omp-gang three, tester 05)

Two captures in `fixtures/surface/`, cut to the last 13 rows, the Send Protocol's tests read them (`bridge/surface/protocol.test.ts`, "a path-like command over a pointed list"). A path-like text sent as a command (`/tmp/x`, `/etc/hosts`, `/bin/sh`, `/exit/now`) makes omp 18.6.1 draw ONE fuzzy entry under the box, `❯ ↻ loop   Loop: off`, whatever the path is, and Enter runs `/loop` ("Loop mode enabled"). The profile's `commandList.notForText` keeps such a text's rows out of the Surface's read (the file popup stands there), so the check before Enter must not take its list from that read. Only the `/tmp/x` list was captured on 18.6.1: the tests type the other three paths into the same list. omp 18.12.6 draws no list for these texts; its capture is the screen after the send, an empty box, used as the base for a no-list scene.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-path-like-loop-list--w120.txt` | `popup` | `/tmp/x` typed, `❯ ↻ loop        Loop: off` under it |
| `omp--v18-12-6-path-like-no-list--w120.txt` | `idle` | 18.12.6, an empty box after `/tmp/x` went out as a message (no list is ever drawn for a path there) |

## omp: the /model picker with Collie's probe in its search (captured 2026-10-25 and 2026-10-26, omp 18.6.1 and 18.12.6, omp-gang three, testers 12 and 5)

Two captures in `fixtures/surface/`, the full 40-row screen as read, the Send Protocol's tests read them (`bridge/surface/protocol.test.ts`, "omp's /model picker owns the keyboard"). The picker is a full-screen `Models` box with a `🔍 >` search row, no input box and no frame. The Surface reads it `unknown / unreadable / unknown` with a strong cue, so a send ends `unconfirmed` with nothing typed. The 18.6.1 capture is tester 12's Type here run: the probe `⌁` stands in the search row. The 18.12.6 capture has an empty search. The tests derive the empty and the two-character search rows from them with the row's width kept.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-model-picker-search-probe--w120.txt` | `screen` | `/model` open on 18.6.1, `🔍 > ⌁` in the search row |
| `omp--v18-12-6-model-picker--w120.txt` | `screen` | `/model` open on 18.12.6, an empty search |

## omp: a local shell line that is running (captured 2026-10-26, omp 18.6.1 and 18.12.6, omp-gang three, tester 5)

Two captures in `fixtures/surface/`, the Surface's and the Stop's tests read them (`web/src/lib/surface/fold.pi-omp.test.ts`, `bridge/surface/stop.test.ts`). A `!` line (`!sleep 25`) runs in omp's own bash block, `$ sleep 25` and `⠋ Running… (⎋ to cancel)` between two rules, with no model turn on and nothing in the journal. `idle.runningRows` knew only the `Working…` rows, so the Surface read the turn idle and Stop was refused `turn_idle`; the row is now a running row, and Escape, which the row names, is the profile's interrupt key. The 18.12.6 capture is cut to its last 14 rows. The 18.6.1 capture is derived from tester 5's `during-local-bash` screen, which was taken after a plain message was sent during the command: the echo of that message (`sent during local bash`) and the lab's `401` notice were cut, because they stand between the Running block and the box and put the row out of the volatile band (`volatile.above.maxRows`, 6). That screen as taken still reads idle on 18.6.1: a row above the band is not seen, and the band is not widened for it.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-local-bash-running--w120.txt` | `running` | 18.6.1, the Running block over the empty box (derived, see above) |
| `omp--v18-12-6-local-bash-running--w120.txt` | `running` | 18.12.6, `$ sleep 40` and its Running row over the empty box |

## omp: a desk draft with the queue prefix, painted (captured 2026-10-26, omp 18.6.1, omp-gang three, tester 5)

One capture in `fixtures/surface/`, cut to its last 12 rows with its colours kept (`web/src/lib/surface/fold.pi-omp.test.ts`, "omp's queue-prefix draft"). A draft typed at the desk that starts with `->` or `=>` makes omp draw its `Queueing ➤` label on the box's first row, in the grey `rgb(107,114,128)`, and the body on the row under it. That grey is also the profile's `inlineHint` colour (the empty box's ghost hint), so the capture pins that the painted label is not taken for a hint: the Surface reads `draft` with the text `Queueing ➤ hello queue draft`. The tester's view said `empty` for several seconds after the draft was typed; the view (`/api/snapshot`) is the pane's last poll, and an idle pane polls every 12 s, so a desk edit shows late. The `=>` prefix draws the same label (omp-gang 13-drafts, case 35b). The 18.12.6 screens are `omp--draft-queueing-label--v18.12.6.txt` and `omp--draft-queueing-body--v18.12.6.txt`, listed above.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-6-1-draft-queueing-painted--w120.txt` | `draft` | 18.6.1, `-> hello queue draft` typed at the desk, label and body painted |

## Claude Code Authentication box (2.1.307, 2.1.309 and 2.1.310, issue 542)

The box Claude Code draws above its live input box while its `awsAuthRefresh` command runs, filled with
what the command prints. The 2.1.307 capture comes from a Herdr pane (SGR truecolour, no OSC 8), cut to
the last status row. The 2.1.309 captures come from detached tmux panes running a stand-in command that
prints device-code style output with fake codes (`ABCD-EFGH`) and `example.awsapps.com` addresses: tmux
256-colour SGR, OSC 8 hyperlinks around the addresses (Herdr strips them), and trailing blank rows cut.
tmux's own `tmux focus-events off` hint stays under the statusline as a third status row.

The three 2.1.310 captures come from a private tmux pane 52 columns wide, with the same kind of stand-in
command, after a message (`hi`) was sent while the box was up: Claude Code then draws its turn spinner row
between the box's bottom edge and the input box's rule, with a blank row on each side of it. The temporary
folder in the header was replaced with a same-length placeholder.

The files are named for the width they were drawn at, which is the input box's rule, not the box's own
edge: `output--w61` is a 61-wide edge (57 content cells) and `output--w120` a 113-wide edge (109 content
cells) on a 120-column pane. Every path that showed this machine's temporary folder in Claude Code's
header was replaced with a neutral path of the same length, and the `…`-shortened copy of it with the
same characters, so no rule or box width moves.

| Fixture suffix | State |
| --- | --- |
| `v2307-auth-refresh-output--w61` | Filled box, both mid-word breaks (`ABCD` / `-EFGH`, `https://ex` / `ample...`) |
| `v2307-auth-refresh-before-output--w61` | Title-only box before the command prints: three rows, 18 cells wide (the box shrinks to its title), over the 61-wide input rule |
| `v2309-auth-refresh-output--w40` | Filled box, 36 content cells: two addresses broken next to a `/` one column short of the edge (`.../start/#` / `/device?...`, 35 of 36) among the mid-word breaks that fill the row |
| `v2309-auth-refresh-output--w52` | Filled box, 48 content cells: an address broken right after a `/` one column short of the edge (`https://example.awsapps.com/` / `start/#/...`, 47 of 48) beside two mid-word breaks |
| `v2309-auth-refresh-output--w64` | Filled box, 60 content cells: three addresses broken mid-word at the last column (`https://examp` / `le...`, `https://example.awsapps` / `.com/...`, `.../lat` / `est/...`) |
| `v2309-auth-refresh-output--w120` | Filled box, no break: four addresses, a 113-wide edge on a 120-column pane |
| `v2309-auth-refresh-locked--w{52,80,120}` | Another Claude Code process runs the command: text only, no address |
| `v2310-auth-refresh-before-output-spinner--w52` | Title-only box after a message was sent, `✢ Whirlpooling… ` (no timer yet) under it: a turn runs, and the surface reads it free because the running sign needs the timer |
| `v2310-auth-refresh-output-spinner--w52` | Filled box, 48 content cells, `✶ Garnishing… ` (no timer yet) under it: the same free read of a running turn |
| `v2310-auth-refresh-output-spinner-timer--w52` | Filled box, `✻ Moonwalking… (49s)` under it: the timer is drawn, and the surface reads the turn as running |

Claude Code 2.1.328 titles the same box `Sign-in` (issue 816), and a macOS capture of it draws the spinner
frame `✳` where these captures draw `*`. There is no pane fixture for it yet: the report's two captures
(120 and 52 columns) came with their ANSI stripped, so `auth-box.test.ts` rebuilds them row for row. Add
them here, with their labels, once an ANSI capture exists.

## Codex Ultra prompt glyph (derived 2026-10-29, issue 615)

Codex 0.164.0 and 0.165.0 draw the composer prompt as `»` (U+00BB) at Ultra effort and `›` (U+203A) at Max. The first two fixtures below are **derived, not captured**: each is a copy of the named original with ONLY the composer row's leading `›` swapped for `»`. Every other byte is unchanged. They stay because the tests pair each with its `›` original and prove the glyph is the only difference. The last two are the reporter's real captures from the issue (see below).

| Fixture | State | What it shows |
| --- | --- | --- |
| `codex--v0165-ultra-empty--w120.txt` | `idle` | Derived from `codex--v0164-queue-done--w120.txt`: the empty dim `» Ask Codex to do anything` composer under a finished turn (the `› ` echoes in the transcript stay as they were), status row and hint row. Both readers must find the box and report it empty and free |
| `codex--v0165-ultra-draft.txt` | `draft` | Derived from `codex--v0156-headless-draft.txt`: the draft `» hello from the phone probe` over the status row. The draft must read back |
| `codex--v0165-ultra-empty--w170.txt` | `idle` | **Real capture.** The reporter's Codex 0.165.0 pane on issue 615 (GPT Ultra, model `GPT-6.1-Sol ultra fast`, purple `»` prompt): empty dim `» Ask Codex to do anything` composer on a filled grey band, the long status row (`GPT-6.1-Sol ultra fast · ~ · Context 1% used · weekly 90% left ...`), and a hint row with `? for shortcuts` and `⚠ 2 warnings · f2 to view`, under the welcome header and blank rows. Both readers must find the box and report it empty and free |
| `codex--v0165-ultra-draft--w170.txt` | `draft` | **Real capture.** The same pane with the draft `» Hello, test draft` typed and not sent; the hint row shows only the `⚠ 2 warnings · f2 to view` notice. The draft must read back as `Hello, test draft` |

The two `--w170` files came from the reporter of issue 615 (@Skydev0h): `herdr pane read --source visible --format ansi`, 170 columns by 82 rows, the working directory `~`, nothing sensitive. They are stored as read, with the transport CRLF line ends and the SGR bytes untouched.

## Codex 0.166.0 logo and warning row (captured 2026-10-29, harness lab drift, scratch tmux, 120 by 40)

Codex 0.166.0 draws a 17-row braille logo over an EMPTY box when the pane has 32 rows or more. It goes at the first
character in the box and comes back after Backspace, on a fresh start and on plain `codex`, and it is absent at 31 rows
or fewer. Any `-c` override also adds `⚠ 1 warning · f2 to view` to the footer ("command-line configuration overrides
... requires embedded mode"); once the box holds text, the `? for shortcuts` hint goes and the warning stays alone on
its row. The harness lab's probed send was refused `probe_failed` until `idle.volatile.below.hints` named that row. A
message's probe on Codex reads only the box and the rows under it, so the logo never reached it; a command's probe also
compares the rows above, where `idle.volatile.above.losesText` already lets the logo go.

Taken with `tmux capture-pane -p -e` in a private tmux server (`tmux -L`), isolated `HOME` and `CODEX_HOME`, no Herdr.
The `art-*` and `warning-*` files come from the lab's manual run; `art-backspace` from a second session of the same
version, read right after the probe's Backspace (only its colour depth differs from `art-empty`). The lab's folder was
replaced with `/home/demo/sandbox/collie-labs/codex-v0166-logo-arts/project`, a path of the same length.

| Fixture | State | What it shows |
| --- | --- | --- |
| `codex--v0166-art-empty--w120.txt` | `idle` | Header, the logo, the empty dim `› Ask Codex to do anything` box, the status row and `← for agents · ? for shortcuts` |
| `codex--v0166-art-typed--w120.txt` | `draft` | `x` typed: the logo and the hint row are gone, the box and the status row stand where they were |
| `codex--v0166-art-backspace--w120.txt` | `idle` | After Backspace: the logo and the hint row are back |
| `codex--v0166-warning-art-empty--w120.txt` | `idle` | Started with a `-c` override: the logo, the empty box, and `? for shortcuts` with `⚠ 1 warning · f2 to view` after wide spacing |
| `codex--v0166-warning-typed--w120.txt` | `draft` | `x` typed: the logo is gone, and `⚠ 1 warning · f2 to view` stands alone on the footer row |

## Codex 0.171.0 after a goal that ended achieved (captured 2026-11-22, issue 847, tmux, 120x40)

After a `/goal` that Codex marked achieved, the footer row holds `← for agents · ? for shortcuts` at the left and, at
the right edge, `Goal achieved (Ns)`; started with a `-c` override it also holds `⚠ 1 warning · f2 to view` after it.
Once the box holds a character Codex hides the shortcut text and leaves the right segment alone, in the same place, no
word added or changed; Backspace brings the row back as it was. The seconds count did not move in any read, also 30 s
later. The segment matches no hint pattern, so the probe counted one more row under the box and every send was held,
then refused `probe_failed`, until `idle.volatile.below.losesText` let a hint row lose words.

Taken with `tmux capture-pane -e -p` on a scratch tmux socket. The probed reads were taken 100 ms, 400 ms and 2 s
after the probe character and were alike; the files keep the 100 ms one. The backspace reads match the idle reads byte
for byte. The lab's folder was replaced with `~/sandbox/codex-v0171-goals/project`, a path of the same length; nothing
else was changed.

| Fixture | State | What it shows |
| --- | --- | --- |
| `codex--v0171-goal-achieved-empty--w120.txt` | `idle` | Plain `codex`: the achieved goal, the empty dim box, the status row, and the hint row with `Goal achieved (2s)` at its right edge |
| `codex--v0171-goal-achieved-probe--w120.txt` | `draft` | The probe character `⌁` in the box: only `Goal achieved (2s)` stays on the footer row, in the same place |
| `codex--v0171-goal-achieved-backspace--w120.txt` | `idle` | After Backspace: the same as the idle read |
| `codex--v0171-goal-achieved-warning-empty--w120.txt` | `idle` | Started with a `-c` override: the hint row with `Goal achieved (1s) · ⚠ 1 warning · f2 to view` at its right edge |
| `codex--v0171-goal-achieved-warning-probe--w120.txt` | `draft` | The probe character in the box: only `Goal achieved (1s) · ⚠ 1 warning · f2 to view` stays, in the same place |
| `codex--v0171-goal-achieved-warning-backspace--w120.txt` | `idle` | After Backspace: the same as the idle read |

## herdr-core corpus (captured 2026-10-30, M78 spec 04, hc 0.1.14, Claude Code 2.1.314, pi 1.3.0, omp 18.6.1)

The first captures taken through a bridge on `COLLIE_MUX=herdr-core`: a scratch core (`HC_SESSION=m78-lab`,
its own `HC_SOCKET`), a scratch bridge from the worktree, and each harness in a named core terminal,
read with `scripts/capture-fixture.sh` (`/api/pane/:id?lines=300`). **Plain text, no escape byte at all**:
the core's `terminal.read` hands out text only (HC_API.md), so a grey hint, a ghost completion or an
inverse selection looks like any other text here. The core's history keeps a screen the harness redrew,
so several files start with an older screen (an earlier slash list, a repeated welcome banner) above the
live one; that is what the phone reads on a core, and it is kept.

Width: a terminal started over the API is 200 x 120, and the last ACTIVE viewer sets the size, so each
capture ran while a viewer of the named size (`--w120`: 120 x 40, `--w60`: 60 x 40) was attached from a
pty; after the viewer leaves the core puts the terminal back to 200 x 120. Claude ran on Haiku with
`--permission-mode default` and a scratch `CLAUDE_CONFIG_DIR`; pi and omp called a local fake model (no
spend). pi carries its stock `examples/extensions/question.ts`. Drafts were typed through the bridge's
reply route (`submit: false`, the core's framed attach), the two paragraphs with `ctrl+j` between.
Privacy: the user name in the lab paths became `alice` (same length), and omp's clipped copy of it
before `/.cache` the matching `…e/.cache`; no other private text was on screen. The lab is
`experiments/herdr-core-coverage/lab/` in the workspace, the findings `04-live-lab.md` there.

| Fixture | State | Reads as (current reader) |
| --- | --- | --- |
| `claude--v21314-core-idle--w120.txt` | A fresh session, empty box, no `Try "…"` hint (the hint did not come up in the lab) | composer, empty, free |
| `claude--v21314-core-idle--w60.txt` | The same at 60 columns, after a cleared draft | composer, empty, free |
| `claude--v21314-core-draft--w120.txt` | `collie core draft probe` typed | composer, draft read back |
| `claude--v21314-core-draft--w60.txt` | The same at 60 columns; the banner's path is shortened to `/…/` | composer, draft read back |
| `claude--v21314-core-draft-two-paragraphs--w120.txt` | Two paragraphs with an empty row between, `ctrl+g to edit in nano` on the status row | composer, draft (both paragraphs, joined) |
| `claude--v21314-core-working--w120.txt` | One second into a turn, `✽ Synthesizing… (1s · thinking)`, a tip row, `esc to interrupt` | running |
| `claude--v21314-core-permission--w120.txt` | `Bash command` card for `touch probe.txt`, four options, `Esc to cancel · Tab to amend`; history above holds an older slash list | permission ask, four options |
| `claude--v21314-core-permission--w60.txt` | The same card at 60 columns, option 2 and 3 wrapped | permission ask, four options |
| `claude--v21314-core-ask--w120.txt` | AskUserQuestion `Which colour do you prefer?`, Red, Green, Blue, `Type something.`, `Chat about this` | question ask, four options |
| `claude--v21314-core-menu-model--w120.txt` | `/model` menu, `❯ 5. Haiku ✔`, effort row, `Enter to set as default · s to use this session only · Esc to cancel` | menu ask |
| `claude--v21314-core-slash-list--w120.txt` | `/` typed: the whole command list under the box, `❯` on `/add-dir` | draft `/`, modal unreadable (the TUI's slash-all captures read unknown or none) |
| `pi--v130-core-idle--w120.txt` | Empty editor; pi's two offline warnings (no `fd`, no `rg` on the lab PATH) above | composer, empty, free |
| `pi--v130-core-draft--w120.txt` | `collie core draft probe` typed | composer, draft read back |
| `pi--v130-core-working--w120.txt` | A held turn, `── ⠧ Working ──` on the top rule | running |
| `pi--v130-core-question--w120.txt` | The stock `question` tool: Red, Green, Blue, `4. Type something.`, `>` on 1, `↑↓ navigate • Enter to select • Esc to cancel` | question ask with three options, walk (M78 spec 07: read by text on a read with no styling; it read unreadable before) |
| `pi--v130-core-question-moved--w120.txt` | The same question after two Down presses through the bridge's keys route: `>` on 3 (M78 spec 07 lab, the lab path's user name replaced) | question ask with three options, walk from 3, pair |
| `omp--v1861-core-idle--w120.txt` | Banner, update notice, the status rule and the empty `╰─` row | composer, empty, free |
| `omp--v1861-core-draft--w120.txt` | `collie core draft probe` typed; omp draws a grey ghost completion `s` after it, which the plain text cannot tell apart | composer, draft `collie core draft probes` (**wrong text**: the true draft ends in `probe`) |
| `omp--v1861-core-working--w120.txt` | A held turn, `⎋ Working…`, the spinner in the status rule | running |

On the bridge itself omp 18.6.1 reads as a **shell** on herdr-core: it sends no OSC 7501 status, and
the core adapter names an agent only from that report, so the omp profile above is not applied live.

### Local Gentle Shell 4.5.1 float editor (2026-11-02)

`pi--v140-gentle-float-*--w100.txt` were captured without editing from an isolated
Gentle Shell 4.5.1 / Pi 1.4.0 pane on herdr-core 0.1.16, attached at 100 columns
and 30 rows. An input extension consumed messages before any model call. The
captures cover an empty editor, a draft, a multiline draft and a test selector
with its pointer on both choices. No operator conversation is included.

The two `quote-rail` captures are derived, not captured: three ` ▎ ` rows, the left rail of
a quoted block, replace three transcript rows of a stock capture. They prove that the float
editor's frame never claims a rail in the transcript (issue 660 review, 2026-11-03).

| Fixture | Derived from | Reads as |
| --- | --- | --- |
| `pi--v110-stock-idle-quote-rail.txt` | `pi--v110-stock-idle.txt`, rows 4 to 6 | composer, empty, free: the stock box, the quote is transcript |
| `pi--v130-core-question-quote-rail--w120.txt` | `pi--v130-core-question--w120.txt`, rows 19 to 21 (blank before) | question ask, not free: no float editor |

## Claude Code 2.1.306 exit dialog with background work (captured 2026-11-05)

`/exit` in a disposable 110-column pane with one `sleep 600` background shell, the marker walked down
with one Down each. Privacy: the working directory, the model and plan row and the turn's status row
were replaced with neutral text. The bytes from the dialog's rule to the end are as captured.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--background-work-exit-1.txt` | `❯` on `1. Exit and stop tasks` | menu, Confirm and Cancel |
| `claude--background-work-exit-2.txt` | `❯` on `2. Move to background and exit` | menu, same identity, new signature |
| `claude--background-work-exit-3.txt` | `❯` on `3. Stay` | menu, same identity, new signature |

## Claude Code 2.1.318 `/model` picker under the usage notice (captured 2026-11-06)

`/model` in a disposable 120-column, 40-row pane in the first seconds of a session, read from the live
dev lane (8788) while the picker showed the unread-dialog card. The weekly-limit notice fills the
picker's top edge row from end to end, and only one `▔` is left at its far right (119 columns, one
leading space). It stays for 1.5 to 5 s and goes away. Privacy: nothing private was on screen; the
folder is a lab folder.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2318-model-picker-usage-notice-edge--w120.txt` | `/model` menu, `❯` on `2. Opus 5.5 ✔`, ten rows, effort row, the notice row as the edge | menu, the signature starts under the notice row |

## Codex 0.166.0 on herdr-core (captured 2026-11-05, hc 0.1.14, the Codex report of 2026-11-05)

A Codex user on Collie 1.26.1 saw the unread-dialog card after every send. These are the screens that
showed it, read the way the bridge reads a core terminal (`terminal.read`, plain text, no escape byte):
a scratch core with its own `HC_SOCKET`, Codex 0.166.0 in a scratch folder, a viewer of 120 by 40
attached from a pty while each read ran. The legacy reader took no status row without its paint, so it
found no box on any of them, and while a turn ran `esc to interrupt` stood in the last rows and the card
came up. Privacy: the user name in the lab path became `alice` (same length); no other private text was
on screen.

| Fixture | State | What it shows |
| --- | --- | --- |
| `codex--v0166-core-working--w120.txt` | `running` | The turn before it (`Worked for 1s`), the new message, `• Working (7s • esc to interrupt) · 1 background terminal running`, the empty box, the status row and `← for agents · ? for shortcuts` |
| `codex--v0166-core-idle--w120.txt` | `idle` | The same pane after the turn (`Worked for 11s`), the empty box, the status row and the hint row |
| `codex--v0166-core-draft--w120.txt` | `draft` | `collie core draft probe` typed in the box, the status row last and no hint row |

## pi 1.5.0 on herdr-core, a model with no price (captured 2026-11-06, hc 0.1.18)

pi prints the session cost in its footer only when the model has a price in `models.json` (or runs on a
subscription); the context usage (`0.4%/272k (auto)`) is always printed. A pi whose models carry no price
therefore draws a stats row with no `$`, and the herdr-core reader, which found pi's status rows by the
cost, took every dialog of such a pi for unreadable. The capture is pi's example `permission-gate.ts`
(pi 1.5.0) asking about `chmod 777 gate-probe.txt`, in a disposable 200 x 40 terminal of an isolated
herdr-core session, read through the bridge (`scripts/capture-fixture.sh`). The working directory is a
scratch path with no user name. Privacy: the model label at the end of the stats row was replaced with
neutral text of the same length (`(local) example-model • max`); nothing else was changed.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v150-core-permission-gate-no-cost--w200.txt` | `⚠️ Dangerous command:` over `chmod 777 gate-probe.txt`, `Allow?`, `→ Yes` / `No`, `↑↓ navigate  enter select  escape/ctrl+c cancel`; stats row `↑1.0k ↓45 0.4%/272k (auto)` with no cost | question ask, Yes / No and Cancel, walk |

## pi with `❯` in column 0 of its own editor, a newline draft (issue 722)

The reporter's extension keeps pi's editor and its two rules and puts `❯ ` in column 0 on the first input
row, in the border colour; the rows under it keep two columns of lead. A draft typed with newlines then
lines up under the glyph like a pointed list between two rules, and every send stopped at "Enter was not
pressed". `pi--v150-gentle-quiet-two-line-draft.txt` is the screen of the report, plain text as the
report card printed it (pi 1.5.0, herdr). The `pi--v130-quiet-prompt-*` captures are a repro of the same
editor (an extension that subclasses `CustomEditor` and prefixes its rows), on pi 1.3.0, the version on
the capture host, in a disposable 140 x 40 tmux server with `PI_SKIP_VERSION_CHECK=1` and no model
configured, read with `tmux capture-pane -e -p`. Privacy: the install path in pi's no-model warning was
replaced with neutral text of the same length; the working directory is a scratch path.

| Fixture | State | What it shows |
| --- | --- | --- |
| `pi--v150-gentle-quiet-two-line-draft.txt` | `draft` | The report's screen: two widget boxes at column 138, blank rows, the rule, `❯ a`, `  Olá`, the rule. No styling, so no caret cell: the box stays a list, unreadable, never free |
| `pi--v130-quiet-prompt-two-line-draft--w140.txt` | `draft` | `❯ a`, then `  Olá` with pi's caret cell (`ESC[7m` space) after it. Reads as the draft `a Olá` (`frame.draftCaret`) |
| `pi--v130-quiet-prompt-three-line-draft--w140.txt` | `draft` | A third row, `  tudo bem`, the caret cell after it |
| `pi--v130-quiet-prompt-three-line-cursor-up--w140.txt` | `draft` | The same draft after `Up Up`: the caret cell on the prompt row, after `a` |
| `pi--v130-quiet-prompt-settings--w140.txt` | `dialog` | `/settings` over the same editor: a search field with its own caret cell, a `→` pointer and a key hint. Stays a dialog |

## omp 18.17.0, `/switch` and `/usage` on a phone (captured 2026-11-06, 120 columns by 40 rows, herdr 0.9.5)

A reviewer reported that Collie's Chat view does not show `/usage` and `/switch` properly with omp. Each
screen was read as the bridge reads it (`GET /api/pane/<id>`, escape codes kept) from a lab pane in a lab
folder, with dummy provider keys, so the picker lists the whole catalog and no model turn ran. The `nerd`
captures use `symbolPreset: nerd` in the lab config. Privacy: the folder shows as `~/.cache/collie-lab/...`,
the account on the usage screen is the made-up `lab-user@example.invalid` (a stored login with a dummy
token, so omp printed `unavailable` for its usage), and nothing else private was on screen.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-17-0-switch--w120.txt` | `dialog` | `/switch` in the `unicode` preset: three recents, the rule, the pointer on the current `anthropic/claude-opus-5-5 ●`. Lifts (switch.ts) |
| `omp--v18-17-0-nerd-switch--w120.txt` | `dialog` | The same picker in the `nerd` preset: `U+F002` search icon, `U+F054` pointer, `U+F111` dot, `U+EE9C` and `U+E70F` badge icons, `U+F0311` and `U+F12B7` keycaps in the footer. Before the `nerd` preset was read it declined and showed the unread-dialog card. Lifts |
| `omp--v18-17-0-nerd-switch-moved--w120.txt` | `dialog` | One `Down` later: the pointer on `claude-fable-5-1`. The walk pair of the capture above |
| `omp--v18-17-0-nerd-switch-search--w120.txt` | `dialog` | `opus-5` typed in the `nerd` picker: seven results, no rule. The way out reads `Clear search` |
| `omp--v18-17-0-usage-dashboard--w120.txt` | `dialog` | `/usage`: a full-screen `╭─ Usage` box on the alternate screen, one account row (`unavailable`), a 53-week activity heatmap, about twenty blank rows, then `r refresh · ⏎ details · ⎋ close`. No grammar lifts it: it stays raw and takes the unread-dialog card with its Escape. The cues read `⎋ close` and, since 2026-11-06, `⏎ details` |

## pi 1.5.0 in its default theme on Herdr (captured 2026-11-06, 119 columns, herdr 0.9.5)

pi's default theme (no `theme` in `settings.json`, pi's "system" theme) paints with the terminal's own 16
colours, and it gives the footer rows (working directory, usage and model) faint (SGR 2) and no colour at
all. The pi reader asked every footer row for a colour or a rule, so a dialog on that theme came back
unreadable, and a phone could not tap it, although the same screen with the codes removed read fine. Pi's
rgb themes (`dark`, `light`) colour the footer and were never affected. The capture is pi's example
`permission-gate.ts` asking about `chmod 777 gate-probe.txt`, in a pane of a real Herdr 0.9.5 session
(command line version), read through the bridge with colour (`GET /api/pane/<id>?lines=22`, the last 22
rows, which is why the first rows are the tail of the tool call box). The working directory is a scratch
path with no user name. Privacy: the model label at the end of the stats row was replaced with neutral text
of the same length (`(local) example-model  • max`); nothing else was changed.

| Fixture | State | Reads as |
| --- | --- | --- |
| `pi--v150-herdr-system-theme-permission-gate--w119.txt` | `dialog` | `⚠️ Dangerous command:` over `chmod 777 gate-probe.txt`, `Allow?`, `→ Yes` / `No`, the hint row; the dialog rows are coloured (`38;5;5`), the three footer rows (`/private/tmp/...`, `↑1.0k ↓59 0.4%/272k (auto)`, model) are only faint. Lifts: question with Yes, No and Cancel, walk |

## Codex 0.166.0 and 0.167.0 dialogs behind the trouble tally (captured 2026-11-07)

The daily ping of 2026-11-07 counted 13 unread-dialog cards on `codex@0.167.0/herdr` from one solo
install. A lab Codex 0.167.0 (and 0.166.0 beside it) ran in a Herdr pane of 120 and of 80 columns, 61
rows, with its own `CODEX_HOME` holding the SessionStart hook Herdr's Codex integration installs. Every
running turn read (composer found, no card); these screens did not. Privacy: the lab folder became
`/tmp/collie-codex-lab`, and the command center's detail pane keeps only `/tmp/` and the folder's name.

| Fixture | State | Reads as |
| --- | --- | --- |
| `codex--v0166-trust--w120.txt` | 0.166.0 folder trust, `2. Back to Agent Command Center`, `enter continue · esc back` | prompt-select, trust |
| `codex--v0167-trust--w120.txt` | The same on 0.167.0 | prompt-select, trust |
| `codex--v0167-trust--w80.txt` | The same at 80 columns, the paragraph on four rows | prompt-select, trust |
| `codex--v0167-hooks-review--w120.txt` | `Hooks need review`, three rows, `›` on `1. Review hooks`, `enter confirm · esc skip` | prompt-select, trust (HOOKS_NOTES.md) |
| `codex--v0167-hooks-review--w80.txt` | The same at 80 columns | prompt-select, trust |
| `codex--v0167-hooks-review-moved--w80.txt` | The same after one `Down`, `›` on `2. Trust all and continue` | prompt-select, trust; the walk pair |
| `codex--v0167-resume-tall--w120.txt` | `/resume` with one session: the title on row 1, the footer on rows 59 and 60 | menu (the title used to be out of reach) |
| `codex--v0167-working--w120.txt` | A turn running: `• Working (4s • esc to interrupt) · 1 background terminal running`, the box, the status row, `← for agents · ? for shortcuts` | raw, composer found, no card |
| `codex--v0167-command-center--w120.txt` | The agent command center, one task, a detail pane, `? help  esc back  ↑/↓ move  enter open  n new` | the unread-dialog card, by design |

## Codex status row wrapped on a narrow pane (constructed 2026-11-23, issue 838, NOT captured)

These four screens are **constructed, not captured**. A Codex report of a pane about 56 columns wide
showed the status row under the box wrapped onto two rows, and no capture of that layout exists yet: it
needs a Codex login at a narrow width. Each file is a committed capture of ours with only its layout
changed, so the reader can be tested on the shape until a real capture replaces it. The report gave the
shape and nothing else: the row breaks greedily, after a hyphen inside the path, and the next row starts
in column 2 with the rest of the path, ` · ` and the segments after it. No text of the report is in
them. Transcript rows wider than the new width wrap the same way, under a two-column indent. The width
is in the name.

| Fixture | Built from | State | Reads as |
| --- | --- | --- | --- |
| `codex--v0166-core-idle-status-wrap--w56.txt` | `codex--v0166-core-idle--w120.txt` | `idle`: the empty box, the status row on two rows, `← for agents · ? for shortcuts` | composer, empty, free |
| `codex--v0166-core-draft-status-wrap--w56.txt` | `codex--v0166-core-draft--w120.txt` | `draft`: `collie core draft probe` typed, the two status rows last | composer, draft read back |
| `codex--v0166-core-working-status-wrap--w56.txt` | `codex--v0166-core-working--w120.txt` | `running`: the message and the `• Working` row wrapped too, the empty box, two status rows, the hint row | running, composer empty |
| `codex--v0167-working-status-wrap--w39.txt` | `codex--v0167-working--w120.txt` | `running`, styled: the transcript cut to the `• Working` row, the filled box rows cut to 39 columns, the status row broken inside `/tmp/collie-codex-lab` | running, composer empty |

At 56 columns the 0.167 status row would break at a space and leave `calc.py` alone on its row, which
never had the bug, so that screen is cut to 39 columns, where the break falls inside the path. Before
`idle.frame.bottomWraps` none of the four had a box, and the Codex adapter showed the unread-dialog card
on the 56-column working screen. Tests: `web/src/lib/surface/frame.bottom-wraps.test.ts`,
`web/src/lib/harness/codex/status-wrap.test.ts`, `bridge/surface/protocol.codex-status-wrap.test.ts`.

## Claude Code 2.1.322 on macOS: `⏺ main` background-agents footer (captured 2026-11-11)

On macOS, stock Claude Code 2.1.322 draws the background-agents footer header with `⏺` (`U+23FA`,
`  ⏺ main` and `❯ ⏺ main`) where Linux draws `●` (`U+25CF`, `  ● main` and `❯ ● main`). Captured in a
disposable 80 x 45 tmux server (`tmux -f /dev/null`) running stock `claude --setting-sources ""` with an
empty `CLAUDE_CONFIG_DIR` (`{"hasCompletedOnboarding":true}` only; no hooks, plugins or statusline), read
with `tmux capture-pane -e -p`. Privacy: the scratch folder prefix on row 3 was replaced with neutral text
of the exact same length (`00000000-0000-0000-0000-000000000000/sample-lab`); nothing else was changed.

| Fixture | Source | What's in it |
| --- | --- | --- |
| `claude--v2322-macos-agents-panel-working--w80.txt` | Captured during the turn that started two background `Agent` calls (`tmux capture-pane -e -p`) | Running turn (`✽ Sprouting… (5s · ↓ 267 tokens)`), empty box, two status rows (`⏸ manual mode on · esc to interrupt · ← for agents · ↓ to manage`, `◐ medium · /effort`), blank row, `  ⏺ main`, two `◯ general-purpose` rows truncated with `…`. Reads `running` |
| `claude--v2322-macos-agents-panel-focused--w80.txt` | Same tmux pane after the turn finished, after pressing `Down` (`tmux send-keys Down`) | `✻ Waiting for 2 background agents to finish`, empty box, `↑/↓ to select` + `◐ medium · /effort`, blank row, `❯ ⏺ main`, two `◯ general-purpose` rows. Reads `idle` |
| `claude--v2322-macos-agents-panel-idle--w80.txt` | Second disposable 80 x 45 tmux lab run (`demo-project3`), captured idle after READY | `✻ Waiting for 2 background agents to finish`, empty box, two status rows, blank row, `  ⏺ main` (rendered as three bold spans) and two `◯ general-purpose` rows. Reads `idle` |

## `/login` sign-in screens (captured 2026-11-15, Claude Code 2.1.325, pi 1.3.0, omp 18.6.1, 61 columns)

The sign-in method lists, the sign-in panel with its address, and its code field, on all three. Captured
in a scratch tmux server (`tmux -L loginlab -f /dev/null`) with empty config folders (`CLAUDE_CONFIG_DIR`
holding `{"hasCompletedOnboarding":true}` only, `PI_CODING_AGENT_DIR` with an empty `auth.json`), and
`BROWSER=/usr/bin/true`. No login was completed: every code typed is made up (`FAKE…`), and a submitted one
was refused. Privacy: every `state` and `code_challenge` value is `X` of the same length (the OSC 8 link
targets that carried them too are gone), and the home folder is `/home/demo/user`. Read by
`lib/surface/sign-in.test.ts` and `bridge/surface/protocol.sign-in.test.ts`.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2325-login-methods--w61.txt` | `Select login method:`, three rows, `Esc to cancel` under a `─` rule | prompt-select, digit keys (login-methods.ts) |
| `claude--v2325-login-console-methods--w61.txt` | `How do you want to sign in?` after `2`, three rows with Go back | prompt-select, digit keys |
| `claude--v2325-login-url--w61.txt` | The address from column 0, `  Paste code here if prompted >` | box-text sign-in card; field secret, empty |
| `claude--v2325-login-url-typed--w61.txt` | A short code typed: `*` but the last six | field secret, draft `***************ESTATE` |
| `claude--v2325-login-url-typed--w120.txt` | The same at 120 columns | field secret, draft |
| `claude--v2325-login-console-url--w61.txt` | The Console address | sign-in card; field secret |
| `claude--v2325-login-console-url-pasted--w61.txt` | A long code pasted: a row of `*` cut with `…` | field secret, draft |
| `claude--v2325-login-bad-code--w61.txt` | `OAuth error: … Press Enter to retry` | no field, no card |
| `pi--v130-login-methods--w61.txt` | `Select authentication method:` | prompt-select |
| `pi--v130-login-providers--w61.txt` | The provider search list, `→ Anthropic`, `(1/9)` | raw (not lifted) |
| `pi--v130-login-methods-moved--w61.txt` | The same after one `Down`, `→` on `Sign in with an API key` | prompt-select; the walk pair |
| `pi--v130-login-anthropic-methods--w61.txt` | `Select Anthropic login method:` | prompt-select |
| `pi--v130-login-anthropic-methods-moved--w61.txt` | The same after one `Down`, `→` on `Copy code login (headless)` | prompt-select; the walk pair |
| `pi--v130-login-browser-url--w61.txt` | The panel between the editor's rules, the address one cell in | sign-in card; field secret, empty |
| `pi--v130-login-browser-url-typed--w61.txt` | A code typed, shown as typed | field secret, draft |
| `pi--v130-login-headless-url--w61.txt` | Copy code login: `Paste the code Anthropic shows after you sign in:` | sign-in card; field secret |
| `pi--v130-login-headless-pasted-long--w61.txt` | A long text pasted: the field scrolled to its end | field secret, draft is the end |
| `pi--v130-login-api-key--w61.txt` | `Enter Anthropic API key`, `> ` | sign-in card (no link); field secret |
| `pi--v130-login-api-key-typed--w61.txt` | A made-up key typed | field secret, draft |
| `pi--v130-login-bad-code--w61.txt` | `Error: Failed to login to Anthropic: OAuth state mismatch`, the editor back | the editor, no field |
| `omp--v18-6-1-login-providers--w61.txt` | `Select provider to login` | raw (not lifted) |
| `omp--v18-6-1-login-url--w61.txt` | `╭─ Login to Anthropic (Claude Pro/Max) ─╮`, the address, the local shortcut, `│ > ` | sign-in card titled by the box; field secret |
| `omp--v18-6-1-login-url-typed--w61.txt` | A code typed, shown as typed | field secret, draft |

## The first run's sign-in screens (captured 2026-11-15, Claude Code 2.1.325, 40, 61 and 120 columns)

Claude Code started with an EMPTY config folder shows its onboarding instead of `/login`: the theme step,
then the same method lists and the same code field, with no rule, no `Login` title and no `Esc to cancel`
(Esc does nothing on any of these screens). Captured in a scratch tmux server (`tmux -L first-run-lab -f
/dev/null`, 40 rows) with an empty `CLAUDE_CONFIG_DIR`, a scratch `HOME` and `BROWSER` set to a script
that only logs that it was called (Claude Code calls it once per address). No login was completed: every
code typed is made up (`FAKE…`) and none was submitted. Privacy: every `state` and `code_challenge` value
is `X` of the same length, and the OSC 8 link targets are gone. Not captured, because they need a
finished login: the screens after sign-in (security notes, terminal setup, folder trust). Read by
`lib/surface/sign-in.test.ts` and `bridge/surface/protocol.sign-in.test.ts`.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2325-first-run-theme--w61.txt` | `Let's get started.`, `Choose the text style…`, seven unnumbered rows, `❯ ✔ Dark mode`, a diff preview, no footer | the first-run theme grammar (claude/first-run-theme.ts): a choice card of the seven rows, a tap walks the `❯` with Down or Up and sends Enter (measured live 2026-11-16: the list clamps at both ends, Enter accepts the pointed row, digits and Esc do nothing); the diff preview is not an option. The profile's `idle.dialogRows` still names `Let's get started.` |
| `claude--v2325-first-run-theme--w40.txt` | The same at 40 columns, no art | the same choice card |
| `claude--v2325-first-run-theme-moved--w61.txt` | After one `Down`: `❯` on `Light mode`, the preview recoloured | the same choice card, the walk counted from `Light mode`; its walk pair with the w61 capture |
| `claude--v2325-first-run-methods--w61.txt` | Under the art, `Select login method:`, three rows, nothing under them | prompt-select, digit keys, no caption (login-methods.ts) |
| `claude--v2325-first-run-methods--w40.txt` | The same at 40 columns: `Welcome to Claude Code v2.1.325` and no art | prompt-select |
| `claude--v2325-first-run-methods--w120.txt` | The same at 120 columns | prompt-select |
| `claude--v2325-first-run-methods-moved2--w61.txt` | `❯` on option 2 | prompt-select, the same options |
| `claude--v2325-first-run-methods-moved3--w61.txt` | `❯` on option 3 | prompt-select, the same options |
| `claude--v2325-first-run-console-methods--w61.txt` | After `2`: `Anthropic Console account`, `How do you want to sign in?`, Go back | prompt-select |
| `claude--v2325-first-run-thirdparty-methods--w61.txt` | After `3`: `Using 3rd-party platforms`, four rows, a `Foundry:` row under them | the unread-dialog card (no question) |
| `claude--v2325-first-run-url--w61.txt` | After `1`: the address from column 0, ` Paste code here if prompted >` from column 1 | box-text sign-in card; field secret, empty |
| `claude--v2325-first-run-url--w40.txt` | The same at 40 columns, the address on thirteen rows | sign-in card; field secret |
| `claude--v2325-first-run-url--w120.txt` | The same at 120 columns | sign-in card; field secret |
| `claude--v2325-first-run-console-url--w61.txt` | The Console address after `2`, `1` | sign-in card; field secret |
| `claude--v2325-first-run-url-typed--w61.txt` | 21 characters typed: `***************ESTATE` | field secret, draft |
| `claude--v2325-first-run-url-typed--w40.txt` | The same 21 at 40 columns: `********`, `********`, `STATE` (the last row shows at most its own characters clear) | field secret, draft wrapped |
| `claude--v2325-first-run-url-pasted--w61.txt` | 99 characters: three rows of 29 `*`, then `******ateEND`, 31 columns in, never cut | field secret, draft wrapped |
| `claude--v2325-first-run-url-pasted--w120.txt` | 132 characters at 120 columns, two rows | field secret, draft wrapped |
| `claude--v2325-first-run-url-fullscreen--w{61,80,120,200,219}.txt` | Lab 2026-11-16 (M102 spec 09): a `shared` account folder the bridge made, whose linked settings set `tui: "fullscreen"`, started in a scratch `sign-in` folder. The same screen, plus a hint row `Hold Shift (Option in iTerm2, Fn in Terminal.app) while selecting to use your terminal's native copy` (two rows at 61 and 80 columns) between the address and the field. Every character of the address after `authorize?` is `X` | sign-in card; field secret, empty |

### After the code: the first run signed in (captured live 2026-11-16, Claude Code 2.1.325, 219 columns)

The screens after a code Claude Code took, from a real sign-in into an empty config folder, recorded by
the operator in tmux. Each capture began with the host shell's banner; only the agent's rows were kept.
Privacy: the account address is `person@example.com`, every link is `https://example.invalid/masked`,
the home folder is `/home/user`, and the trust dialog's list of tool permissions is masked. The moment between the submit key and `Login successful.` was not captured. Read by
`lib/harness/claude/first-run-continue.test.ts` and `bridge/surface/protocol.sign-in.test.ts`.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2325-first-run-login-ok--w219.txt` | Under the art: `Logged in as …`, `Login successful. Press Enter to continue…` | a menu card, one action: Continue, Enter (first-run-continue.ts); after a code send, the evidence it was taken |
| `claude--v2325-first-run-security-notes--w219.txt` | After Enter: `Security notes:`, two numbered notes, `Press Enter to continue…` | a menu card, one action: Continue, Enter; the numbered notes are text, never options |
| `claude--v2325-first-run-trust--w219.txt` | After Enter: `Accessing workspace:`, `Quick safety check`, `❯ No, exit`, `Yes, I trust this folder`, `Enter to confirm · Esc to cancel` | prompt-select: No is Enter, Yes is Down and Enter |

### `/theme` in an onboarded session (captured 2026-11-15, Claude Code 2.1.325, 40 and 61 columns)

The negative of the first-run theme step: the same list, opened with `/theme` in a scratch config folder
marked onboarded and not signed in, in the same scratch tmux server. A `Theme` title, `Enter to select ·
Esc to cancel`, no `Let's get started.`. The working folder in the header is renamed to a sample path.
Read by `lib/surface/sign-in.test.ts`.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2325-theme-command--w61.txt` | `❯ /theme` in the chat, the theme list under it, `❯ ✔ Dark mode`, the footer | modal unreadable, the unread-dialog card (as before `idle.dialogRows`) |
| `claude--v2325-theme-command--w40.txt` | The same at 40 columns | the unread-dialog card |

## The sign-in screens redrawn (captured 2026-12-23, Claude Code 2.1.357, 40, 61 and 120 columns, issue 961)

Since 2.1.353 the label `Paste code here if prompted` stands on a row of its own and the field is the `>` row
under it, on `/login` and on the first run. A code longer than the row wraps on both and is never cut. The
footers are in small letters: `esc to cancel` on `/login`, and on the first run, which had none, `esc to go
back` over an empty field and `esc to clear` over text. The address is short, one id after `authorize?`, on
`claude.ai` for a subscription and on `platform.claude.com` for the Console. After the submit key a spinner row
`✶ Finishing sign-in…` stands for about a second, and a refused code reads `✘ OAuth error: …`. 2.1.353,
2.1.355 and 2.1.356 drew the same field at 61, 120 and 220 columns; 2.1.354 was not run.

Captured in a scratch tmux server (`tmux -L issue961 -f /dev/null`) with a scratch `HOME`, `BROWSER=/usr/bin/true`
and a config folder that holds `{"hasCompletedOnboarding":true}` and the folder trust (`/login`), or nothing (the
first run). No login was completed: every code is made up (`FAKE…`), so the screens after a taken code are not
captured on this version. Privacy: every character of the address after `authorize?` is `X`, the OSC 8 link
targets are gone, and the user name in the working folder is replaced at the same length. Read by
`lib/surface/sign-in.test.ts`, `lib/sign-in-address.test.ts` and `bridge/surface/protocol.sign-in.test.ts`.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2357-login-methods--w61.txt` | `Select login method:`, three rows, `esc to cancel` | prompt-select, digit keys (login-methods.ts) |
| `claude--v2357-login-console-methods--w61.txt` | `How do you want to sign in?` after `2`, Go back included | prompt-select, digit keys |
| `claude--v2357-login-url--w{40,61,120}.txt` | The address, the label, `  >` under it, `esc to cancel` | sign-in card; field secret, empty |
| `claude--v2357-login-console-url--w61.txt` | The Console address | sign-in card; field secret, empty |
| `claude--v2357-login-url-typed--w61.txt` | 21 characters typed: `***************ESTATE` | field secret, draft |
| `claude--v2357-login-url-pasted--w40.txt` | 102 characters: three rows of 33 `*`, then `345`, four columns in | field secret, draft wrapped |
| `claude--v2357-login-url-pasted--w61.txt` | The same at 61 columns, two rows | field secret, draft wrapped |
| `claude--v2357-login-finishing--w61.txt` | After Enter: `✶ Finishing sign-in…` over `esc to cancel` | no field; `idle.signInPending`; the unread-dialog card |
| `claude--v2357-login-bad-code--w{40,61}.txt` | `✘ OAuth error: That code wasn't accepted. …`, `Press Enter to retry` | no field; `idle.signInErrors`; the unread-dialog card |
| `claude--v2357-first-run-methods--w61.txt` | Under the art, the first list, nothing under it | prompt-select, digit keys |
| `claude--v2357-first-run-url--w{40,61,120}.txt` | The address, the label, ` >` under it, `esc to go back` | sign-in card; field secret, empty |
| `claude--v2357-first-run-url-typed--w61.txt` | 21 characters typed, `esc to clear` | field secret, draft |
| `claude--v2357-first-run-url-pasted--w61.txt` | 102 characters on two rows, three columns in | field secret, draft wrapped |
| `claude--v2357-first-run-finishing--w61.txt` | After Enter: the spinner row, no footer | no field; `idle.signInPending` |
| `claude--v2357-first-run-bad-code--w61.txt` | The refused code, `Press Enter to retry (esc to continue without logging in)` | no field; `idle.signInErrors`; the unread-dialog card |

## MiniMax Code 0.7.7 on herdr-core (captured 2026-11-15, hc 0.1.21)

`mcode--v077-*.txt` is MiniMax Code 0.7.7 (npm `@minimax-ai/code`) in a throwaway herdr-core 0.1.21
terminal (`hc run --bg mcode`), in an empty scratch folder holding a `README.md` and a `notes.txt`,
driven by typed prompts. The model behind the capture was a local Anthropic-Messages stub
(`mcode provider add --api-format anthropic-messages`), because these were made without a MiniMax
account: the two replies and the `ls -la` call are the stub's, and everything else is as MiniMax Code
drew it.

These are **plain text**, because that is what the bridge reads here: herdr-core's `terminal.read`
gives no colour (`bridge/mux/herdr-core/client.ts`). The bridge only meets an `mcode` pane on
herdr-core — the herdr 0.9.x line does not detect MiniMax Code at all — so a styled capture would be
a screen Collie never sees. `hc read` appends its own `[hc] incomplete: older output may be missing`
line to a partial read; that line is removed here, and trailing blank rows with it, and nothing else.
Privacy: the scratch folder reads `~/project`, and the stub model names itself `stub-model`.

| Fixture | What's in it | Reads as |
| --- | --- | --- |
| `mcode--v077-idle-w200.txt` | The welcome panel (`v0.7.7 … ● Ready`), three tip rows, the what's-new box, the `Start · @ file or Plugin · / autocomplete` row, the composer between two rules with `›  Ask Mcode to do anything`, and the status row `~/project │ Auto │ ✦ stub-model · Thinking On │ Context 100K` | idle, composer found and empty |
| `mcode--v077-turn-suggestion-w200.txt` | One finished turn: the prompt row, `└ • Ran  ls -la · 5 output lines`, the reply, `└ Completed in 1s · ⚡ 1667 tok/s`, then `Suggested next message · Tab accept` over a composer whose text is the grey suggestion — plain text cannot mark it grey, so the bridge reads a draft | draft |

## Claude Code 2.1.331 draft taller than its box (captured 2026-11-23, Herdr 0.9.5, 59 x 16)

Claude Code caps its input box at a share of the terminal's height. A draft that wraps past that
cap scrolls the box: the `❯` row leaves the top, and the top edge carries a count of the hidden rows,
`─── ↑ 5 more ───` (the bundle's ``h>0?`↑ ${h} more`:""``, in every release from 2.1.322 to 2.1.331).
The frame walk needed the `❯` row, so a long send typed its text and stopped short of Enter
(`typed_not_submitted`), and every later send was refused as `no-match` until the box was emptied.
The profile's `idle.frame.scroll.marker` names that edge.

Captured in a throwaway Herdr tab split down to 59 x 16, in an empty `/tmp/collie-lab`, with
`claude --settings '{"statusLine":{"type":"command","command":"true"}}'` so no status line drew,
and the draft typed with `herdr pane send-text`. `herdr pane read --source visible --format ansi
--raw`, CRLF as read, cut to the blank row above the box: the rows above it held the welcome banner
and a notice from a local plugin. Nothing else was altered.

| Fixture | What's in it | Reads as |
| --- | --- | --- |
| `claude--v2331-draft-scrolled-up--w59.txt` | A 404-character draft scrolled to its last three rows under `─── ↑ 5 more ───`, the bypass-permissions mode row under the box | draft, frame `scrolled`, S1 compares the tail |

## omp 18.22.0 prompt suggestion in three themes (captured 2026-11-24, issue 854, herdr 0.9.5, 120 columns by 40 rows)

omp's prompt suggestion (`composer.predictions`: on by default since 19.0.0, a setting since 18.10) fills
the empty box after a turn in the active theme's `dim` colour: one foreground, no attribute. The rig's
scratch omp 18.22.0 (the newest version npm's 7-day age guard allowed that day; it draws the suggestion
with the same editor code as 19.0.1) ran with `composer.predictions: true` and `theme.dark` set to
`titanium` (omp's default), `dark` and `light` in turn, switched live in its scratch `config.yml`, so the
same suggestion `Mountains.` shows in three colours. Each screen was read as the bridge reads it
(`herdr pane read --source visible --format ansi`), transport CRLF normalised to LF. Privacy: the folder
shows as the rig's scratch path (`…uggestion-rig/state/harness/omp/project`), the prompts are lab
prompts, nothing else private was on screen.

The six files live in `web/src/fixtures/surface/`, beside omp 19.0.1's suggestion capture, not in
this folder: omp 18.22's box (a status row over `╰─`, with no `╭─` top) is a layout the omp chrome
reader's corpus tests do not cover, and the dark and light screens read as a draft on purpose (only
the probe tells them apart). The tests that read them name the folder.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v18-22-0-suggestion-titanium--w120.txt` | `idle` | `╰─ Mountains.` in `rgb(107,114,128)`, titanium's `dim`, the one colour the profile names (`idle.placeholders.fg`): reads empty |
| `omp--v18-22-0-suggestion-dark--w120.txt` | `idle` | The same suggestion in `rgb(95,102,115)`, the built-in `dark` theme's `dim`. A pure read takes it for a draft; the Send Protocol and Clear prove it by the probe (`idle.placeholders.anyStyle`) |
| `omp--v18-22-0-suggestion-light--w120.txt` | `idle` | The same in `rgb(118,118,118)`, the built-in `light` theme's `dim`, typed text there is `rgb(0,0,0)` |
| `omp--v18-22-0-suggestion-probe-dark--w120.txt` | `draft` | One probe character `⌁` typed into the dark box: the suggestion is gone, the box shows `⌁` alone in the typed colour `rgb(229,229,231)`. One Backspace brings `Mountains.` back |
| `omp--v18-22-0-suggestion-typed-light--w120.txt` | `draft` | `hey` typed in the light theme, in `rgb(0,0,0)`: a typed draft, the suggestion gone |
| `omp--v18-22-0-suggestion-under-typed-dark--w120.txt` | `draft` | `Moun` typed (it starts the suggestion), so omp keeps the rest `tains.` after it in the `dim` colour: `Moun` in `rgb(229,229,231)`, `tains.` in `rgb(95,102,115)`. A real draft: a probe after `Moun` keeps `Moun` |

## omp 19.1.1 and 19.2.0 Ask form (issue 866, pane reads sent by a reporter on 2026-11-25, 89 columns)

`herdr pane read --source visible --format ansi` from the reporter's machine, rewritten here with neutral
text in the same shape: every word of the prompt, the thinking, the working row and the form's own labels
is new, each the same width, and the escape sequences are kept in place. The model and folder in the
statusline are neutral too. Grammar: `omp/ask-form.ts`. 19.1.1 draws the form in the Nerd Font glyphs,
19.2.0 in the unicode ones; both draw the working row's escape keycap as U+F12B7.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v19-1-1-ask-single--w89.txt` | `dialog` | omp's Update Available notice, the prompt, then `╭─ Ask ─╮`: `Target platform`, the pointer and `◉` on the first option, `Other: type your own`, a blank row, `Submit`. The working row, statusline and empty `╰─` composer row under it. The question card |
| `omp--v19-2-0-ask-single--w89.txt` | `dialog` | The same form in the unicode glyphs, under omp's logo and tip. The question card |
| `omp--v19-1-1-ask-multi--w89.txt` | `dialog` | An earlier answered Ask echoed above, then `╭─ Ask · 2 of 3 answered ─╮`: the radio question open, `✓ Languages` folded to its chips, `○ Comment line` folded to its placeholder, `Submit`. The question card |
| `omp--v19-2-0-ask-multi--w89.txt` | `dialog` | The same in the unicode glyphs. The question card |
| `omp--v19-1-1-ask-multi-composer--w89.txt` | `running` | The same form after Ctrl+C: no pointer, and the composer row prints `↑ answer the questions above, or type here to skip them`. No card |
| `omp--v19-2-0-ask-multi-composer--w89.txt` | `running` | The same in the unicode glyphs. No card |

## omp 19.0.0 Ask form, answered (issue 866, a live lab on 2026-11-26, 120 and 80 columns)

`tmux capture-pane -e` of a scratch omp 19.0.0 in a scratch tmux, one read after each key. The prompt and
the form's labels are the lab's own neutral text; the folder in the statusline is neutral. Grammar:
`omp/ask-form.ts`; what each key does is in `omp/ASK_NOTES.md`, "omp 19: the answer".

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v19-0-0-ask-single--w120.txt` | `dialog` | `Pick a colour`: Red, Green, Blue, `Other: type your own`, the pointer on Red, no radio filled. The question card |
| `omp--v19-0-0-ask-single-moved--w120.txt` | `dialog` | The same after one Down: the pointer on Green, nothing else moved. The walk pair |
| `omp--v19-0-0-ask-single-third--w120.txt` | `dialog` | `Pick a number`: One, Two, Three, the pointer on Three. The question card |
| `omp--v19-0-0-ask-recommended--w120.txt` | `dialog` | `Pick a colour` with Green recommended: the pointer on Green and its radio filled. The question card |
| `omp--v19-0-0-ask-single--w80.txt` | `dialog` | `Pick a fruit` at 80 columns, the pointer on Apple. The question card |
| `omp--v19-0-0-ask-review--w120.txt` | `dialog` | The review page after Enter on Green: `✓ Pick a colour`, `Red   ✓ Green   Blue`, `❯ Submit`. The review card |
| `omp--v19-0-0-ask-review-third--w120.txt` | `dialog` | The review page with `✓ Three`. The review card |
| `omp--v19-0-0-ask-review--w80.txt` | `dialog` | The review page with `✓ Pear` at 80 columns. The review card |
| `omp--v19-0-0-ask-review-empty--w120.txt` | `dialog` | The review page with no answer: `○ Pick a colour`, `Red   Green   Blue`, `❯ Submit`. Enter there sends no answer: the card with Escape |
| `omp--v19-0-0-ask-multi--w120.txt` | `dialog` | `Ask · 0 of 3 answered`: a radio question open, a checkbox question and another radio question folded. The question card |
| `omp--v19-0-0-ask-answered--w80.txt` | `idle` | After Submit: the box collapsed to `✔ Pear`, the agent's reply, the idle composer. No card |

## omp 19.1.1 Ask form, answered (issue 866, a live lab on 2026-11-30, 120 columns)

`tmux capture-pane -e` of a scratch omp 19.1.1 in a scratch tmux, one read after each key, cut to the rows
from the prompt down. The prompt and the labels are the lab's own; the folder in the statusline is neutral.
On a one-field form Enter on an option submits it (`omp/ASK_NOTES.md`, "omp 19.1.1"). Some captures hold
earlier answers of the same question above the form, from the lab's retries.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v19-1-1-ask-default--w120.txt` | `dialog` | `Which colour?`: Red, Green, Blue, `Other: type your own`, the pointer and `◉` (the model's `checked` default) on Red. The question card |
| `omp--v19-1-1-ask-default-moved--w120.txt` | `dialog` | The same after one Down: the pointer on Green, `◉` still on Red. The walk pair |
| `omp--v19-1-1-ask-answered--w120.txt` | `running` | Enter on Green: the box collapsed to `✔ Green` at once, no review page; the turn retries under it. No card; the echo `Green` |
| `omp--v19-1-1-ask-nodefault--w120.txt` | `dialog` | The same question with no default: the pointer on Red, no `◉`, two collapsed answers above. The question card |
| `omp--v19-1-1-ask-nodefault-moved--w120.txt` | `dialog` | The same after one Down: the pointer on Green. The walk pair |
| `omp--v19-1-1-ask-nodefault-answered--w120.txt` | `running` | Enter on Green: the newest box collapsed to `✔ Green`, under `✔ Green` and `✔ Red`. No card; the echo `Green` |
| `omp--v19-1-1-ask-review--w120.txt` | `dialog` | Down past `Other`: the review page, `✓ Which colour?`, `✓ Red   Green   Blue`, `❯ Submit`. The review card |
| `omp--v19-1-1-ask-review-up--w120.txt` | `dialog` | Up from the review page: the question again, the pointer on `Other` (`Other:  type your own`). The card with Escape; the Surface reads it `unreadable` |

## omp 19.9.0 Ask form: checkboxes, several questions, footer rows (issue 866, a live lab on 2026-12-30, 60 to 114 columns)

A scratch omp 19.9.0 under Herdr on macOS, a scripted model asking about an invented garden. What each key did
is in `web/src/lib/harness/omp/ASK_NOTES.md`, "omp 19.9.0". The `-footer` and `-band` captures ran with an
extension that adds two footer rows under the input box. **Redacted:** the folder in the statusline is
invented, at the same display width.

| Fixture | Label | State / what's in it |
|---|---|---|
| `omp--v19-9-0-ask-check--w114.txt` | `dialog` | `Which crops this spring?`: four checkboxes and `Other`, nothing ticked, the pointer on Tomatoes. The checkbox card, Submit off |
| `omp--v19-9-0-ask-check-answered--w88.txt` | `idle` | A checkbox and a radio question submitted: the box collapsed to `✓ Tomatoes, Peppers` and `✓ Morning: …`, wrapped. No card |
| `omp--v19-9-0-ask-check-footer--w114.txt` | `dialog` | `ask-check` under two footer rows of an extension, below `╰─`. The checkbox card |
| `omp--v19-9-0-ask-check-other--w88.txt` | `dialog` | Tomatoes and Basil ticked, the pointer on `Other` (`Other:  type your own`). The card with Escape |
| `omp--v19-9-0-ask-check-review--w88.txt` | `dialog` | Down past `Other`: the review page, `✓ Tomatoes   ✓ Basil   Peppers   Beans`. The review card |
| `omp--v19-9-0-ask-check-review-empty--w88.txt` | `dialog` | The review page with nothing ticked, `○`. The card with Escape |
| `omp--v19-9-0-ask-check-ticked--w88.txt` | `dialog` | Tomatoes and Basil ticked. The checkbox card, Submit on |
| `omp--v19-9-0-ask-deck--w114.txt` | `dialog` | A deck of cards, `Ask · 1 of 2`, no `Submit` row. The card with Escape |
| `omp--v19-9-0-ask-deck-footer--w114.txt` | `dialog` | The deck under the two footer rows. The card with Escape |
| `omp--v19-9-0-ask-described--w60.txt` | `dialog` | One radio question at 60 columns, the option descriptions wrapped. The question card |
| `omp--v19-9-0-ask-described-footer--w114.txt` | `dialog` | Option descriptions under the two footer rows. The question card |
| `omp--v19-9-0-ask-long-footer--w114.txt` | `dialog` | A long list of radios under the two footer rows. The question card |
| `omp--v19-9-0-ask-mix-answered--w88.txt` | `idle` | Checkboxes and radios submitted: `✓ Basil`, `✓ Morning: …` wrapped. No card |
| `omp--v19-9-0-ask-mix-first--w88.txt` | `dialog` | `Ask · 0 of 2 answered`: the checkbox question open, a long radio question folded. The checkbox card, Next |
| `omp--v19-9-0-ask-mix-review--w62.txt` | `dialog` | The review page of both, both answered, the headings wrapped. The review card |
| `omp--v19-9-0-ask-mix-review-incomplete--w88.txt` | `dialog` | The review page with the radio question at `○`. The review card, the gap named |
| `omp--v19-9-0-ask-mix-second--w88.txt` | `dialog` | The radio question open, its first option wrapped, the checkbox question folded. The question card |
| `omp--v19-9-0-ask-mix-second-moved--w88.txt` | `dialog` | The same after one Down: the pointer on Evening. The walk pair |
| `omp--v19-9-0-ask-mix-ticked--w88.txt` | `dialog` | The checkbox question with Basil ticked, `1 of 2 answered`. The checkbox card |
| `omp--v19-9-0-ask-several-composer--w88.txt` | `running` | Two radio questions after Esc: no pointer, the composer row prints the skip hint. No card |
| `omp--v19-9-0-ask-several-footer--w114.txt` | `dialog` | Two radio questions under the two footer rows. The question card |
| `omp--v19-9-0-ask-several-review--w88.txt` | `dialog` | The review page of two radio questions, answered. The review card |
| `omp--v19-9-0-ask-several-review-empty--w88.txt` | `dialog` | The review page with no answer given. The review card, both gaps named |
| `omp--v19-9-0-ask-single-band--w114.txt` | `dialog` | One radio question, the newer footer drawing: a blank row above `╰─`, the footer rows indented. The question card |
| `omp--v19-9-0-ask-single-footer--w114.txt` | `dialog` | One radio question under the two footer rows at column 0. The question card |
| `omp--v19-9-0-ask-text--w114.txt` | `dialog` | A text question, the pointer on its field. The card with Escape |
| `omp--v19-9-0-ask-text-footer--w114.txt` | `dialog` | The text question under the two footer rows. The card with Escape |

## omp 19.9.0 approvals in narrow panes, a command's editor and full-width screens (a live lab on 2026-12-30, 60 to 114 columns)

The same lab as the section above. The folder in the statusline is invented, at the same display width. The one
scrolled box is `web/src/fixtures/surface/omp--draft-scrolled-4200-chars--v19.9.0.txt`: 4,200 characters typed by
Collie, omp's box at its 16-row cap.

| Fixture | Label | State / what's in it |
|---|---|---|
| `omp--v19-9-0-agent-hub--w114.txt` | `dialog` | `/hub`: the full-width `Agent Hub` box, no agents. The card with Escape |
| `omp--v19-9-0-approval-clipped--w60.txt` | `dialog` | A bash approval at 60 columns: omp cuts its footer with `…`, `⎋ deny` still in view. The approval card |
| `omp--v19-9-0-approval-clipped--w64.txt` | `dialog` | The same at 64 columns. The approval card |
| `omp--v19-9-0-approval-clipped--w88.txt` | `dialog` | The same at 88 columns. The approval card |
| `omp--v19-9-0-branch--w114.txt` | `dialog` | `/branch`: the transcript picker between two rules. The card with Escape |
| `omp--v19-9-0-copy--w114.txt` | `dialog` | `/copy`: the same picker. The card with Escape |
| `omp--v19-9-0-extensions--w114.txt` | `dialog` | `/extensions`: the `Extension Control Center` box. The card with Escape |
| `omp--v19-9-0-goal-editor--w114.txt` | `dialog` | A bare `/goal`: the `Goal objective` editor, empty, with the software caret `▏`. The card with Escape |
| `omp--v19-9-0-goal-editor--w60.txt` | `dialog` | The same at 60 columns. The card with Escape |
| `omp--v19-9-0-retry-wait--w88.txt` | `running` | A 429 with a long `retry-after`: `429 · retry 3/5 in 1m54s` over the working row. No card; Chat says it waits to retry |
| `omp--v19-9-0-tree--w114.txt` | `dialog` | `/tree`: the `Session Tree` box, which names no way out. The card with Escape |
| `omp--v19-9-0-tree--w60.txt` | `dialog` | The same at 60 columns, its help wrapped. The card with Escape |

## Claude Code 2.1.333 agents panel under a blank row (issues 885, 875 and 879, a live lab on 2026-12-01, 40, 82 and 120 columns)

A scratch tmux server (`tmux -L <name> -f /dev/null`, 40 rows), a scratch `HOME` and an isolated `CLAUDE_CONFIG_DIR` (a copy of
the login without its refresh token, deleted after the run), `--permission-mode default --strict-mcp-config --setting-sources user`,
Haiku, in a throwaway git project with five small source files and one script that sleeps, then counts the lines of one file. The main
session started two background agents that ran the script five times each, then sat idle while they worked. Each file is
`tmux capture-pane -p -e`, the whole 40-row screen, LF line ends. The agent's own view prints the project folder in the agent's task;
it was replaced by `/home/dev/agents-lab-…/sample-project` of the same length, and the weekly-limit row's time zone became
`Europe/Lisbon`. No user, host or account name is on any screen.

**Where the blank row comes from (885).** It is the statusline's row. With no `statusLine` setting the mode row stands straight
under the bottom rule. A `statusLine` command that prints an empty line (`echo`) leaves that row blank, and the mode row moves one
row down, so a blank row stands between the rule and the mode row, and a second blank row over the panel. A slow command shows the
same blank row until its first output (a fresh session, `sleep 4; echo …`), and then keeps its last output on the row while it runs
again. The profile's `idle.volatile.below.edgeGap` takes the blank row when only the mode row stands under it. The panel draws its
timer and token count right-aligned at 82 and 120 columns, and drops the task words at 40.

**What ticks (875).** Under the box, each agent row's timer ticks each second, its token count moves within 300 ms, and its task
words change as the agent moves on (the two tick files are 300 ms apart and differ in a token count). The rows are the panel's chrome
once the walk accepts it. Above the box nothing ticked while the box sat idle (reads every 300 ms for 18 s and every 700 ms for 84 s);
the transcript changed in words only: the last turn's summary row lost a shell from its `N shells still running` tail when a
background shell ended, and an agent that ended added an `Agent "…" finished` row and started a turn of the main session. Typing the
probe character into the box drops the mode row's `· ↓ to manage`.

**The views the panel opens (879).** Down focuses the panel (`↑/↓ to select`, the pointer on `● main`), Down again picks an agent
(`enter to view · x to stop · …`), and Enter there opens that agent's own view: the whole screen shows the agent's transcript, a box
with `Message @general-purpose…` and the agent's task in its top rule, and the panel with `◯ main` and the agent's row filled. There is
no close key on screen. Escape moves the focus from the panel to the box; a second Escape would stop the agent (`esc to stop` on the
mode row). The way back is Down (the pointer lands on `◯ main`) and Enter. `/tasks` opens a sheet with `Esc to close`. Left on an
empty box opens `Background this session?` (`Enter to confirm · Esc to cancel`); that capture names Claude nowhere and is not on disk
(the `isAlienBuffer` trap above: agy's prompt-select lifts its numbered options).

| Fixture | State | What it shows |
| --- | --- | --- |
| `claude--v2-1-333-agents-panel-statusline-gap--w120.txt` | `idle` | The 885 shape: an empty box, a blank row, `⏸ manual mode on · ↓ to manage`, a blank row, `● main` and two `◯ general-purpose` rows with timers. Read `idle/unknown/empty` before the edge gap, now `idle/none/empty` |
| `claude--v2-1-333-agents-panel-statusline-gap-tick--w120.txt` | `idle` | The same screen 300 ms later: one agent's token count moved |
| `claude--v2-1-333-agents-panel-statusline-gap--w82.txt` | `idle` | The 885 shape at 82 columns |
| `claude--v2-1-333-agents-panel-statusline-gap--w40.txt` | `idle` | The 885 shape at 40 columns: the agent rows hold the type, the timer and the token count, no task words |
| `claude--v2-1-333-agents-panel-no-statusline--w120.txt` | `idle` | No `statusLine`: the mode row (`⏸ manual mode on · ? for shortcuts · ↓ to manage`) straight under the rule, then a blank row and the panel |
| `claude--v2-1-333-agents-panel-no-statusline--w82.txt` | `idle` | The same at 82 columns |
| `claude--v2-1-333-agents-panel-slow-statusline--w120.txt` | `idle` | A slow `statusLine` after its first output: its text row, the mode row, a blank row and the panel |
| `claude--v2-1-333-agents-panel-slow-statusline--w82.txt` | `idle` | The same at 82 columns |
| `claude--v2-1-333-statusline-not-drawn--w120.txt` | `idle` | A fresh session with a slow `statusLine`, before its first output: the placeholder box, a blank row and the mode row; no agents |
| `claude--v2-1-333-agent-view--w120.txt` | `screen` | An agent's own view, opened with Enter on its panel row: the agent's transcript and spinner, its box `Message @general-purpose…` with the task in the top rule, the panel focused on the agent. Read `running/none/empty`, now `running/unreadable/empty` (`otherScreens`) |
| `claude--v2-1-333-agent-view--w82.txt` | `screen` | The same view at 82 columns, the weekly-limit row over the box |
| `claude--v2-1-333-agent-view-escape--w82.txt` | `screen` | The view after one Escape: the focus in the agent's box, the mode row `⏸ manual mode on · esc to stop · ↓ to manage` |
| `claude--v2-1-333-agent-view-main-focused--w82.txt` | `screen` | The view after Down: `↑/↓ to select · enter to view` and the pointer on `◯ main`; Enter here goes back to the main session |
| `claude--v2-1-333-tasks-sheet--w82.txt` | `dialog` | `/tasks` over the transcript: `Background`, two running agents with the pointer on the first, `Earlier in this session (6)`, and the key row ending `Esc to close`. Reads `unreadable` |
| `claude--v2-1-333-agents-panel-focused--w120.txt` | `idle` | No `statusLine`, one Down from the box: the mode row reads `↑/↓ to select` and `❯ ● main` points at main. Reads `idle/none/empty`, as the 2.1.301 capture does (a typed key goes back to the box) |
| `claude--v2-1-333-agents-panel-agent-picked--w120.txt` | `dialog` | No `statusLine`, two Downs from the box: `enter to view · x to stop · ctrl+x ctrl+k to stop all agents` on the mode row and `❯ ◯ general-purpose` in the panel. Read `idle/none/empty` before, now `idle/unreadable/empty` (the `agents panel` row of `otherScreens`) |
| `claude--v2-1-333-agents-panel-statusline-gap-focused--w120.txt` | `idle` | Derived from the file above: its mode row moved one row down under a blank row, the 885 position. Read `idle/none/empty` with the first edge gap, now `idle/unreadable/empty` |
| `claude--v2-1-333-agents-panel-statusline-gap-agent-picked--w120.txt` | `dialog` | Derived the same way from the file above it. Read `idle/none/empty` with the first edge gap, now `idle/unreadable/empty` |
| `claude--v2-1-325-agents-panel-statusline-gap--w165.txt` | `idle` | Issue 885 as reported, Claude Code 2.1.325 at 165 columns: only the report's shape, through `scripts/report-shape.ts`, with neutral words of our own. Claude's chrome is restored: the waiting row, the 885 blank row, `⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent`, `● main` and four `◯ general-purpose` rows, every digit a zero. Reads `idle/none/empty` |

**Where the gap holds.** The edge gap takes the blank row only when the mode row under it is the plain one: its mode glyph and
name, or `? for shortcuts`, then only the hints the lab saw there (`? for shortcuts`, `↓ to manage` or `↓ to view`, `← N agents`,
`← for agents`, `N shells`, `N background tasks`, `/tasks to see subagents`, `esc to interrupt`). With the panel focused (`↑/↓ to
select`) or an agent picked (`enter to view · …`) the keys act on the panel, so under the blank row the screen is not read free. On
the rule, with no `statusLine`, the walk reads the focused panel free as before (a typed key goes back to the box); an agent picked is
named in `otherScreens` and never reads free (below). A dialog's last rows, or a key row alone, after the blank row
never read free (`fold.rules.test.ts`). `edgeGap.rows` is 1 or 2; the profile schema refuses more.

**The agent view is another screen (879), and so is a picked agent.** The panel in an agent's own view draws the main session hollow
(`◯ main`, with or without the pointer), where the conversation's panel draws `● main`. With an agent picked in the conversation's
panel the mode row reads `enter to view · x to stop · ctrl+x ctrl+k to stop all agents`: Enter opens that agent's view and `x` stops
it. The profile names both rows in `otherScreens` (`agent view`, `agents panel`). The Surface reads a box with such a row under it as
`unreadable`, never free, and a send or a command from the phone is refused before a key: `not_free`, "The input box is not free."
Nothing is typed into the agent's box or the panel.

## File mention proofs: Claude Code 2.1.336, Codex 0.174.0, agy 1.5.24 (captured 2026-12-04, ADR 0208)

Recorded with `scripts/mention-proof.ts` in a scratch tmux server per harness (`tmux -L <name> -f /dev/null`,
120 by 40, and 60 columns for the list), in a scratch git repo that holds `README.md`, `main.ts`,
`docs/guide.md` and `my notes.md`. Each screen is `capture-pane -p -e`, the bridge's own tmux read. No model turn:
the text was typed or pasted and read, never submitted, and the box was cleared with Backspace. The pick key was Tab
on all three; Enter, which agy's and Codex's lists also take, was never pressed. The partial name was typed (a
plain paste, which reaches the program as typed bytes), and a text that ends on the form was written as one
bracketed paste, the way the Send Protocol writes a send on these profiles. A screen of one space typed after it and a screen of the text and the space in one
paste were the same on every harness; the typed one is kept, except for Codex's `-paste-` and `-start` screens (a
second round the same day), which keep the one paste with the space, the Send Protocol's own write. On Codex 0.174.0
a pasted `@word` opens the list above the box, as a typed one does, and one space closes it. The one suffix `-spaced` marks the recordings of
the name with a space (`my notes.md`), quoted or bare as the harness writes it. Claude Code ran from the browser leg's start script
(`web/e2e/rig/harnesses.ts`), Codex from the harness lab's (`scripts/harness-canary/lab/harnesses.ts`), agy from
the canary's (`scripts/harness-canary/agents/agy.ts`).

Privacy, length-preserving: the home folder in Codex's and agy's paths became `/var/home/alice`, and agy's account
address in its banner became one at `example.org`. All three versions are above their profile's range.

| Fixture | State | What it shows |
| --- | --- | --- |
| `claude--v2-1-336-at-popup--w120.txt` | `popup` | `please read @READ`, the list `+ README.md` under the box |
| `claude--v2-1-336-at-popup--w60.txt` | `popup` | The same at 60 columns |
| `claude--v2-1-336-at-picked--w120.txt` | `popup` | After Tab: `please read @README.md`, no space after it, the list still under the box |
| `claude--v2-1-336-at-picked-spaced--w120.txt` | `draft` | After Tab on `@notes`: `please read @"my notes.md"`, quoted, the list gone |
| `claude--v2-1-336-at-ends-on-form--w120.txt` | `popup` | `please read @README.md` pasted: the list is open |
| `claude--v2-1-336-at-ends-on-form-space--w120.txt` | `draft` | The same after one space: the list is gone, the text unchanged |
| `claude--v2-1-336-at-ends-on-form-spaced--w120.txt` | `popup` | `please read @"my notes.md"` pasted: the list `+ my notes.md` is open |
| `claude--v2-1-336-at-ends-on-form-spaced-space--w120.txt` | `draft` | The same after one space: the list is gone |
| `claude--v2-1-336-at-start--w120.txt` | `popup` | `@README.md` alone, pasted: the same list opens at the start of the box |
| `claude--v2-1-336-at-start-space--w120.txt` | `draft` | The same after one space: the list is gone |
| `codex--v0-174-0-at-popup--w120.txt` | `popup` | `please read @READ`: Codex 0.174.0's list over the box, footer `enter/tab insert · esc close · ↑/↓ select · ←/→ filter` |
| `codex--v0-174-0-at-popup--w60.txt` | `popup` | The same at 60 columns |
| `codex--v0-174-0-at-picked--w120.txt` | `draft` | After Tab: `please read README.md`, the `@` gone, a plain path and one space |
| `codex--v0-174-0-at-picked-spaced--w120.txt` | `draft` | After Tab on `@notes`: `please read "my notes.md"`, in double quotes, and one space |
| `codex--v0-174-0-at-ends-on-form--w120.txt` | `draft` | `please read README.md` pasted: no list opens |
| `codex--v0-174-0-at-paste-file--w120.txt` | `popup` | `please read @README.md` as one bracketed paste: the list `› README.md  ./` opens above the box |
| `codex--v0-174-0-at-paste-file-space--w120.txt` | `draft` | The same text and one space in one paste: the list is gone, the text kept |
| `codex--v0-174-0-at-paste-partial--w120.txt` | `popup` | `please read @READ` pasted: the same list opens, as it does typed (`codex--v0-174-0-at-popup--w120.txt`) |
| `codex--v0-174-0-at-paste-partial-space--w120.txt` | `draft` | The same with one space: the list is gone |
| `codex--v0-174-0-at-paste-folder--w120.txt` | `popup` | `please read @src/` pasted, the form of Collie's own folder chip: the list `› app.ts  src/` opens |
| `codex--v0-174-0-at-paste-folder-space--w120.txt` | `draft` | The same with one space: the list is gone |
| `codex--v0-174-0-at-start--w120.txt` | `popup` | `@README.md` alone, pasted: the same list opens |
| `codex--v0-174-0-at-start-space--w120.txt` | `draft` | The same with one space: the list is gone |
| `agy--v1-5-24-at-popup--w120.txt` | `popup` | `please read @READ`, the list row `> README.md  File  <path>` and `↑/↓ Navigate · enter Select · tab Complete` under the box |
| `agy--v1-5-24-at-popup--w60.txt` | `popup` | The same at 60 columns |
| `agy--v1-5-24-at-picked--w120.txt` | `draft` | After Tab: `please read @README.md`, no space, the list gone |
| `agy--v1-5-24-at-picked-spaced--w120.txt` | `draft` | After Tab on `@notes`: `please read @my notes.md`, NOT quoted |
| `agy--v1-5-24-at-ends-on-form--w120.txt` | `popup` | `please read @README.md` pasted: the list is open; the Surface reads it unreadable |
| `agy--v1-5-24-at-ends-on-form-space--w120.txt` | `draft` | The same after one space: the list is gone, the text unchanged |
| `agy--v1-5-24-at-start--w120.txt` | `popup` | `@README.md` alone, pasted: the same list opens at the start of the box |
| `agy--v1-5-24-at-start-space--w120.txt` | `draft` | The same after one space: the list is gone |

## agy 1.6.1 mode hint in ANSI colour 8 (issue 950, contributor's read, Herdr)

agy paints the empty box's mode hint in ANSI colour 8 with no faint attribute, and typed text in the default
foreground. The two files are in `../surface/`, not in this folder. They are the box, its rules and the footer
with their colours, under an **uncoloured banner**: real agy paints the banner's logo, so read nothing from the
banner rows.

A later probe of agy 1.6.4 over a PTY (no account, no model turn, 2026-12-27) agrees: the hint is `ESC[90m`,
which parses as the same `var(--ansi-8)`, and a folded paste (`[Pasted text #1 +60 lines]`,
`[Pasted text #1 3000 chars]`) is in the default foreground.

| Fixture | State | What it shows |
| --- | --- | --- |
| `agy--v1-6-1-accept-edits-idle--w120.txt` | `empty` | The hint `Accept-edits mode: file edits auto-approved (shift+tab to cycle)` in colour 8 |
| `agy--v1-6-1-accept-edits-draft--w120.txt` | `draft` | `fix the failing tests` typed, in the default foreground |

## The review step with no ready prompt (captured 2026-12-04, Claude Code 2.1.336, Herdr, 139 columns)

Claude Code 2.1.336 no longer prints `Ready to submit your answers?` above `❯ 1. Submit answers` /
`2. Cancel` on the AskUserQuestion review step, in the multi-question wizard and in the
single-question multiSelect dialog alike (2.1.326 still printed it). Both review grammars
(`wizard.ts`, `multi-select.ts`) required that line, so the phone showed the unread-dialog card
instead of the review. Captured from one throwaway Herdr session running `claude` with
`--setting-sources project` and no plugins, read with `herdr pane read --source recent --lines 300
--format ansi`. One length-preserving edit: the lab folder in the banner became
`/tmp/claude-lab/ask-review-v2336-----------------/project`. Nothing else was changed.

| Fixture | State / what's in it |
|---|---|
| `claude--v2336-wizard-review--w139.txt` | A two-question wizard's review, both answered: `● Which fruit?` / `→ Apple`, `● Which drink?` / `→ Coffee`, then the Submit pair with no prompt above it |
| `claude--v2336-wizard-review-unanswered--w139.txt` | The same wizard reached via `Right`, `Right`: `⚠ Some questions are unanswered` and the Submit pair, no prompt |
| `claude--v2336-multiselect-review--w139.txt` | A single-question multiSelect review (`←  ☒ Toppings  ✔ Submit  →`): `● Which toppings?` / `→ Cheese`, then the Submit pair with no prompt |

## The ask form of a pick-many question (captured 2026-12-08, Claude Code 2.1.339, Herdr, 120 columns)

Claude Code 2.1.339 draws a single-question `multiSelect` AskUserQuestion as a new form. The row under
the dialog's top rule is `Ask · Fruits` (no `←  ☐ Fruits  ✔ Submit  →` stepper), the rows are indented
two more columns, the field reads `Type something else`, and `Submit` is the last row: no rule and no
`Chat about this` under it. The footer is `↑/↓ to navigate · Space to toggle · Esc to cancel` with the
pointer on an option and `↑/↓ to navigate · Enter to confirm · Esc to cancel` on the field (with
`ctrl+g to edit in nano`) or on Submit. A digit still toggles its row wherever the pointer is, and
Enter on Submit answers at once (`→ Apple, Cherry`), with no review step. The multi-select grammar
required the stepper, the rule and the select footer, so the phone drew no card (the release browser
leg, case 3). Captured on a scratch rig (replay of the leg's recorded model call, no live turn) with
`GET /api/pane/:id?lines=60`, cut to the rows from the version row down. One edit: the rig's project
folder in the banner became `~/project`. Nothing else was changed.

| Fixture | State / what's in it |
|---|---|
| `claude--v2-1-339-select-multi-open--w120.txt` | The form as it opens: `❯` on `1. [ ] Apple`, three options each with a description equal to its label, `4. [ ] Type something else`, `Submit`, the `Space to toggle` footer |
| `claude--v2-1-339-select-multi-toggled--w120.txt` | After the digits 1 and 3: `[✔] Apple`, `[ ] Banana`, `[✔] Cherry`, `❯` still on row 1 |
| `claude--v2-1-339-select-multi-pointer-field--w120.txt` | The same with `❯` on the field, footer `… Enter to confirm · ctrl+g to edit in nano · Esc to cancel` |
| `claude--v2-1-339-select-multi-pointer-submit--w120.txt` | The same with `❯` on `Submit`, footer `… Enter to confirm · Esc to cancel` |

## The ask form of a pick-one question, on Herdr and on herdr-core (captured 2026-12-08, Claude Code 2.1.339)

Claude Code 2.1.339 draws a single pick-one AskUserQuestion in the same ask form: `Ask · Fruit` under
the dialog's top rule, the question, the options with their descriptions, `4. Type something else`, and
the footer `↑/↓ to navigate · Enter to select · Esc to cancel`. Herdr paints `Ask` bold, so the edge was
found there. herdr-core's plain read has no bold, and the plain title rule did not know the row, so the
ask had no edge and the phone showed the "taller than the screen" keys card in place of the question
card (the 1.32.1 core browser leg, case 17). Both files are the rig's own captures of that case at the
same moment, the question card up and a WalkyTalky message held behind it, on a replay of the leg's
recorded model calls (no live turn), with `GET /api/pane/:id?lines=200`. The Herdr file is cut to the
rows from `● BUSY-OK` down, with its `\r\n` line ends made `\n`. The core file is the whole screen as
the core hands it out, 200 by 120, plain text, including the end of case 16's fruit list. Nothing else
was changed: no user, host or path name is on either screen.

| Fixture | State / what's in it |
|---|---|
| `claude--v2-1-339-select-one--w120.txt` | Herdr: the ask form as it opens, `❯` on `1. Apple`, each option with a description equal to its label, `Enter to select` footer |
| `claude--v2-1-339-core-select-one--w200.txt` | herdr-core: the same question on the core's 200-column screen, plain text, the prompt on one row |

## The ask form of several questions (captured 2026-12-26, Claude Code 2.1.358, 428 and 56 columns)

From 2.1.354 on, an AskUserQuestion call of several questions names them as tabs in the ask form's title,
`Ask  Phone ✔   Colour   Notes   Close   Submit`, with no `☐`/`☒` chip and no `←`/`→`: ` ✔` marks an answered
tab, reverse video the one on screen, and a narrow pane wraps the tabs and the footer. The last numbered row
is the answer field. The review step lists `<header>:  <answer>` rows and draws a footer. A digit alone
answers a pick-one step, a single question's too, and answers the review. On a pick-many step's `Next` row a
digit does nothing and Left moves onto the field. Captured from a throwaway session (428 columns: `herdr pane
read --format ansi`; 56: `tmux capture-pane -e -p`), cut to the rows from the dialog's top rule down, with
`\n` line ends. Nothing else was changed.

| Fixture | State / what's in it |
|---|---|
| `claude--v2358-ask-tabs-open--w428.txt` | Four questions as they open, the question on two rows behind `│` |
| `claude--v2358-ask-tabs-revisit--w428.txt` | The first question again after an answer: `Phone ✔`, `❯ 2. Not tried yet ✔` |
| `claude--v2358-ask-tabs-open--w56.txt` | Four questions at 56 columns: the tabs on two rows, the footer short of its first hint |
| `claude--v2358-ask-tabs-field-typed--w56.txt` | `❯` on the answer field, its typed text and the `enter to submit` footer each on two rows |
| `claude--v2358-ask-tabs-multi-option--w56.txt` | A pick-many step, two options and the field ticked, `❯` on an option |
| `claude--v2358-ask-tabs-multi-field--w56.txt` | The same with `❯` on the field |
| `claude--v2358-ask-tabs-multi-advance--w56.txt` | The same with `❯` on `Next` |
| `claude--v2358-ask-tabs-review--w56.txt` | The review: a `Note:` row, a wrapped answer, `Close chat:   Not answered` |
| `claude--v2358-ask-tabs-review-unanswered--w428.txt` | The review of a named session: the dialog's closing rule carries the name |
| `claude--v2358-ask-single-field--w428.txt` | One question (`Ask · Fruit`), `❯` on the field holding `Kiwi`, the `enter to submit` footer |

## Claude Code 2.1.348 light-theme empty-box hint (issue 937, 2026-12-16, Herdr ANSI, 100 columns)

On Claude Code 2.1.348 with `"theme": "light"` (or `"auto"` resolving to light), `herdr pane read --format ansi` shows the empty-box hint with no faint attribute (`ESC[2m`), only foreground colour `ESC[38;2;95;95;95m` (`❯ ESC[0m ESC[38;2;95;95;95m Try "refactor <filepath>" ESC[0m`), where dark mode draws `ESC[2m`. Both files live in `web/src/fixtures/surface/`, built from the reported Herdr ANSI prompt row and Claude Code's light-theme rule (`rgb(138,138,138)`) and footer (`rgb(102,102,102)`) colours with neutral banner text (`~/project`). Pinned by `web/src/lib/surface/claude-light-placeholder.test.ts` and `bridge/surface/protocol.claude-light-hint.test.ts`.

| Fixture | State | What it shows |
|---|---|---|
| `claude--v2-1-348-light-idle--w100.txt` | `idle` | Empty box showing `Try "refactor <filepath>"` in `rgb(95,95,95)` with no faint attribute: reads empty via `idle.placeholders.fg` |
| `claude--v2-1-348-light-draft--w100.txt` | `draft` | The same light-theme screen holding a typed draft `fix the failing tests` in default ink: reads as a draft |

## Claude Code 2.1.350 `CLAUDE_CONFIG_DIR` warning over slash-command list (2026-12-16, Herdr ANSI, 120 columns)

When `CLAUDE_CONFIG_DIR` is set (as with Collie Accounts), Claude Code 2.1.350 draws a wrapped yellow `⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because CLAUDE_CONFIG_DIR is set · …` warning directly under the box's bottom rule, above both the idle mode row and the slash-command completion list. Both files live in `web/src/fixtures/surface/`, captured live from Herdr in the browser leg with the config path replaced by `~/.config/collie/accounts/work/CLAUDE.md`. Pinned by `web/src/lib/surface/command-list.test.ts` and `bridge/surface/protocol.claude-21350.test.ts`.

| Fixture | State | What it shows |
|---|---|---|
| `claude--v2-1-350-config-dir-idle--w120.txt` | `idle` | Empty box over the two-row `⚠` `CLAUDE_CONFIG_DIR` warning and `⏸ manual mode on · ? for shortcuts`: reads idle, free |
| `claude--v2-1-350-config-dir-slash-model--w120.txt` | `draft` | Box holding `/model` over the two-row `⚠` warning and the eight-row slash list pointed at `❯ /model`: reads own command list via `commandList.header`, `modal: "none"` |

## omp 19.7.0 `/switch` compact model picker (issue 936, captured 2026-12-21, scratch tmux)

Recorded from `@oh-my-pi/pi-coding-agent@19.7.0` in an isolated scratch tmux server
(`tmux -L collie-omp1970-lab -f /dev/null`, 160×40, 120×40 and 80×40) with a scratch `HOME`, dummy
provider keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, zero model turns) and
`setupVersion: 3`, `startup.checkUpdate: false`, under both `symbolPreset: unicode` and
`symbolPreset: nerd`. Each screen is `tmux capture-pane -p -e`. No user, host, path outside the
scratch `.cache/collie-lab/omp-1970-lab/project` folder, or real key appears in any file.

omp 19.7.0 draws `/switch` with `<display name>  <provider>` rows (`browser.setPickerNames(true)`),
appends ` · thinking <Level>` or ` · no thinking` to the status row for the pointed model, and adds
`⇥ provider · ←/→ thinking` to the session footer (125 cells total), so 120-column panes clip only the
trailing ` · Alt+P task model` toggle to `Alt+P …` while 80-column panes clip `⎋ close` off the screen.
Pinned by `web/src/lib/harness/omp/switch-v19.test.ts`, `switch.test.ts`, `modal.test.ts`, `omp.test.ts`
and `walk-pairs.ts`.

| Fixture | State | What it shows |
| --- | --- | --- |
| `omp--v19-7-0-switch--w160.txt` | `dialog` | Unicode 160×40, full footer, pointer on current `Claude Opus 4.6  Anthropic ●`, `· thinking High`, recents rule and 5 models: lifts |
| `omp--v19-7-0-switch-moved--w160.txt` | `dialog` | Same picker after one `Down` skipping the rule onto `Claude Haiku 5.5  Anthropic`: walk pair |
| `omp--v19-7-0-switch--w120.txt` | `dialog` | Unicode 120×40, footer ends `⎋ close · Alt+P …` (`⎋ close` intact): lifts |
| `omp--v19-7-0-switch-moved--w120.txt` | `dialog` | Same 120×40 picker after one `Down`: walk pair |
| `omp--v19-7-0-switch-search-short--w160.txt` | `dialog` | Search `opus-4-6`, 3 models, no scrollbar, blank padding rows, `Clear search`, current `Claude Opus 4.6  Anthropic ●` vs offered `Claude Opus 4.6  OpenRouter`: lifts |
| `omp--v19-7-0-switch-search-short-moved--w160.txt` | `dialog` | Same short search after one `Down` onto `Claude Opus 4.6  OpenRouter`: walk pair |
| `omp--v19-7-0-switch-thinking-off--w160.txt` | `dialog` | Search `gpt-`, pointer on `GPT-4o (2024-08-06)  OpenAI`, status row `· no thinking`: lifts |
| `omp--v19-7-0-switch-thinking-on--w160.txt` | `dialog` | Same picker after one `Down` onto `GPT-6.3 Astra  OpenAI`, status row flips to `· thinking High`: walk pair proving `coreSignature` and `question` blank the thinking suffix |
| `omp--v19-7-0-switch-overcontext--w160.txt` | `dialog` | Search `gpt-4`, pointer on `GPT-4  OpenAI ⦸ context>8.2k`, warning `⦸ context 12k exceeds 8.2k limit · compacts before the next turn`: lifts, over-context row excluded and counted |
| `omp--v19-7-0-switch-overcontext-moved--w160.txt` | `dialog` | Same picker after one `Down` onto `GPT-4.1  OpenAI`: walk pair |
| `omp--v19-7-0-nerd-switch--w160.txt` | `dialog` | Nerd preset 160×40, full footer with U+F0311 Enter, U+F0312 Tab, U+F12B7 Esc: lifts |
| `omp--v19-7-0-nerd-switch-moved--w160.txt` | `dialog` | Same nerd 160×40 picker after one `Down`: walk pair |
| `omp--v19-7-0-nerd-switch--w120.txt` | `dialog` | Nerd preset 120×40, footer ends `󱊷 close · Alt+P …`: lifts |
| `omp--v19-7-0-nerd-switch-moved--w120.txt` | `dialog` | Same nerd 120×40 picker after one `Down`: walk pair |
| `omp--v19-7-0-nerd-switch-search--w160.txt` | `dialog` | Nerd preset search `sonnet`, duplicate display names (`Claude Sonnet 4.5  Anthropic`) and `(batch)` suffix, `Clear search`: lifts |
| `omp--v19-7-0-nerd-switch-overcontext--w160.txt` | `dialog` | Nerd preset search `gpt-4`, captures the nerd over-context glyph U+F05E (` context>8.2k` and warning): lifts |
| `omp--v19-7-0-switch-clipped--w80.txt` | `dialog` | Unicode 80×40, footer clips at `type to s…` with `⎋ close` gone: declined by both `switch.ts` and `modal.ts` |
| `omp--v19-7-0-switch-quick-roles--w160.txt` | `dialog` | `@` quick-roles state (`Quick role switch …`): declined by `switch.ts`, Escape card via `modal.ts` |
| `omp--v19-7-0-switch-task--w160.txt` | `dialog` | `Alt+P` task-model state (`Switch Task Model`): declined by `switch.ts`, Escape card via `modal.ts` |
| `omp--v19-7-0-switch-nomatch--w160.txt` | `dialog` | Search `zzzznomatch` (`No matching models`): declined by `switch.ts`, Escape card via `modal.ts` |

## The survey questions on a narrow pane (field screens of 2026-12-22 and 12-23, Herdr ANSI)

Two field screens a phone could not read, saved with `herdr pane read --source visible --format ansi` and cut to the row of the last turn's `✻` summary. Transport CRLF is normalized to LF. Privacy: the session titles in the box's top edge, the faint suggestion in the box and the project name in the statusline were replaced with text of the same display width (`#233 demo session`, `#313 demo thread`, `clear the cache.`, `stop the log`, `demo-project`), so every rule and column is unchanged.

| Fixture | State | Reads as |
| --- | --- | --- |
| `claude--v2353-transcript-survey-wrapped-head--w69.txt` | 2.1.353 on Linux, 69 columns: the transcript question's head wrapped onto two rows, the update row under the keys | a `y`/`n`/`d` card over a live, empty box |
| `claude--v2332-survey-cut-gap-row--w54.txt` | 2.1.332 on macOS, 54 columns: the rating survey (`⏺`) over `new task? /clear to… · ✔ Update installed · resta…` | a `1`/`2`/`3`/`0` card over a live, empty box |

## A select dialog drawn over the live input box (captured 2026-12-16, Claude Code 2.1.348, Herdr)

In auto mode Claude Code 2.1.348 asks `Teach auto mode about your environment?` (`1. Yes`, `2. Not now`,
`3. Don't show again`, footer `enter to confirm · esc to cancel`) ABOVE its input box, and the box stays on
screen under it. The dialog holds the keys: a typed letter does not reach the box, Down moves the pointer, and
Esc answers `Not now`, after which the held message is sent (measured in the same lab). Every Claude grammar
read the box as "no dialog here", so the phone showed no buttons; `harness/claude/dialog-over-box.ts` reads it.
Captured from a throwaway Herdr session (`herdr --session` with its own `XDG_CONFIG_HOME`) running `claude`
with `--setting-sources project`, `--permission-mode auto`, a copied config whose `autoModeEnvSetup` count
makes the prompt show, and no plugins. Read with `herdr pane read --source visible --format ansi --raw`. One
length-preserving edit: the lab folder became `/tmp/claude-lab/over-box-v2348----------/work` in the reply and
`/tmp/claude-lab/obx-v2348----/work` in the banner. Nothing else was changed.

| Fixture | State / what's in it |
|---|---|
| `claude--v2348-dialog-over-box--w57.txt` | The dialog over the box at 57 columns, the mode row alone under the box |
| `claude--v2348-dialog-over-box-statusline--w119.txt` | The same at 119 columns, under a four-row statusline (a lab script's rows) and the mode row |
| `claude--v2348-dialog-over-box-statusline-moved--w119.txt` | The same after one Down: `❯ 2. Not now` |

### After `Yes` on the offer (captured 2026-12-18, Claude Code 2.1.351, Herdr)

The same throwaway session, a pane of 94 columns and 89 rows unless named, the setup run with both optional
reads off (`Shell history: NOT GATHERED`, `Other git repos: NOT GATHERED`) over the lab folder, with
`Bash` and `Bash(*)` seeded in the lab's `permissions.allow` so the last two screens appear. Each screen covers
the box and prints the keys of the row its pointer is on: `space to toggle` on a toggle or checkbox row,
`enter to continue` / `enter to confirm` on the button row. A Space toggled the row in the lab, as the
`-toggled` captures show. The same length-preserving edit of the lab folder as above. The proposal review
saved to the lab's own config folder; the checklist was left with Esc, nothing removed.

| Fixture | State / what's in it |
|---|---|
| `claude--v2351-auto-mode-setup-form--w94.txt` | The setup form, pointer on `Also scan shell history  on`: Toggle (Space), Cancel |
| `claude--v2351-auto-mode-setup-form-toggled--w94.txt` | The same after one Space: `off` |
| `claude--v2351-auto-mode-setup-pick--w94.txt` | `Pick which to remove`, pointer on `[ ] Bash`: Toggle (Space), Skip |
| `claude--v2351-auto-mode-setup-pick-toggled--w94.txt` | The same after one Space: `[✔] Bash` |
| `claude--v2351-auto-mode-setup-review--w94.txt` | `Review proposed auto-mode setup`, the whole proposal on screen: Confirm, Cancel |
| `claude--v2351-auto-mode-setup-review-cut--w54.txt` | The same on a pane of 54 columns and 38 rows: Claude prints `↑ 19 more lines` and the title and the allow carve-outs scroll away. No menu lifts (the generic menu finds no top), which is what ADR 0151 rule 7 asks of a Confirm over rules out of sight; the unread-dialog card offers Esc |
| `claude--v2351-dialog-over-box-six-rows-under--w94.txt` | The offer over the box with a five-row statusline and the mode row under it: no card can bind, so the unread-dialog card offers Esc |
