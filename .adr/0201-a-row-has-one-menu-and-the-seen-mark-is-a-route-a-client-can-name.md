# 0201: A row has one menu, read from one table, and the seen mark is a route a client can name

- **Status:** Accepted
- **Date:** 2026-12-02
- **Trail:** pull requests 788 (mark a pane seen or unseen from list action sheets) and 707 (close a pane
  from its large-screen sidebar row), and the owner's words of 2026-12-02 on 707 ("a right click on desktop
  and long press on mobile"). Files: `web/src/lib/row-menu.ts` (the table), `web/src/components/pane-actions-sheet.tsx`,
  `tab-actions-sheet.tsx`, `wide-layout.tsx`, `web/src/hooks/use-long-press.ts`, `bridge/pane-seen.ts`,
  `bridge/server.ts` (`seenPane`), `bridge/error-codes.ts` (`SEEN_STATUS`), `bridge/api/http-routes.ts`,
  and the tests `web/src/lib/row-menu.test.ts`, `bridge/server-seen-pane.test.ts`,
  `bridge/owner-client.test.ts`, `bridge/crew/lead-pane-seen.test.ts`.

## Context

A pane had a menu on the phone's list, in the pane row and in the pane header, and each door decided its
own rows. The large-screen sidebar row had a short menu of its own (Open here, Open beside) with no Close,
so closing a pane there meant opening it first. Pull request 788 added Mark as seen and Mark as unseen,
but its route answered a bare `ok`, refused in plain text, was reachable by a paired device only, and gave
a client no way to learn that a machine has it. A terminal client and a program with a token read the same
bridge, so a rule that only the web app computes is a gap for them.

## Decision

1. **One table says which entries a row has.** `web/src/lib/row-menu.ts` lists the entries of each row kind
   (the phone's list, the sidebar, a pane's pill, the pane you have open, a tab's chip), in drawing order,
   with Close last. A door holds only the gesture that opens the menu and the acts its entries run. The
   table is pure and takes plain facts (the machine's capabilities, `paneSeen`, the pane's status and
   `lastActiveAt`), so a second client can hold the same table written out in its own contract.
2. **The sidebar row's menu is the whole pane sheet, in the sheet's own order.** Open here, Open beside,
   Pin to top, Rename, the multiplexer's own Focus, Branch off, the Move rows of ADR 0202, Mark seen or
   unseen right above Close, then Close last, with Close's two taps and its write gates unchanged. Pin
   stands before Rename because the pane sheet always drew it there; every pane row kind keeps that order. It opens by a long press, a right click and the Menu key (all the browser's `contextmenu`),
   through the host that already carried Open here and Open beside. There is no new button on the row.
   Closing the pane that is open lands where the pane view's own close lands (`landingAfterPaneClose`), so
   one close has one landing wherever it is tapped.
3. **A second finger is no hold.** `useLongPress` keeps the set of pointers that are down. A second one
   cancels the hold in the making, and the press cannot become a hold or a tap until every finger is up.
   `use-long-press.ts` exports the hold mark (`LONG_PRESS_MS`) and the move bound, so the drag that reorders
   rows reads the same press instead of keeping a copy.
4. **The seen mark is a route a client can name.** `POST /api/pane/:id/seen` takes `{seen}` and an optional
   `requestId`, and answers `{ok, seen, changed, requestId?}`. It SETS A VALUE, so a repeat is harmless and
   needs no once-per-id store (the owner client leaves it out of its once-paths on purpose). It is an owner
   row (op `control`): the owner's client and a paired device reach it, a `read`, `send` or `control` token
   does not. A refusal has a real status and `{ok:false, code, error}`: `seen.bad_body` 400,
   `seen.not_found` 404, `seen.not_agent` 409 (a shell or a trick's page, which never has a seen mark,
   2026-12-02; it answered `seen.not_found` before), `seen.not_settled` 409. `/api/config` carries `paneSeen: 1`, per host on a crew:
   a member announces its own in `hello` and the lead publishes the lower of the two. A client hides the row
   from that number, never from a failed tap, so a 1.31 bridge or member (no number, answers 404) shows no
   row, and a 1.31 client on a newer bridge ignores the new fields. A mark set by hand (`manualUnseen`) stays
   until a write to the pane: the seen route, or any write of the pane route (a send, keys, an answer, a
   rename). A read with the `x-collie-seen` header never clears it (`ActivityLedger.noteLooked`), so a
   client that reads its focused pane with the header on every poll keeps the mark; a pane unseen by itself
   (a finished turn) is still cleared by such a read. The web app's open of a hand-marked pane sends the
   seen route once (2026-12-02, found by the terminal client).
5. **The unseen square on the pane pill is not built.** Pull request 788 drew it in place of the status
   dot. It was not asked for, so it stays out until the owner looks.

## Consequences

- A new row kind or entry is one edit of the table and one test, not a hunt through four sheets.
- The terminal client can offer Mark seen with no web code once it reads `paneSeen` and `manualUnseen`.
- ADR 0003 holds the seen mark itself; this record holds how a person and a client reach it.

## Addendum (2026-12-02): the unseen mark is a control

The frequent act on a finished session nobody looked at is to clear its mark without opening it; the rare
act is to set one. So on a row that shows the unseen mark (the phone's list, a space's list, the
large-screen sidebar), a tap on the mark marks the session seen through the route of point 4, with a fresh
`requestId`, and the row does not open; a refusal shows its text in the status line. The mark keeps its
place and its look. A row is a `<button>`, which cannot hold another, so the mark's reach is a transparent
44 by 44 px button over the row, in a wrapper marked `data-row-box`, centred on the mark by measurement;
no text moves (`web/src/components/seen-mark-target.tsx`). It is drawn only where the machine says
`paneSeen` and `canMarkSeen` holds, on a device that may write; elsewhere the mark is the picture it was.
It is named "Mark as seen" and takes Enter and Space. A press on it belongs to the row in the same box, so
a hold that starts on the mark arms the row (ADR 0202's addendum) or, where the row cannot move, opens its
menu at the mark. Mark as seen and Mark as unseen stay in the row's menu.
