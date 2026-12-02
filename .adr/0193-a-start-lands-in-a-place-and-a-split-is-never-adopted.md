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
   `{ kind: "space" }`, `{ kind: "tab", anchorPaneId }` or
   `{ kind: "pane", anchorPaneId, direction: "right" | "down" }`. What runs (a row, an agent, a shell)
   and where it lands are independent, so every kind of start works in every place, with the request
   id, the receipt, the typing and the audit it already has. No new route, no new row in the rights
   table. The phone's `paneId` is the frozen old spelling of a tab beside a pane; a body with both is
   refused. A start with `place` must name a `requestId`, whoever calls (`400 launch.bad_place`,
   `no_request_id`): the receipt is what keeps a lost split from being made twice, and a caller with no
   id would split again on its retry.

   **`{ kind: "tab", spaceId }` is cut from build 1.** No caller asked for it, and it brought its own
   refusal, folder default and audit key; with one anchor kind every anchor is looked up one way. The
   strict parser makes the cut safe to undo: `spaceId` is an unknown key today.
2. **One strict parser.** Inside `place` an unknown key, kind or direction, a missing or doubled
   anchor, a direction on another kind and a value that is not a string are `400 launch.bad_place`.
   That is what lets a later build add `ratio`, `left` or `up` and have an older build refuse the body
   instead of reading a split as a tab. An id is matched exactly: a value with white space around it is
   refused (`padded`), never trimmed into another pane's id. The grammar is one table with the version
   each kind, key and direction came in, and the version a body needs is derived from it, never
   remembered.
3. **`splitPane` is one verb with one capability.** Right or down, half, beside one pane, and never a
   focus change, also in a background tab. Herdr (`pane.split`, `focus: false`) and tmux
   (`split-window -d`) declare it; every other adapter answers `unsupported`. The anchor becomes half as
   wide or half as high, and the program in it gets a resize. A tab zoomed on one pane stays as the person
   sees it: tmux splits with `-Z` when the window is zoomed (a plain split unzooms it, and `-Z` on a window
   that is not zoomed zooms it, both probed on tmux 3.7c), and Herdr, whose `pane.split` unzooms the tab
   and has no flag against it, is refused (`the tab is zoomed on one pane`, probed on herdr 0.9.5). Herdr
   also never refuses a small pane (it made a pane 0 columns wide), so its adapter refuses an anchor whose
   half would hold no cell, as tmux's own "no space for a new pane" does. A later modifier (a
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
5. **The answer says where the start landed: `placed`.** Every success of `POST /api/launch` carries
   `placed`, the place applied, in the form of `place`, also for the phone's `paneId` and for a body
   with no place. The case it guards: a build before this one ignores `place` and opens a new space with
   a 200, and a client could not tell. An `ok: true` with no `placed` came from such a build. The
   receipt stores `placed` as one optional field, so a replay answers the first run's place and never
   compares it with the new body's. 1.31.0's receipt reader names each field it takes and ignores the
   rest, so a downgrade keeps the receipt and only loses `placed`.
6. **One status per code.** One table beside the error codes (`LAUNCH_STATUS`) gives every launch
   refusal its HTTP status, and the member's route and the lead's gate both read it, so a code never has
   two statuses: `launch.bad_place` 400, `launch.pane_unknown` 404, `launch.place_unsupported` and
   `launch.member_too_old` 409, `pane.create_failed` 409, `write_outcome_unknown` 504.
   `pane.create_failed` leaves the 200 of its siblings on purpose: the code is new, the API is
   experimental, and a program must not read a failed split as a success. `tab.create_failed` and
   `workspace.create_failed` keep their 200; changing them would break the phone's reading of today.
   Checks run in one order on the member and on the lead: the body, the request id, the capability,
   then the anchor; a fact about the machine before a fact about the moment.
7. **The crew refuses on the lead, before the dial.** A member announces `launchPlace` (the grammar it
   reads, 1) in `hello`. The lead reads `place` with the same parser (400), refuses a member that
   announced no grammar as new as the body needs (`409 launch.member_too_old`), and for a pane refuses a
   member whose announced block lacks `splitPane`, read fail closed (`409 launch.place_unsupported`). A
   member whose current link has not answered a `hello` yet is not an old member: the lead answers its own
   `503 host_unreachable`, try again. The config body publishes a member's `launchPlace` capped at the
   lead's own, so a client never sends a newer shape through an older lead.
   An older member therefore never sees a `place` and never turns a wanted split into a tab. **Every
   later addition inside `place` raises `LAUNCH_PLACE_VERSION`**; the crew protocol's own version does
   not move.
8. **A `control` token never names a place.** Its start stays `{ command, cwd }` (ADR 0189); the owner's
   token must name a request id, and its once-store digests the whole body, `place` included.

## Out, with the seam left

- A layout read (a tab's split tree and sizes): its own capability and its own read.
- `left`, `up`, a ratio, moving, swapping and resizing panes: each a new capability name and a new
  `launchPlace` number.
- A split where another program owns the layout (the Herdr core), on zellij (it splits only the focused
  pane), and on the window-based adapters: they declare `splitPane` absent.
- Adoption of a lost split: possible for an adapter that can tag a pane when it makes it and read the
  tag back. Then the look matches the tag, never "one new pane".
- The Herdr core is the next adapter to split. It needs a verb herdr-app answers for a place in the split
  tree it owns, with the new pane's id in the answer and no focus change, and that verb's refusals for a
  gone anchor and a pane too small; then it declares `splitPane`, with no change above the port.
- `{ kind: "tab", spaceId }`: a new kind of anchor, a new `since` in the grammar table and a raised
  `launchPlace`.
- The phone keeps `paneId`; it moves to `place` when that route is next touched.

## Consequences

- A program can split today on Herdr and tmux; a lost answer costs the caller one more look of its own
  and never a second pane or a stray command line.
- Each addition to the grammar costs one integer and one gate on the lead, and a member one release
  behind refuses nothing it could have done.
- Revisit point 4 only with a tag the multiplexer itself returns, never with a better guess.
- The look that finds a lost tab or space by its folder or label stays as it was (M100). It is a known
  and accepted older risk: two creates in one folder in the same moment can be confused. This change
  does not make it stronger or weaker; it only keeps the split out of it.
