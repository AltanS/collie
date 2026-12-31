# 0151: A dialog becomes a card by its own words, and a tap sends what the screen printed

- **Status:** Accepted (2026-11-16). Amended in scope by [ADR 0142](./0142-when-collie-is-not-sure-the-person-decides.md) (rule 2, 3f; not built yet). Amended 2026-11-26: rule 3h, a key recipe proven in a live lab (issue 866); 2026-11-30: 3h on omp 19.1.1; 2026-12-30: 3h and rule 8, checkboxes and several questions on omp 19.9.0
- **Date:** 2026-11-16
- **Supersedes:** ADR 0054, ADR 0055, ADR 0056, ADR 0058, ADR 0059, ADR 0061, ADR 0076, ADR 0077, ADR 0078, ADR 0079, ADR 0098, ADR 0108, ADR 0133
- **Retires:** ADR 0072 (rule in `web/src/lib/table-run.ts`)
- **Trail:** the `/model` digit probe of ADR 0009, the owner's `/effort` slider of 2026-09-21 and asks
  to put a card down and dock it in one place, the counsel on ADR 0078 (a six-row cut of a write),
  issue #354 (bind the ticking rows), PR 397, issues 412, 416, 455 (a grammar per pi extension), issue
  #372, PR 336, the trouble tally of 2026-11-07. Files: `web/src/lib/harness/`
  (`menu-hints.ts`, `prompt-model.ts`, `conformance.ts`, `claude/`, `omp/`, `pi/`),
  `web/src/lib/prompt-action.ts`, `bridge/prompt-binding.ts`, `web/src/components/card-dock.tsx`

## Context

An agent asks the person things on its own screen: a picker, a permission, a question, a scale.
Collie lifts such a dialog into a card, and a tap types keys into a live terminal. About twenty
records shaped this one dialog at a time. An unread screen and the hard stops belong to ADR 0142;
ADR 0080 (walk, read back, confirm) and ADR 0113 (the AskUserQuestion field) stay live.

## Decision

1. **A dialog becomes a card only by its own words.** A grammar names its dialog by its title, body
   or exact footer, and fails closed: a shape no capture shows declines. A family test that makes other
   grammars stand down answers from the dialog it names, never from one line any screen may print. The
   generic menu runs after every dialog grammar. A screen nothing reads is ADR 0142's unread screen.
2. **Collie sends only keys the screen printed, plus the arrows of a walk, plus the named exceptions.**
   Printed means a footer hint, a key on the dialog's own row (a numbered option, a notice's `1:`), or
   a pointer, which licenses the arrows of its list. A menu card's keys come from a short whitelist
   and are never a digit; the generic menu takes them from the footer plus the arrows the screen
   advertised. A row's digit is sent only by that dialog's own grammar, never by the generic menu.
3. **The named exceptions.** Each is one dialog or one action step:
   a. Claude's `/resume` picker commits with an Enter its footer never prints.
   b. Claude's "Switch model?" confirmation prints no footer; a tap is the walk, then Enter.
   c. Claude's plan feedback row commits the typed text with an Enter the footer does not print.
   d. Antigravity's `/artifact` review sends Enter on a row and `Tab, Enter` for Submit.
   e. On a list the grammar declared `clampedEnds`, an edge row commits with one more arrow (rule 6).
   f. The unread-dialog card offers its adapter's declared cancel key, only on the adapter's own
      modal evidence (omp: its key-hint footer, or omp 19's footerless Ask form holding the keys over its working row's escape keycap, or the titled box of the `/resume` picker or the `/login` provider list at the tail, `omp/modal.ts`, `omp/ask-form.ts`; ADR 0053, changed by 0142).
   g. A field Collie types into is cleared with edit keys the screen does not print: AskUserQuestion's
      `ctrl+u ctrl+k` (ADR 0113) and the preview note's `ctrl+k` and Backspace sweep.
   h. A key recipe proven in a live lab, for a dialog that prints no key. It may be sent only when all four hold: (i) a live lab recorded what each key of the recipe does on that dialog, and the lab note is named; (ii) every key is followed by a read that must match the expected next state, as rule 5 does: each tap is one walk, one read back and one commit, and the next step is its own card, read off the screen again; (iii) no key of the recipe can submit another answer than the tapped one in any state the lab reached; (iv) a failed
      check stops the recipe, sends nothing more and tells the person what the screen shows. The first case is omp 19's one-question, single-choice Ask form (`omp/ask-form.ts`, lab note `omp/ASK_NOTES.md`, "omp 19: the answer"). A tap on an option walks to it and sends Enter. On 19.1.1 that Enter submits a one-field form, and the box collapsed to `✔ <label>` must name the tapped option or the tap is not reported as answered (lab of 2026-11-30); on 19.0.0, and past `Other`, it opens the review page. Only a review page with the question marked, exactly one marked answer and the pointer on Submit is a card, and its Submit is Enter. A one-question review with no answer keeps 3f's card. Since 2026-12-30 (lab note "omp 19.9.0: checkboxes and several questions") a form of several questions is one card per screen, the open question or the review page, and a checkbox question is a multi-select card. A tap on a checkbox walks to the row and, after a read that shows the pointer there, sends Space. Submit of a sole checkbox question is Enter, which on omp first ticks the pointed row when nothing is ticked, so (iii) holds only because the card sends no Submit until a row is ticked. In a form of several, Right goes on and changes no answer, Left goes back from the review page, and only the review page submits, with Enter, showing every answer and every gap. A text question, a deck and the pointer on `Other` keep 3f's card.
