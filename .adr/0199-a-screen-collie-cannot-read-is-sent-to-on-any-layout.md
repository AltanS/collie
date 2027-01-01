# 0199: A screen Collie cannot read is sent to on any layout, and no layout is needed to send

- **Status:** Accepted for points 1 to 4; point 5 is not built (see "Not built in this release")
- **Date:** 2026-12-02
- **Trail:** pull request #760 (@noomz, 2026-11-10), which proposed this record as ADR 0140 with a
  throwaway lab of both panes (pi 1.4.0 with `pi-sidebar-tui` 1.7.8, Hermes v0.23.0 Ink, Herdr 0.9.5,
  tmux 3.8), and its commits. The owner split the work into parts on 2026-12-02 and took points 1 to 4
  for this release. Files: `bridge/surface/protocol.ts` (`clockMarked`, `clockRows`, `Snap.clockHash`,
  `clockSeen`, `gateManual`, `typedBox`, `stableRead`, `gateBlocked`), `bridge/launch-window.ts`
  (`LaunchWindow.observe`, `ObservedPane.status`), `bridge/index.ts`, `web/src/lib/surface/split.ts`,
  `web/src/lib/surface/send.ts` (`agent_blocked`), `web/src/lib/send-protocol.ts`,
  `web/src/lib/column-range.ts` (`cropLine`, `cropText`), and the tests
  `bridge/surface/protocol.clock-taps.test.ts`, `protocol.agent-blocked.test.ts`,
  `protocol.split-screen.test.ts`, `bridge/launch-window.test.ts`, `web/src/lib/surface/split.test.ts`.

## Context

Two panes refused every send from the phone on the same day (the PR's measurements):

- **Hermes's Ink front end** (`display.interface: tui`) draws no rules round its input: a status row
  `─ ready │ … │ 20m 42s │ ✓ 21m 51s │ …`, then ` ❯`. The profile finds no box, so a send takes the
  manual Send: the first tap is refused `unconfirmed` with the hash of the rows the person saw, and the
  second tap goes ahead only on the same hash. The clock on the status row ticked between the two taps,
  so the second tap was refused `stale_surface` (20 times in 20 in the PR's lab). It also ticked
  between S0's two reads, which refused the send `not_free`, "The input box moved between two reads".
- **pi with `pi-sidebar-tui`** paints a dim `│` at one column on every row and a panel to its right.
  The profile's rules end at the row's end, so no reader found the box.
- **The launch window** ends when a read finds the box or a probe shows in one. On such a screen it ran
  its whole 120 s and refused before any key.
- **Herdr's own `agent prompt`** refuses a send while its detector says the agent is `blocked`. Collie's
  manual Send pressed Enter on a screen it could not read, also while the agent waited on the person.

Staging already kept, for each rows hash it handed out, a loose form for the person's override
(2026-11-17), and said that a road that presses a key needs the exact hash: a dialog that changed only
in its digits ("Delete 3 files?" to "Delete 312 files?") is a moved screen.

## Decision

**Keep proving the box. Stop needing its layout to send.**

1. **A clock that ticked between the two taps is no move.** The bridge keeps, beside each rows hash it
   handed out, the same rows with each clock run outside the found box read as one fixed mark
   (`clockMarked`): a time with its unit (`42s`, `21m`, `1.5h`, `250ms`) or a time of day (`12:03`,
   `12:03:04`), with the blanks around it. The manual Send's commit, and a Submit or Discard over a
   framed box, go ahead when the rows differ from the ones the person saw only there (`clockSeen`). A
   bare number, a word, or a draft that changed still moves the screen: "Delete 312 files?" is still a
   move. S0's two reads compare the frameless bottom window the same way. Not changed: a Submit or
   Discard with no frame keeps the exact hash, because the draft stands in rows a mark could hide; a
   hash the bridge did not hand out (after a restart) is checked exactly; the rows hash on the wire
   stays one opaque 14-hex token.
2. **The launch window also ends on the multiplexer's word.** A harness the multiplexer reports `idle`
   or `working` on the pane of its open window has started: the poll ends the window as a drawn box
   does (`drawn`), so a probe that went unseen still keeps it open. `blocked`, `done` and `unknown` say
   nothing of a start. No report ends the window as before.
3. **The multiplexer's `blocked` refuses a send Collie cannot prove on the screen, before any key.**
   The manual Send (either tap) and a Submit or Discard confirmed on the rows hash end
   `refused(agent_blocked)`, a reason of its own, with the key pad as the one offer and a detail the
   phone shows. Such a refusal is never held. A screen Collie reads decides by its own reading,
   whatever the multiplexer says; a notice's key over a box Collie reads keeps its confirm. No report,
   or a throw, changes nothing. An agent that stopped on an error (`blocked` with `blockedBy: "error"`,
   as herdr-core reports it) waits on nothing and is no report (`muxSendStatus`): the manual Send keeps
   its two taps there, because only a new send ends that status.
4. **One split-screen cut, for every harness, for the readers.** A separator glyph (`│`, `┃`) in the
   same display column on every row of a read is a split, unless every row starts with a box glyph or
   every row is blank left of it. Every row is cut at the leftmost such column before a reader sees it
   (`readRows`): the Send Protocol, the Surface, the clear, the stop, the asks, a held send's look, a
   report's shape, the trace, and the phone's probes of a pane. **The mirror a person sees stays
   whole**: the phone's blocks (`buildBlocks`, its dialog cards and the dialog guard) are not cut, and
   every client draws `GET /api/pane` as it comes, so the phone and a terminal client show the same
   screen. The cut is never on the wire. `SURFACE_VERSION` moves from 2 to 3.

   > **Amended (2026-12-29).** A side panel a plugin paints beside the conversation (`web/src/lib/side-panel.ts`) is not a split: it
   > can end above the input box, and every cell of it carries a background. It is cut for the readers, for
   > the phone's blocks and for its wrapped mirror. The mirror with Wrap off still shows it, and this cut
   > is not on the wire either.

## Not built in this release

5. **No agent pane is typed into blind.** The PR also gives the manual Send to a pane the multiplexer
   names as an agent Collie has no profile for, and to a pane whose foreground read failed or timed
   out. That adds a tap on the phone, and it refuses a program's message there (a `send` token cannot
   confirm a screen). A terminal client cannot pass the second tap yet. It waits until the send
   section of the bridge contract (the offers, the rows hash, the confirm rule, the reasons) is written
   for a second client and that client can confirm, and until the owner has looked at the extra tap.
   The PR's cursor point (the cursor may locate the probe, never decide a send) is not built either.

## Consequences

- **Hermes's Ink layout sends after one confirm tap**, probed, with the text read back before Enter,
  and pi with a sidebar reads its box.
- **A time that changed beside a dialog reads as the same screen** on the manual Send's commit. A
  countdown such as "deny in 1:20" is such a time. Only time-shaped runs are masked, outside the box.
- **The cut can claim a real two-column program** whose divider spans every row. Its right column is
  dropped from what the readers see. If the input box sits there, the pane reads unknown, as before.
- **A dialog beside a sidebar** is lifted by the bridge from cut rows and by the phone from whole rows.
  On staging such a dialog was lifted by neither.
- **A program sees one new reason**, `agent_blocked`, on the send routes and in the receipts. A 1.31
  phone shows it as a plain refusal. The trouble report does not count it.
- **The Send Protocol and the Surface change**, so the browser leg runs on Herdr and on herdr-core
  before a release.
- **Open:** whether Herdr reports `idle` for a fresh agent before its box takes keys. The window then
  ends as on a drawn box, and the deaf-probe rule still opens it again.
