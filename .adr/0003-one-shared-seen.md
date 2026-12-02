# 0003 — "Seen" is one shared fact, and Collie only trusts what happened in Collie

Status: **Accepted** (2026-07-28)
Date: 2026-07-28

## Context

The dashboard sorts the herd by attention and then by recency, and it surfaces a **Ready · unseen**
section: agents that finished while you weren't looking. Both need to know two things per pane —
when the agent last moved, and when *you* last looked at it.

Herdr supplies neither. Its pane, tab, and workspace records carry **no timestamps of any kind**
(see [`HERDR_API.md`](../HERDR_API.md)), so every notion of "when" in this feature is one Collie
derives and owns. That forced two questions that would otherwise never have been asked out loud.

**Where does "seen" live?** Collie is a phone UI for a herd you also drive from a desk, and the same
person uses both. The bridge already persists exactly this kind of state — `snooze.json`,
`notify-prefs.json` — bridge-wide rather than per-device, on the same reasoning: a notification
fans out to every device, so muting it on one must mute it on all.

**What counts as looking?** Herdr reports a `focused` flag per pane, so the bridge *could* see you
working in a pane at the desk and count that as having seen it. That was considered and rejected
during design.

## Decision

**One shared "seen", recorded bridge-side and persisted to the state dir.** `activity.json` holds
`{activeAt, seenAt}` per pane, keyed by session name (pane ids are session-scoped and collide across
sessions). Not per-device, not in `localStorage`.

**Only what happens in Collie counts as seeing.** `seenAt` is stamped when a request reaches
`/api/pane/:id` — opening the pane, replying, sending keys, reading its history. A Herdr focus at
the desk does not stamp it, and neither does anything else the bridge merely observes.

**"Seen" is a comparison, not a stored flag.** An agent is unread exactly when
`status === "done" && activeAt > seenAt`. There is no read-receipt table and nothing to keep in
sync: opening the pane bumps `seenAt` past `activeAt`, and the row leaves the section by itself.

**A first sighting is seeded as already-seen** (`activeAt = seenAt = now`), so only transitions
observed *after* Collie first saw a pane can mark it unread. This is the same rule the state engine
already applies to notifications — a first sighting never fires a transition, so a fresh start
doesn't notify for agents that were already blocked.

## Consequences

- **A second device agrees with the first.** An alert cleared on the phone is cleared on the laptop.
  This is the whole point, and it's why per-device storage was rejected: the failure mode there is
  an alert you already dealt with still shouting at you somewhere else.
- **Two people sharing one collie share one "seen".** Accepted. Collie's threat model is a personal
  tailnet with one operator; a collie is remote shell access, not a multi-tenant service.
- **Working in a pane at the desk does not clear its Collie alert.** This is the deliberate cost.
  Counting a Herdr focus would let a pane you merely clicked past silently clear an alert you never
  read — a false negative on the one thing the dashboard exists to surface. A false *positive* (an
  item still listed as unseen after you dealt with it at the desk) costs one tap; a false negative
  costs a missed agent.
- **The ledger writes on a debounce.** An open pane polls about once a second and each poll stamps
  `seenAt`; in memory that's free, on disk it would be a write per second forever. Flushes are
  capped at one per 10s plus one on shutdown, so an unclean kill can lose up to ten seconds of
  precision — imperceptible in a feature whose finest unit is "just now".
- **The state can be thrown away.** Delete `activity.json` and the next poll re-seeds every pane as
  seen. Nothing else depends on it.

### Herdr 0.9 compatibility

Herdr 0.9's API reports settled agents as `idle`; its terminal client projects `done` using
client-local acknowledgements (`EndpointAgentPresentation::projected_status`). Collie's classifier
therefore accepts **`idle` or `done`**, still gated by `activeAt > seenAt` and excluding bare shells.
The ownership decision is unchanged: Collie's ledger supplies the read receipt, first sightings
remain seen, and opening the pane in Herdr does not clear its Collie alert. When an observed agent
exits to a shell, `bridge/activity-tracking.ts` forgets its activity before reseeding that shell;
a new idle agent in the same terminal must not inherit unread work from the previous one. For a
settled pane only a turn that ends counts as new activity (`working` or `blocked` → `idle` or
`done`), so Herdr's own acknowledgement (`done` → `idle`) and detection flicker (`unknown` → `idle`)
leave `activeAt` where it was.

### What would justify revisiting

- Herdr starts reporting real per-pane activity timestamps — then `activeAt` should come from the
  source rather than from Collie's own observation, and a bridge restart would stop being a
  re-seed.
- Collie grows genuine multi-user support (distinct identities, not just distinct devices). Then
  "seen" becomes per-identity, and this ADR is superseded rather than amended.
- Evidence that clearing-at-the-desk actually matters in practice — i.e. the false positives are
  frequent and annoying enough to outweigh the missed-agent risk. That's a usage question, not a
  design one, and it should be answered with usage.

## Amendment 2026-11-03

The status dot follows the same shared seen mark. A pane that finished its turn draws the filled `done` disc only while it is unseen; once it is opened or driven in Collie, every screen draws it as the resting `idle` ring and counts it as idle (issue 665). The mark is still the bridge's one shared fact and is still not per device, and nothing changes on the bridge.

## Amendment 2026-11-15

Manual **Mark as unseen** and **Mark as seen** (`POST /api/pane/:id/seen`, `{ seen: boolean }`) from list action sheets adjust `seenAt` in the same shared `activity.json` ledger on settled (`done` or `idle`) agent panes without moving `activeAt` or firing a push alert. `noteUnread` winds `seenAt` to `activeAt - 1` (ignoring already-unseen panes so a genuine alert is never downgraded to manual) and keeps optional `unreadAt` across restarts; the bridge surfaces `manualUnseen?: true` so list surfaces show it as unseen while the app icon badge and notification sweep count alerts only.

## Amendment 2026-11-19

A pane that stopped on an error rests the same way (PR 787). On herdr-core a program reports `state=error` when its turn halted on a failure; the pane reads `blocked` with `blockedBy: "error"`. It counts as needing you while `activeAt > seenAt`, and once it is opened or driven in Collie every screen draws it as the resting `idle` ring, the session counts drop it, and the bridge retracts its push as it does a finished pane's. A `blocked` pane without that field is a question and stays until it is answered, as before.

## Amendment 2026-12-02

The route that sets the mark by hand now answers what it set and whether that changed anything, refuses with a status and a code (`seen.bad_body`, `seen.not_found`, `seen.not_settled`), takes the owner's client as well as a paired device, and is announced by `paneSeen` in `/api/config`, per machine on a crew. The mark is unchanged: still one shared fact, still not per device. How a person and a client reach it is [0201](./0201-a-row-has-one-menu-and-the-seen-mark-is-a-route-a-client-can-name.md).