4. **A printed scale is chips.** When the screen prints the whole scale an `←/→` row moves along, each
   value is a chip, and a tap sends the footer's arrow, repeated by the distance. The scale is part of
   the menu's identity. Fewer than two values, or a value not among them, keeps the plain arrows.
5. **A pointed list is walked, verified, then confirmed (ADR 0080).** A plan is `pointerWalk`: arrows of one direction, then the commit key. The pointed row shows `❯`, because a bare
   Enter takes it. The arrows go bound to the tapped screen; Enter goes only bound to a fresh read with the pointer on the tapped row. A grammar never shapes a plan to survive a race.
6. **On omp's tool approval, a race never turns a denial into an approval.** On the clamped list of omp 18.1 to 18.6, the first row
   commits as `Up, Enter` and the last as `Down, Enter`, so a desk arrow between the bridge's read and its send cannot move the commit
   off the tapped edge row. On the wrapping list of 18.12, Deny is the footer's own Escape, which denies from any row; a desk arrow can
   only move an approval to its neighbour.
7. **A card shows what it binds, or declines.** The omp approval card carries every row of the command
   or the write; a body the agent cut, a hidden or bidi character or a clipped row declines. The omp
   model picker never offers a row whose Enter compacts the session or re-applies the current model.
   The omp plan review declines while a row may be disabled, because the arrows would skip it.
8. **A card types only into a field it modelled:** AskUserQuestion's answer, Claude's plan feedback
   row and the preview note. Search boxes, note keys and footer actions with no field on the model stay
   on the Keys pad. A multi-select with no measured toggle recipe (pi, omp before 19) stays raw.
9. **Every card tap is bound; a multi-select macro binds its first write.** The phone sends the
   region as `expected_prompt`, and the bridge refuses the keys unless that region ends in the last
   six non-blank rows of a fresh read. A grammar may widen that to twelve when it read every row
   below as its own live chrome (`bindTail`), cut rows to the columns it read (`bindColumns`), or
   bind a pointer drawn as a style (`styledSignature`, ADR 0080). The bridge holds no grammar.
10. **One dock, one card, a way to put it down.** Every card renders in one dock above the belt,
    outside every scroller, capped. A Terminal control shows the rows it replaced, for that dialog
    only. The draft notice and held sends float over the mirror's bottom edge and move no footer row.
    Chat and the mirror end above them, by one room shared with the model tag: the larger of the two, as a card covers the tag's corner.

## Today in the code

- Rule 1: `classifyFooter` needs `namesTrustDialog` (`harness/claude/markers.ts`); `menu` runs after
  the specific grammars in `CLAUDE_DIALOG_DETECTORS` (`harness/claude/index.ts`).
- Rule 2: `menuKeyFor` has no digit branch (`harness/menu-hints.ts`). `describeAdapterConformance`
  (`harness/conformance.ts`) checks over each adapter's own captures: every `menu` key round-trips
  through `menuKeyFor` and none is a digit; a notice card's keys are exactly the digits (letters under
  a `letters` head) its key block printed, in order; a walk is arrows of one direction then Enter, at
  most one row on `["Enter"]`; every key is a valid Herdr key (`isValidHerdrKey`). Since M102 spec 03
  every key a lifted block can emit (`emittableKeySends`: plans, a walk's commit, the sticky arrow,
  the clears, the declared key) is printed on its screen (`printedKeys`), an arrow its pointer
  licenses, or an `UNPRINTED_KEY_EXCEPTIONS` entry for that harness; else it is an
  `unprintedKeyFindings` line, run as an expected failure while it waits for a decision.
