# 0193: A start lands in a place, a split is its own capability, and a split is never adopted by a look

- **Status:** Accepted
- **Date:** 2026-12-01
- **Amends in scope:** [ADR 0145](./0145-a-start-names-what-to-run-and-a-retry-lands-on-its-receipt.md):
  a start also names where it lands; "a create nobody can confirm stays unknown" holds for a split with
  no look at all.
- **Trail:** the first concept of M110 (`experiments/pane-split/CONCEPT.md`, 2026-12-01) found a lost
  split again as "the one new pane in the anchor's tab", and proposed one general `createPane`; the
  second opinion of the same day (`experiments/pane-split/gemini-review.md`) argued both down. Files:
  `bridge/launch-place.ts` (the parser, `LAUNCH_PLACE_VERSION`), `bridge/server.ts` (`placementTarget`,
  `createRecorded`), `bridge/mux/types.ts` (`splitPane`), `bridge/mux/conformance.ts`
  (`aSplitNeverMovesFocus`), `bridge/crew/forward.ts` (`placeRefusal`).

## Context

A program with the owner's token (the first is `collie-tui`) wants a start beside the pane the person
looks at, on its right or below it, as a multiplexer's split keys do. Until now a start
(`POST /api/launch`) made a new space, or with the phone's `paneId` a new tab in that pane's space, and
the mux port had `createSpace` and `createTab` only. Three roads were open: a new route for a split, a
general `createPane(place)` on the port, and a create flow that finds a lost pane again as it finds a
lost tab.

## Decision

1. **The place rides the start, as one object.** `POST /api/launch` takes an optional `place`:
   `{ kind: "space" }`, `{ kind: "tab", anchorPaneId }`, `{ kind: "tab", spaceId }` or
   `{ kind: "pane", anchorPaneId, direction: "right" | "down" }`. What runs (a row, an agent, a shell)
   and where it lands are independent, so every kind of start works in every place, with the request
   id, the receipt, the typing and the audit it already has. No new route, no new row in the rights
   table. The phone's `paneId` is the frozen old spelling of a tab beside a pane; a body with both is
   refused.
2. **One strict parser.** Inside `place` an unknown key, kind or direction, a missing or doubled
   anchor, a direction on another kind and a value that is not a string are `400 launch.bad_place`.
   That is what lets a later build add `ratio`, `left` or `up` and have an older build refuse the body
   instead of reading a split as a tab.
3. **`splitPane` is one verb with one capability.** Right or down, half, beside one pane, and never a
   focus change, also in a background tab. Herdr (`pane.split`, `focus: false`) and tmux
   (`split-window -d`) declare it; every other adapter answers `unsupported`. A later modifier (a
   ratio, `left`, `up`, the whole tab) is its own capability name. The port keeps one verb per
   capability and one conformance call per verb: a polymorphic `createPane` would move three
   capabilities into branches inside every adapter, and a layout that the bridge owns one day lives
   above the port, in the start's switch on the place, not in the port.
4. **A split is never adopted by a look.** When a split's answer is lost (`unconfirmed`), the start
   answers `write_outcome_unknown` at once, reads no snapshot and types nothing, and its receipt stays
   unknown, so a retry with the same id never splits again. A tab or a space is found again by its
   folder or its label. A pane has neither, and the one new pane in the anchor's tab may be one the
   person at the desk or another caller split in that moment: adopting it would type this start's
   command line into somebody else's shell. The route test names this case; the type keeps a pane
   create away from the look.
5. **The crew refuses on the lead, before the dial.** A member announces `launchPlace` (the grammar it
   reads, 1) in `hello`. The lead reads `place` with the same parser (400), refuses a member that
   announced no grammar as new as the body needs (`409 launch.member_too_old`), and for a pane refuses a
   member whose announced block lacks `splitPane`, read fail closed (`409 launch.place_unsupported`).
   An older member therefore never sees a `place` and never turns a wanted split into a tab. **Every
   later addition inside `place` raises `LAUNCH_PLACE_VERSION`**; the crew protocol's own version does
   not move.
6. **A `control` token never names a place.** Its start stays `{ command, cwd }` (ADR 0189); the owner's
   token must name a request id, and its once-store digests the whole body, `place` included.

## Out, with the seam left

- A layout read (a tab's split tree and sizes): its own capability and its own read.
- `left`, `up`, a ratio, moving, swapping and resizing panes: each a new capability name and a new
  `launchPlace` number.
- A split where another program owns the layout (the Herdr core), on zellij (it splits only the focused
  pane), and on the window-based adapters: they declare `splitPane` absent.
- Adoption of a lost split: possible for an adapter that can tag a pane when it makes it and read the
  tag back. Then the look matches the tag, never "one new pane".
- The phone keeps `paneId`; it moves to `place` when that route is next touched.

## Consequences

- A program can split today on Herdr and tmux; a lost answer costs the caller one more look of its own
  and never a second pane or a stray command line.
- Each addition to the grammar costs one integer and one gate on the lead, and a member one release
  behind refuses nothing it could have done.
- Revisit point 4 only with a tag the multiplexer itself returns, never with a better guess.
