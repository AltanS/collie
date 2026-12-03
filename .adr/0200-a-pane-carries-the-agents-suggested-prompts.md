# 0200: A pane carries the agent's suggested prompts as one value, read by two sources and shown only when the agent has settled

- **Status:** Accepted
- **Date:** 2026-12-02
- **Trail:** pull request 434 (@kankunnawat, Herdr pane tokens as chips in Chat), taken over by the owner's word of
  2026-12-02 with a switch in Settings, on by default; his choice of both sources the same day. Files:
  `bridge/suggestions.ts` (the one cleaner, the gate, the contract number), `bridge/mux/herdr/client.ts`
  (`paneSuggestions`), `bridge/state-engine.ts` (`readScreenGhosts`, the settle after the status is final),
  `bridge/surface/shadow.ts` (`ghostOf`), `web/src/lib/surface/frame.ts` (`ghostSuggestion`),
  `bridge/answer-mask.ts`, `bridge/crew/merge.ts`, `web/src/components/agent-chat.tsx`,
  `web/src/components/composer.tsx` (`insertDraft`). Tests: `bridge/suggestions.test.ts`,
  `bridge/suggestions-seams.test.ts`, `bridge/crew/lead-suggestions.test.ts`,
  `web/src/lib/surface/ghost.test.ts`, `web/src/components/agent-chat.test.tsx`.

## Context

An agent that has finished its turn often knows what a person will want next. Two places show it. A
program can publish up to three texts as Herdr pane tokens (`suggestion_1` to `suggestion_3`), which is
what pull request 434 read. A harness can also draw its own grey suggestion in its empty input box, which
the Surface readers already find, because they must tell it from typed text before they can say the box is
empty. A second client (the terminal client, a program with a token) needs the same fact, so a value that
only the web app computes from a screen would be a gap.

## Decision

1. **One value on the pane row, `suggestions`.** A list of at most three `{text, source}`. `source` is
   `tag` (the Herdr tokens, in the agent's order) or `ghost` (the harness's grey suggestion, after the tags,
   when there is room and the text is not already there). The list is the bridge's answer, so every client
   draws the same thing.
2. **The bridge gates it.** The list is dropped unless the agent is `idle` or `done`, after the status is
   final in that poll. A client never checks the status itself.
3. **The ghost costs no read.** It is taken from the frame the Surface reads on every poll for every agent
   pane, open or not, by a pure function of that frame (`ghostSuggestion`). Collie makes no extra screen
   read for it, and an idle pane nobody has open carries its ghost as well. Two things make a ghost, both
   data and no harness name in shared code: a profile that says any text in its empty box is a placeholder
   (`idle.placeholders.anyText`), read from a styled screen (today Claude Code and mcode); and a
   suggestion the Send Protocol proved for that pane (`markSuggestion`, today omp), while the box still
   shows the proven words in the proven colour. A fixed hint the profile lists is never a suggestion on the
   first road. The proven road needs no such test: the proof is the words themselves.
4. **Program text, one function.** A suggestion is cleaned (escapes and control characters out, blanks
   folded), capped at 200 graphemes and, under `COLLIE_REDACT`, dropped when the secret mask would change it, by the one function of
   `bridge/suggestions.ts` and the one mask of `bridge/answer-mask.ts`. A crew lead cleans a member's list
   again. The text is never in the `see` view (the local key's field list leaves it out), a console line,
   the event bus, a receipt, the audit log, a trouble row, the install ping or a push.
5. **A tap drafts, never sends.** The chip puts its text in the composer through `insertDraft` and focuses
   the box. An empty box takes the text, a typed one gets it after a space.
6. **The switch is a Settings row,** **Suggested prompts** in Settings, Chat and terminal, on by default,
   per device, in the display preferences blob that the nearest display toggle uses. Off draws no row. The
   bridge still sends the list; reading it costs nothing.
7. **The capability is `suggestions: 1` in `/api/config`,** with the per-host rule of `launchPlace`: a
   crew member announces it in its `hello`, and the lead publishes the lower of its own and the member's.
   No number means the machine writes no such field.
8. **The row stands down while the soft keyboard is up,** so it can never cost the input its room.

## Consequences

- No write route and no new token level. The field rides `GET /api/snapshot` at `read` level and above.
- A 1.31 client ignores the field. A 1.31 bridge sends none, and a client that finds no `suggestions` in the
  config draws nothing.
- Claude Code and mcode give a ghost from their profile, and omp gives one after a request proved its
  suggestion (issue 854). herdr-core sends no styles, so it gives none on the profile road. Another harness
  is profile data and needs no change in the shared code.
- Herdr 0.9.5 and later may carry the tokens; nothing here proves it on a real build. A Herdr that sets
  none gives a pane no tag suggestions.
- A suggestion is never run, and is never a reason for a push or a state change.