- Rule 3: the closed list `UNPRINTED_KEY_EXCEPTIONS` (`harness/conformance.ts`), pinned at eight.
  a. `harness/claude/resume.ts`. b. `harness/claude/switch-model.ts`. c. `submitPromptFeedback`
  (`web/src/lib/prompt-action.ts`, `grammar/PLAN_FEEDBACK_NOTES.md`). d. `harness/agy/artifact.ts`.
  e. `commitKeysFor` (`harness/prompt-model.ts`), declared in `harness/omp/approval.ts`,
  `harness/kiro/workspace-trust.ts` and `harness/claude/first-run-theme.ts`. f. `cancelKey` in each adapter's `index.ts`. g. `clearField`
  (`web/src/lib/answer-field.ts`); the note clear (`web/src/lib/preview-action.ts`). h. `detectAskFormPromptRegion` and `detectAskFormMultiRegion` (`harness/omp/ask-form.ts`), matched by the box title, `Ask` or `Ask · N of M answered`; the checkbox walk is `toggle: "walk"` (`web/src/lib/multi-select-action.ts`).
- Rule 4: `MenuLeftRight.values`, `menusSameIdentity` (`harness/menu-model.ts`); `menu-block.tsx`.
- Rule 5: `pointerWalk`; `splitWalk`, `sameKeysModuloWalk`, `identityDiff` (`harness/prompt-model.ts`);
  `submitPromptOption`, `walkVerifyCommit` (`web/src/lib/prompt-action.ts`); `WALK_PAIRS` and the
  shrinking `WALK_GAPS` (`harness/walk-pairs.ts`).
- Rule 6: `detectBlankRowApproval` sets `clampedEnds`; `detectDividedApproval` makes Deny `["Escape"]`
  (`harness/omp/approval.ts`, header). `commitKeysFor` adds the arrow only on a vertical list.
- Rule 7: `hasHiddenCharacter`, `MAX_REGION_CHARS` = 32000 (`harness/bound-region.ts`); the skipped
  rows of `harness/omp/switch.ts`; `KEEP_CONTEXT_DECLINE_RATIO` = 0.9 (`harness/omp/plan-review.ts`).
- Rule 8: `fillAnswerField` (`answer-field.ts`); `submitPromptFeedback` (`prompt-action.ts`); the note
  flow (`preview-action.ts`); multi-select left raw for omp 18 in `harness/omp/ASK_NOTES.md` and in `detectPiQuestion`.
- Rule 9: `DEFAULT_PROMPT_TAIL_LINES` = 6, `verifyPromptBinding` (`bridge/prompt-binding.ts`);
  `checkPromptBinding`, one read, text then style at the same place, `MAX_EXPECTED_PROMPT_CHARS` =
  32768 (`bridge/server.ts`); `tailLinesFor`, `MAX_TAIL_LINES` = 12 (`web/src/lib/tail-lines.ts`).
- Rule 10: `CardDock` (55dvh, 40dvh with the keyboard up); `PromptPanel`, `rawMode`; `HeldCard`; `useFloatingClear`, `bottomRoom`.

## Consequences

- Not in the code: ADR 0058 asked a record per new unprinted key; 3b, 3c and 3d have none, so rule 3
  is that list. ADR 0053's capture lab re-run per Claude Code version is a ritual, not code.

- A walked tap costs one more read and can leave the pointer moved with nothing committed. A gap of
  milliseconds stays between the bridge's read and its send, except on a clamped edge row.
- Uncaptured shapes (new presets, clipped footers) decline to ADR 0142's unread screen. Revisit when
  a multiplexer gains a conditional send, or a harness a structured answer path (ADR 0024 decides).

## What we tried before

- 0009, 0053: footer keys only and no digit on a generic menu; the unread card (both wait on 0142).
- 0054: chips. 0055: a pointed list in one batch, until 0080. 0058: `/resume`'s unprinted Enter.
- 0056, 0059, 0061: a card can be put down, docks above the belt; notices float. 0072: a box pans.
- 0076 to 0079, 0133: omp's modal gate, `/resume`, Ask, tool approval, model picker, plan review.
- 0098: pi questions by shape and footer. 0108: a dialog over live chrome declares its tail.
