# 0205: A person puts a session under another one, and the bridge of its machine keeps the choice

- **Status:** Accepted
- **Date:** 2026-12-03
- **Amends:** [0204](0204-the-bridge-resolves-who-started-whom.md) — a third source, `person`, between `mux`
  and `tag`; item 8's interim move rule no longer covers a row a person places.
- **Trail:** the owner's request of 2026-12-03 (a session goes into another one's subtree by a drag, and out
  again), no pull request. Files: `bridge/pane-parent-store.ts`, `bridge/pane-parent-route.ts`,
  `bridge/pane-relation.ts`, `bridge/state-engine.ts` (`applyRelationsNow`, `withPerson`), `bridge/server.ts`
  (`parentRoute`), `bridge/error-codes.ts` (`RELATION_REFUSALS`), `bridge/api/http-routes.ts`,
  `bridge/owner-client.ts`, `bridge/crew/forward.ts`, `bridge/crew/router.ts`, `bridge/crew/lead.ts`,
  `bridge/index.ts`, `web/src/lib/types.ts`, `scripts/api-reference.ts`, and the tests
  `bridge/pane-parent-store.test.ts`, `bridge/pane-relation-person.test.ts`, `bridge/pane-parent-route.test.ts`,
  `bridge/pane-parent-server.test.ts`, `bridge/pane-parent-views.test.ts`, `bridge/state-engine-parent.test.ts`,
  `bridge/crew/parent-forward.test.ts`, `bridge/crew/merge-person.test.ts`.

## Context

ADR 0204 nests a session under another only when a program says so: the Herdr core's record (`mux`) or a
pane's tags (`tag`). The owner wants to do it by hand: drag a session into another one's subtree, and out
again. Item 8 of 0204 called the move rule of a nested row "interim, until the owner decides". He decided.

A tag cannot carry the choice: only Herdr has pane tags, a tag is any program's claim, and writing one would
make Collie a writer of the multiplexer's state. The order of ADR 0202 cannot carry it either: a place in a
list and a parent are two facts, and a client that knows only the order must keep working.

## Decision

1. **A third source, `person`, kept by the bridge of the pane's machine.** One small file per instance,
   `pane-parents.json` in its state folder, on every multiplexer: nothing is written to a multiplexer and no
   tag is set. One entry per child pane, keyed by session and pane id: `{ parent: <pane id> }` (same machine
   and session) or `{ root: true }` (a root whatever a tag says). No entry: the claims decide. The file follows
   the order store's rules: atomic write, mode 0600, `v: 1`, bounded, a damaged file reads as none, and a
   file of a newer form reads as none and is never written over.
2. **The claim carries it.** The engine puts the entry on the pane's raw claim (`relationClaim.person`) on
   every poll, so it crosses the crew wire inside the field 0204 already sends to a lead that reads it. The
   lead reads it again by its own grammar: exactly a parent pane id or `root: true`, anything else dropped
   alone. A claim that holds only `person` is a claim. An older lead's parser drops the key and draws what it
   drew before, so no new header rule is needed.
3. **Precedence per child: `mux`, then `person`, then `tag`.** A row that claims a multiplexer parent keeps it;
   a person cannot override the multiplexer's record. Else the person's word decides alone: `root` is no edge,
   and `under P` joins the row of the same machine and session with pane id P only while both stand in the same
   space. A parent that is gone or in another space is no edge, and the tag is not a fallback: the row is a root
   until the parent is back. Else the tag. `relation.source` gains `person`; only a `mux` child is quiet when
   done, so a child a person placed always alerts on its own.
4. **A cycle that holds a `mux` edge is cut at a `person` or `tag` edge**, among those by 0204's youngest rule.
   A weaker source is never the reason the multiplexer's record is cut.
