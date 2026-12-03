# 0204: The bridge resolves who started whom, and clients draw it

- **Status:** Accepted
- **Date:** 2026-12-02
- **Amended in scope by:** [ADR 0205](./0205-a-person-puts-a-session-under-another-and-the-bridge-keeps-it.md) — a
  person may put a session under another one by hand (`source: person`, between `mux` and `tag`); item 8 does not
  cover such a row.
- **Trail:** pull request 860 by @iwilltry42 (Collie's pane tags on Herdr, a tree of agents that start agents,
  its tree row, indent, guides and fold), and pull request 781 by @GGGODLIN (the Herdr core's `parent` record,
  a child in its parent's tab, quiet when done; its ADR text moves into this record). Files:
  `bridge/mux/pane-tree.ts`, `bridge/pane-relation.ts`, `bridge/state-engine.ts`, `bridge/notifications.ts`,
  `bridge/mux/herdr-core/layout.ts`, `bridge/mux/herdr-core/client.ts`, `bridge/mux/herdr/adapter.ts`,
  `bridge/crew/merge.ts`, `bridge/crew/lead.ts`, `bridge/crew/peer-client.ts`, `bridge/crew/router.ts`,
  `bridge/server.ts` (`paneRelation` in `/api/config`), `bridge/answer-mask.ts`, `bridge/local-key.ts`,
  `web/src/lib/pane-tree.ts`, `web/src/lib/tree-fold.ts`, `web/src/components/place-tree.tsx`,
  `web/src/components/ui/tree-row.tsx`, `web/src/lib/triage.ts`, `web/src/lib/pane-ordinal.ts`, and the tests
  `bridge/pane-relation.test.ts`, `bridge/crew/merge-relation.test.ts`, `bridge/crew/lead-pane-relation.test.ts`,
  `bridge/state-engine-tree.test.ts`, `web/src/lib/pane-tree.test.ts`, `web/src/components/place-tree.test.tsx`.

## Context

An agent can start other agents. Two sources say so. The Herdr core records `parent` on a terminal started
with `hc run --bg --parent <terminal>`, and Herdr App treats such a terminal as a sub-agent in its parent's tab
with no split pane of its own. On Herdr, a program that starts agents can put Herdr pane tokens on each pane
(`collie_id`, `collie_parent`, `collie_role`). Pull request 781 drew the first, pull request 860 the second,
each with its own join in the web app. Two joins in two clients disagree, the terminal client would need a
third, and a crew needs a parent on one machine to be found from a child on another.

Without a rule for a finished child, a parent that starts three workers fires three "done" pushes and leaves
three unseen marks while each worker only waits for the parent to read its result.

## Decision

1. **The bridge resolves, clients draw.** The adapter reports raw claims: `tree` (validated tags) and
   `muxParent` (the multiplexer's record). The engine puts them on the row as `relationClaim`, with `ageMs`,
   how long the bridge has seen the pane. A lead, or a bridge alone, runs ONE resolver over every row of its
   answer (`resolveRelations`) and puts `relation: {parent, source, role?}` on each child. `parent` is a row of
   the same answer, `source` is `mux` or `tag`. The claims cross the crew wire and leave no client answer
   (`withoutRelationClaims`). A client draws `relation` and joins nothing. `parent` names the parent row's
   `host` and `session` only where they differ from the child's own, except for a parent on another machine:
   then it names both, always, in every answer (the lead's own, one scoped with `?host=`, the local door's
   view). Only the machine a request widened carries `session` on its rows, so the lead fills in the session
   each other machine's rows live in (`narrowedSessionOf`, 2026-12-02, found by the terminal client). A client
   matches such a parent to a row of that host and pane id that carries no `session` key.
2. **Two namespaces.** A `mux` parent joins only within the child's machine and session, by pane id, and wins
   over the row's tag parent. A tag parent joins by `collie_id` across the whole crew, and never matches a mux
   pane id.
3. **No order decides.** A tag id two panes claim belongs to the older pane (`ageMs`), then the smaller row id.
   A loop is cut at the edge that points to the youngest pane. A self link, or a parent not in the answer, is
   no edge.
4. **Quiet only for a recorded child.** The bridge sets `quietWhenDone: true` only on a `mux` child. Such a
   child sends no done push and draws no unseen mark; the parent's own finish carries both. A blocked child
   always alerts, and a tag never silences a row: any program can set a tag. The web triage, the push and the
   terminal client read this fact; no client computes it.
5. **A child in its parent's tab.** An unlabelled Herdr core child takes its nearest labelled live ancestor's
   space and tab and carries `unpaned: true`. It does not strip its parent's sole tab name, and a tab strip
   shows it only while it is open (then beside its live ancestors in that tab).
6. **Capability and levels.** `paneRelation: 1` in `/api/config`, per host, and in the crew hello. The role is
   program text: it takes the title's mask, and the `see` level never gets it.
7. **Drawing.** In the place order inside a space, each child nests under its parent, with guides, an indent
   and a fold toggle. The depth cap (4) is an app rule. A fold is kept per device and keyed on the parent's row
   id. A folded parent shows how many rows it hides and how many need the person, and that child stays in Needs
   you. A child whose parent is in another space or on another machine keeps its place and shows one "Started
   by" line that opens the parent. Under a query every row is flat. The role rides on the row; the app draws no
   mark for it in this build.
8. **A move takes a whole subtree (interim, until the owner decides).** The order of ADR 0202 is one flat list per
   tab, and a child draws under its parent wherever it stands in it, so a move that names a child, or counts one
   as a step, promises a change the screen never shows. In a list that nests, only the roots move: a nested child
   has no order key and no Move entry, a root moves with every child under it, the drop's gaps count roots, and
   `before` names a root (`treeMoveIds` in `web/src/lib/pane-tree.ts`).

## Consequences

- The tag contract is experimental (`docs/sessions.md`). A per-run part in `collie_id` keeps the next run's
  children from finding an old parent.
- `ageMs` starts again when a bridge restarts, so after a restart the smaller row id decides a duplicate.
- A crew member on an older Collie sends no claims, so its rows nest under nothing until it updates.
- A member sends `relationClaim`, `relation` and `quietWhenDone` only to a lead whose sweep says it reads them:
  the lead sends its own capability numbers on every `snapshot` sweep (`X-Crew-Lead-Reads: paneRelation=1`,
  `bridge/crew/lead-reads.ts`), and the member keeps the three only when that header says `paneRelation >= 1`.
  The member reads the header pair by pair: a malformed pair is skipped alone and the other pairs count, a name
  that appears twice is absent, and pairs beyond the 64th are ignored. A name not read is a feature not sent, so
  a later lead that adds a name this parser dislikes cannot turn off what the member already sends.
  An older lead sends no header and gets rows with no trace of the feature, so it cannot pass a raw claim on to
  its phone or a read token. A number, not a release: a dev build lead states it too, and nothing drifts from
  the release that carries this ADR.
- 860's Tree order (one list of trees across spaces) is not built: the place order holds the nesting.
- A child whose parent exits loses its `relation` on the next answer and alerts on its own again.
