# 0202: One order of the rows, kept in the bridge, moved in the multiplexer where it can

- **Status:** Accepted
- **Date:** 2026-12-02
- **Trail:** pull request 708 by @eseninik (sessions in your own order, kept on the device), and the release
  plan's road (c): a real move in the multiplexer where it can, the bridge's own list elsewhere. Files:
  `bridge/order-store.ts`, `bridge/order-route.ts`, `bridge/state-engine.ts` (`applyOrder` after the snapshot),
  `bridge/server.ts` (`/api/order`, `order` in `/api/config`), `bridge/mux/types.ts` (`moveSpace?`, `moveTab?`),
  `bridge/mux/herdr/adapter.ts`, `bridge/mux/tmux/adapter.ts`, `bridge/crew/forward.ts`, `bridge/error-codes.ts`
  (`ORDER_STATUS`), `web/src/lib/row-menu.ts` (the Move entries), `web/src/lib/order-move.ts`,
  `web/src/components/move-rows.tsx`, `web/src/hooks/use-reorder-drag.ts`, and the tests
  `bridge/order-store.test.ts`, `bridge/order-route.test.ts`, `bridge/crew/order-forward.test.ts`,
  `web/src/lib/order-move.test.ts`, `web/src/hooks/use-reorder-drag.test.tsx`, `web/src/components/move-rows.test.tsx`.

## Context

Pull request 708 let a person put the groups of the Groups sheet in their own order, kept in the browser's
storage. That order lived on one device: the desk, a second phone and a terminal client drew another one, and
nothing below the group could move. Herdr and tmux keep an order of their own that their own screens show, so
an order Collie kept beside it would disagree with the desk.

## Decision

1. **One order, in the bridge.** The bridge answers its groups, spaces, tabs and panes in one order that every
   client draws. A move changes it for every device at once. A machine of a crew is not a level: the lead
   stays first, then its members.
2. **A real move where the multiplexer can make one.** Herdr moves a space (`workspace.move`) and a tab
   (`tab.move`), tmux moves a tab (`move-window -d`, which keeps the focus). The adapter's optional
   `moveSpace` and `moveTab` make the move there, and Collie drops its own list for that parent, so the
   multiplexer's own screen agrees. A multiplexer that predates the verb answers `keep`, and the bridge keeps
   the order itself. Everywhere else (groups, tmux sessions, Herdr core, zellij, Rex, Tern, tuios, durable
   agents, and every pane) the bridge keeps the order in `order.json` in its state folder and applies it once
   after each snapshot (`applyOrder`). Such a move is also applied to the rows of the last poll before its
   receipt goes out (`StateEngine.applyOrderNow`), so the next answer of that machine shows it (2026-12-02,
   found by the terminal client: the answer held the old place for the length of one poll). A tab keeps the
   multiplexer's own `number` after a move (Herdr keeps it); only a space is renumbered by its place. A pane moves among the panes of its tab in Collie's order only; a
   multiplexer's pane swap changes the split layout on the desk, which is a different act.
3. **One route, `POST /api/order`.** The body names the level, the row and the row it goes in front of
   (`before`, `null` for the end), never an index, so a filtered client and a poll between read and tap move
   the right row. A bridge runs its moves one at a time, each over the order the moves before it left, so a
   second move before the next poll does not undo the first. It answers a receipt `{requestId, outcome, via, order}` once per request id, and refuses
   with a real status and a code: `order.bad_body` 400, `order.unknown_row` 404, `order.id_reused` 409,
   `order.member_too_old` 409, `order.unavailable` 404 (a machine with no order store; it announces no `order`
   in `/api/config` or its crew hello either, one predicate decides both), `order.mux_failed` 502. The receipts
   of the route live in one list per caller (the token's id, the paired device's id, else the device name), so
   two clients that count their request ids from 1 never meet `order.id_reused` for each other. It is an owner row (op `control`). A crew forwards a
   move to the member that owns the row; a member that has not announced `order` in its hello is refused
   before any dial.
4. **`order: 1` in `/api/config`, per host.** A client shows no Move and no drag until a machine says it has
   the route, so a new client on a 1.31 bridge or member shows none, and a 1.31 client ignores the field.
5. **Every row's menu moves its row, and every list takes a hold then a drag.** The row menu table
   (ADR 0201) gains Move back, forward, to the start and to the end ("up" and "down" in a list, "left" and
   "right" in a strip). A door passes where the row stands; with no place there is no Move (an older bridge,
   the activity and cache views of the list, the open pane's header menu). One hook, `useReorderDrag`, grown
   from the sidebar's drag, serves the space, tab and pane strips, the phone's list, a space's list and the
   Groups sheet: a touch holds 220 ms then drags, a finger that moves earlier scrolls, a mouse drags after
   6 px. The sidebar's own drag keeps carrying a row into the columns, and a release in its list moves it.
6. **708's rules and cases are kept.** New names come last, an absent name keeps its place, a broken stored
   value reads as no order (bridge tests of `applyOrder`); a press that does not move moves nothing, Escape
   and a poll that removes the row end a drag (tests of the hook). The device-side storage of 708 is not kept.

## Consequences

- The desk's Herdr sidebar and tab bar, and tmux's status line, show a move made on the phone.
- A tmux server restart gives its sessions new ids, so the space order Collie kept for them falls back to
  name order. A Herdr pane number that the multiplexer reuses would inherit a stored place.
- A move made in Herdr's own interface reaches Collie on the next poll; Collie does not subscribe to Herdr's
  move events, because one unknown event type rejects the whole subscription on an older Herdr.
- The terminal client reads the same order with no code of its own: it ranks tabs by their place in `tabs`.

## Addendum (2026-12-02): a still hold arms the row; the menu waits for the lift

On a phone the hold-then-drag of point 5 never started. The row's menu opened at the end of the same
hold (the long press's timer at 500 ms, or Android's `contextmenu`), with the finger still down; a finger
waits for the hold to show before it moves, so by then the sheet stood over the list. The Chromium tier
missed it because its drag cases used a mouse. Now one module, `web/src/hooks/use-row-hold.ts`, decides
every press on a row that can move, in every list: on touch a press held still to the shared hold mark
(`LONG_PRESS_MS`) arms the row (one haptic tick, the hold's look stays pressed) and opens nothing; a move
past `MOVE_CANCEL_PX` after that is a drag and never a menu; a lift without that move opens the row's menu
at the lift; a move before the mark is a scroll; Android's `contextmenu` is the arm; a second finger
cancels. An armed move does not scroll, because a non-passive `touchmove` listener on the document
prevents it while a touch row is armed (a `touch-action` set after the press would come too late). A mouse
keeps its old gesture: a right click and the Menu key open the menu at once, a left press drags after 6 px
with no hold. The touch arm moves from 220 ms to the shared 500 ms mark, so a slow tap stays a tap. While a
host's drag is on it carries `data-row-hold`, and a row's own long press stands down for its rows
(`web/src/lib/row-hold-dom.ts`); a row that cannot move (`canReorder` in `web/src/lib/order-move.ts`: no
route, no right to write, not place order, under a search, a child drawn under its parent) keeps its own
long press and opens its menu at the mark, as before. `useReorderDrag` and the sidebar's `useRowDrag` keep
only the drop. Proof: `web/e2e/row-touch.spec.ts`, through Chromium's own touch pipeline; a real Android
finger and iOS are not proven.