5. **The write is a route of its own, `POST /api/pane/<id>/parent`**, `{ requestId, parent: <pane id> | null }`,
   beside the seen route and not a field of `POST /api/order`. `null` stores `root` when the pane claims a tag
   parent (a lead may find that parent on another machine, which the pane's bridge cannot see), and else drops
   the entry. The receipt is `{ requestId, outcome: set | cleared | unchanged, stored: under | root | none,
   relation? }`, and the engine judges the relations again before it goes out. Once per request id for ten
   minutes, as a move. The gate is a move's, deny by default: a paired device that may write and the owner's
   client; no `see`, `read`, `send` or `control` token. Refusals are one family, `relation.*`, with real
   statuses: `bad_body`, `unknown_row`, `unknown_parent`, `self`, `cycle`, `recorded` (a `mux` child or an
   `unpaned` one), `other_space`, `id_reused`, `unavailable`, `member_too_old`. The rows a move may name may be
   placed, shells and a trick's page included. The audit line holds ids only.
6. **Capability and crew.** `paneRelation` becomes `2` in `/api/config` and the crew hello on a bridge that
   has the route (`1` keeps its meaning). A lead forwards the route with `?host=` as it forwards a move,
   refuses a member below `2` before any dial with `409 relation.member_too_old`, and passes the member's
   status and `code` back unchanged.
7. **Pruning.** An entry whose child is gone is dropped after a poll the multiplexer answered, never at a start
   before it answered once. An entry whose parent is gone stays and joins nothing.

## Consequences

- 0204's item 8 (a nested child has no Move entry, a root moves with its subtree) stays the rule for the order.
  The app's drag into and out of a subtree uses this route; how the two gestures share a row is the app's
  decision, recorded with it.
- The `relation.*` codes are not in the error catalogue the web app translates yet: a code there needs words in
  every app catalog. The app shows the bridge's English sentence until its side adds them.
- A pane id that a multiplexer reuses after a close finds no stale entry: the entry went with the old pane.
- A member on an older Collie keeps its rows as 0204 draws them, and the app offers no hand placing there.

## The app

The app side decides how the two gestures share a row. It shows nothing of this on a machine whose
`paneRelation` is below 2.

1. **Who may be dragged.** A root as before. A row drawn under its parent whose `relation.source` is `person` or
   `tag` also gets an order key and moves as a block of its own, with everything drawn under it. A `mux` child and
   an `unpaned` row never get a key.
2. **One pure rule, `dropIntent` in `lib/order-move.ts`.** It reads the rows as drawn and the centre of the dragged
   block and returns one intent. The middle half of a row's own box is `under` that row. The top quarter of a row
   under Q is `under Q`, and of a root the root gap before its block. The bottom quarter of a row that shows children
   is `under` it; of a child whose next row stays in the parent's block, `under` the parent; else the root gap after
   its block. A root gap is today's `moveForDrop` for a dragged root and "make root" (`parent: null`) for a dragged
   child. A drop that changes nothing writes nothing. The rows of the dragged block are never a target. A drop sends
   at most one write.
3. **What shows.** For `under`, no gap opens and the target row carries `data-order-drop`, a 2 px inset ring in
   `--color-ring`. For a root gap the gap opens as it did. The mark and the gap never show together. After a drop
   for `under` or make root, the block stays where it was released until the next snapshot, which ends the hold
   also when only the indent changed. A refused write slides back and shows the bridge's own sentence.
4. **The row menu**, two entries of the table after the four Move rows: `move_under` (a second view in the sheet,
   "Move under", the rows of the space as the tree draws them, the current parent marked and not tappable) and
   `move_out` (only for a row under a `person` or `tag` parent, sends `parent: null`).
5. **Words.** The app shows the `relation.*` sentence of the bridge; one fallback string covers an answer with
   none. The codes are not added to the catalogues in this change, as the Consequences say.
6. **Not decided here.** A child's place among its siblings is the place order's, not chosen by hand.

## Addendum (2026-12-04): a reused pane id, and a store failure

A review (counsel, 2026-12-04) named two gaps.

1. **A kept entry may land on a reused pane id. Not built yet.** The key is the session and the pane id. A
   multiplexer server that restarts while the bridge is down (a reboot) can give the same small ids to new,
   unrelated panes, and the entry then nests a pane the person never moved. Identity rule 4 (`bridge/mux/identity.ts`)
   holds only for the life of the bridge process. What each adapter reads today that names one life of a pane or of
   its server:
   - **tmux** (`%7`, restarts at `%0` on a new server): nothing. One cheap field on the listing it already makes
     would do: `#{pane_pid}` (the pane's own process) on `list-panes`, or `#{pid}` (the server's) on `list-sessions`.
   - **zellij** (`terminal_7`, per session): nothing. Its session list says only `Created … ago`, too coarse.
   - **Herdr** (`w6:p3`): `pane.list` carries `terminal_id` (`term_…`), which no adapter reads. Whether it changes
     with every new terminal and across a Herdr restart is not probed.
   - **herdr-core** (`t7`, restarts at `t1` with each core, HC_API.md): `terminal.list` carries the terminal's own
     `pid`, which the client does not parse. The core's `HC_SCOPE` changes with each core, but only a process in a
     terminal sees it.
   - **tern** (a numeric block id): nothing.
   - **tuios** (a window UUID, kept across a daemon restart) and **rex** (`block:<uuid>`): the id is already one
     life; no gap.
   - **durable**: the program's own ids; `hello.epoch` names one start of the program, not of a pane.

   No adapter puts any of these on `MuxPane`, so the store has nothing to compare. The design, for a later change:
   an optional `MuxPane.life` (an opaque string an adapter MAY fill: tmux `#{pane_pid}`, herdr-core the terminal
   `pid`, Herdr `terminal_id` once probed); the engine passes `paneId → life` to `sweep`; an entry gains an optional
   `life`. At the sweep, an entry whose life differs from the live one is dropped and never drawn; an entry with
   none, on a pane that has one, is stamped (an update never drops a person's choice); a pane with none keeps
   today's rule. The file stays `v: 1`: the parser of this build ignores an unknown key in an entry (`entryOf` reads
   only `parent` and `root`), so a roll back still reads it. A pid alone can repeat after a reboot; a pane id and a
   pid that both repeat is rare, not impossible. It was not built here because it needs three adapters, their
   fakes and the contract table, well past the size this fix was given, and Herdr's field is not probed.
2. **A store failure is not a bad request. Built.** `setParent` answered `relation.bad_body` (400) when the store
   kept no such key, and a throw in the write (the rows read, the store, the engine's apply) rejected the route's
   promise. Both now answer `404 relation.unavailable`, the machine's own failure, and the lane takes the next
   write. A write whose apply threw is kept in the store, so the same request again answers `unchanged`.
