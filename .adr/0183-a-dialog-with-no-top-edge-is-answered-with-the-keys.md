# 0183: A dialog with no top edge is answered with the keys, never from a card

- **Status:** Accepted (2026-11-25), the owner's choice of option A in the tall-dialog design note
- **Date:** 2026-11-25
- **Trail:** The field report of 2026-11-25: a Claude Code permission for a long heredoc was taller than the
  phone's pane, its card refused the tap and the composer fell back to the Keys pad. The note weighed two
  other roads: recognise the cut dialog by its bottom rows and its overflow row, and read the scrollback for
  the top edge. Files: `bridge/surface/ask.ts` (`NO_EDGE_DETAIL`), `web/src/lib/surface/lift.ts`
  (`askOfLift`), `web/src/lib/surface/surface.ts` (`Ask.edge`), `web/src/components/card-dock.tsx`,
  `web/src/components/agent-chat.tsx`, `web/src/lib/harness/claude/prompt-select.ts` (the overflow row).

## Context

An ask id is bound to the dialog's own rows, from its top edge to the footer (M56 spec 08, commit
`3b80fdb3b`). Binding to the rows above the dialog had refused every tap, because a blinking tool bullet
there moved the binding. A dialog taller than the screen shows no top edge, so it has nothing to bind to,
and the bridge refuses each answer to it with `NO_EDGE_DETAIL`. The phone still drew Yes and No for it. The
person tapped, was refused, and only then saw the way on.

Two roads were turned down. Binding the whole screen read when the bottom rows look like Claude's own (the
gutter, one pointer, the overflow row, no input box) cannot tell two commands with the same visible tail
apart without the hook's input, and Claude's overflow row is not confirmed by a capture. Reading the
scrollback finds nothing: Claude runs on the alternate screen and clips the dialog itself, and on Herdr the
only read that reaches higher moves the operator's terminal.

## Decision

1. **The refusal is the gate.** A dialog lifted with no region is refused before any key, `no_plan` with
   `NO_EDGE_DETAIL`, for every caller (the phone, the CLI, the API, a trick). Collie sends no key for it and
   offers no override.
2. **The ask says so before a tap.** The bridge serves such an ask with `edge: "missing"`. Every other ask
   carries no `edge` field.
3. **The card offers no option.** For a marked ask the phone draws the exit card over the dialog's own rows,
   with one sentence: Enter takes the marked option, Esc cancels. The Keys pad opens once for that dialog.
4. **The card's words name no vendor.** Today only the Claude grammar lifts a dialog with no region.

## Consequences

- A tall permission costs the person the pad instead of a tap. That is the price of never binding a tap to
  rows Collie did not see.
- Revisit when a capture confirms Claude's overflow row and the hook's input can name the request: then a
  marked ask may bind to the whole read plus the hook, and get its buttons back.
