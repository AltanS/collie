# 0210: A notice a narrow pane wrapped or cut still reads

- **Status:** Accepted
- **Date:** 2026-12-23
- **Amends in scope:** [ADR 0109](./0109-an-above-prompt-notice-is-not-a-modal.md), whose notice shape was drawn for a wide pane: a head on one row, and gap rows printed whole.
- **Trail:** two field screens of 2026-12-22 and 12-23 on which every phone send was refused `unconfirmed` with `modal: "unreadable"` (fixtures `claude--v2353-transcript-survey-wrapped-head--w69.txt`, `claude--v2332-survey-cut-gap-row--w54.txt`). Files: `web/src/lib/surface/notice.ts`, `idle.noticeGapItems` in `web/src/lib/surface/profile.ts` and `web/src/lib/surface/profiles/claude.json`.

## Context

A phone that attaches to a pane narrows it, and Claude Code lays a notice out to the width it has. ADR 0109's reader took only the wide layout, and two screens showed what that costs:

- **The head wraps.** At 69 columns, 2.1.353 word-wraps the transcript question's head onto a second row indented by two spaces (`… to help us improve`, `  Claude Code?`). A head was one row, so the full pattern never matched.
- **A gap item is cut short.** Claude Code draws each item of the middot-joined row under the keys with Ink's `wrap: "truncate"`, so at 54 columns 2.1.332 printed `new task? /clear to… · ✔ Update installed · resta…`. A gap pattern matched only whole items. `restart to apply` in lower case, the native updater's own wording in the 2.1.330 to 2.1.336 bundles, was in none of them either.

The other road was to undo the wrap for the whole screen before any reader runs. ADR 0008 rules that out: the grid carries no soft-wrap mark, so a guess would change every reader's input and the fixture corpus would stop being a safety net.

## Decision

The notice shape gains two readings, each named and fail-closed:

- **A head may span up to three rows.** When no head pattern matches a row, the reader joins it with the continuation rows under it, one at a time, and tries the full pattern again. Each break is checked on the row it ends: a row joins only when the row over it, as drawn, could not have held the next row's first word within the box's width less two columns. The box's top edge spans the pane, so its width is the width the harness wrapped to. A head the text broke where a row had room, such as an agent quoting the question in its reply, is not joined. The joined rows belong to the head and do not count against the three continuation rows, so a link the width breaks still fits under it.
- **A gap row may be made of named items cut short.** `idle.noticeGapItems` names each item as a stem and the rest, where `{n}` stands for a token count. A row of one to three items joined by ` · `, each printed whole or cut with `…` after its whole stem at a start of the rest, is a gap row. A cut inside the stem, a `…` that does not end its item, and a start that is no item's (`◎ /loop active (9m) · Enter to se…`) are not, so a dialog's hint row is never skipped under a notice. The profile reader refuses a stem shorter than six characters and a stem or rest that prints a key (`1: Yes`), so a cut key row can never pass as a gap.

claude.json names the `/clear` hint (stem `new task?`) and the update row's four wordings (stem `✔ Update`) as gap items. The `noticeGaps` patterns stay as they are.

## Consequences

The two survey questions lift as their cards on a narrow pane (tested down to 40 columns for the transcript question and 35 for the rating survey), and a phone send is no longer refused under them. What stays out, and reads as before:

- a key the width cut mid-label;
- a head cut rather than wrapped;
- a link that takes more than three rows;
- a cut `◎` status pill, usage row or token count, which are still `noticeGaps` patterns only;
- a lowercase `restart to update` printed whole, which no capture shows yet.

Each falls back to the strong cue and the manual Send, as any row out of the notice's order does.
