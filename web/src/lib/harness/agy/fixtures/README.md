# agy fixtures kept beside the reader

These screens are read by the tests of `web/src/lib/harness/agy/` only. The whole-corpus sweeps read
`web/src/fixtures/panes/` and do not see this folder.

## Feedback survey (Antigravity CLI 1.5.26 and 1.5.27)

| Fixture | What it holds |
|---|---|
| `agy--v1527-feedback-survey--w120.txt` | The survey in place of the input box: one transcript row and a short note, a blank row, the head `How's the CLI experience so far? Help us improve:`, the row `[1] Good  [2] Fine  [3] Bad  [0] Skip`, a blank row, `? for shortcuts` |
| `agy--v1527-feedback-survey-long--w120.txt` | The same survey under a longer transcript: a message, a thought row, a search, an edit and a summary |

Both are **rebuilt from an operator's phone screenshot, not captured.** The survey is drawn on a 5 percent
sample with a 30 day cooldown, so a lab could not raise it. The rows and their indent follow the screenshot
(about one space of indent on the head and the choices, `? for shortcuts` at column 0, two spaces between the
choices); the transcript text and the colours are invented and neutral. The words are the ones in the agy binary.
The follow-up screen that "Bad" probably opens ("Got stuck (e.g., unable to recover from an error)" is in the
binary) has not been seen and is not here: it reads as the unread-dialog card, as before. Replace both files
with real captures when a pane shows the survey.
