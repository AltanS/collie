# 0206: Pane signals: what a program tells its terminal reaches the phone, under the bridge's rules

- **Status:** Accepted; Superseded in part by [ADR 0209](./0209-loopback-only-ports-are-not-listed.md) (first sentence of the second "Left out" bullet: loopback-only ports are not listed)
- **Date:** 2026-12-04
- **Trail:** issues 897, 898 and 899 (a bell, a notification, progress, ports and copies of a program in a Rex
  block), the probe of rex 0.0.1795116584 at API revision 19 (MUX_CONTRACT.md source **RX2**, the scrubbed
  stream `bridge/mux/rex/captures/pane-signals.jsonl`), and the lead's decisions of 2026-12-04. Files:
  `bridge/mux/pane-signals.ts`, `bridge/mux/capabilities.ts`, `bridge/mux/rex/protocol.ts`, `bridge/mux/rex/watch.ts`,
  `bridge/mux/rex/adapter.ts`, `bridge/pane-signals-store.ts`, `bridge/pane-signals-mux.ts`, `bridge/pane-notify.ts`,
  `bridge/pane-clipboard.ts`, `bridge/pane-signals-wire.ts`, `bridge/api/pane-reach.ts`, `bridge/activity.ts`,
  `bridge/notify-prefs.ts`, `bridge/local-key.ts`, `bridge/state-engine.ts`, `bridge/server.ts`, `bridge/index.ts`,
  `bridge/crew/merge.ts`, `bridge/crew/forward.ts`, `bridge/crew/mask.ts`, `web/src/lib/types.ts`, `web/src/lib/api.ts`,
  `web/src/lib/triage.ts`, and the tests `bridge/mux/rex/signals.test.ts`, `bridge/pane-signals.test.ts`,
  `bridge/pane-notify.test.ts`, `bridge/pane-clipboard.test.ts`, `bridge/api/pane-reach.test.ts`,
  `bridge/pane-signals-canary.test.ts`.

## Context

A program in a terminal can ring the bell (BEL), ask for a desktop notification (OSC 9, OSC 777), report its
progress (OSC 9;4) and copy text (OSC 52), and the ports it listens on are a fact of its process. A terminal
shows each. Collie mirrors a screen and never saw any of them. Rex reports all five as events of a block and has
methods for the ports and for a copy too large for its event. Every one of them is written by whatever program
runs in the pane, so its text is program text: it can hold a path, a command line or a secret, and a program
chooses it on purpose.

## Decision

1. **Signals are a capability the multiplexer declares.** `MuxCapabilityDeclaration.paneSignals` lists the kinds
   the watch reports (`bell`, `notification`, `progress`, `ports`, `clipboard`), and `/api/config` publishes it
   per session as `MuxConfig.paneSignals`. A watch hands each signal on through `onPaneSignal`; two optional
   methods, `readPorts` and `readClipboard`, read what an event leaves out. Rex declares all five; every other
   adapter declares none and is not wrapped. A client offers a signal's switch only where the session declares it.
2. **One store per session, in memory, outside every other wrapper.** `withPaneSignals` feeds a
   `PaneSignalStore` from the watch, pokes a pane whose facts changed, and puts the facts on the snapshot's panes.
   A pane that goes takes all it had with it.
3. **The fields and who reads them.** `paneProgress` (`{ state, value? }`) and `lastBellAt` (epoch ms) at `see`;
   `ports` (`[{ port, url? }]`) at `read`; `clipboard` (`{ id, bytes, at, tooLarge? }`) at no client token level,
   the owner's included, so a client cannot learn when a person copies something. A request through the local
   door (ADR 0181) carries no client token, but the door serves programs, so `/api/snapshot` strips the same
   device-only fields for it. `bridge/api/pane-reach.ts` is
   the reach of every pane field, total over `PaneWire` by its type and held to the local view by a test.
4. **Progress goes stale.** Cleared on `remove`, when the pane goes, when the watch goes down, and 15 minutes
   after the newest report, on a clock passed in, because Rex sends no `remove` when the program exits.
5. **The bell takes a terminal's rule.** A bell from the pane an attached terminal shows (the newest snapshot's
   `focused`) marks nothing; every other bell stamps `bellAt` in the activity ledger, and the pane reads unseen,
   a shell too, until it is opened. It never moves `activeAt`, so a bell sends no push. A quiet pane
   (`quietWhenDone`, ADR 0204) gets no mark either; the store's stamp is the one place this is decided.
6. **A notification is a push only on the person's word.** `NotifyPrefs.program`, default off, and a stored file
   without the key reads as off. Title: the pane's given name (`pushName`, never the terminal title), cut so that
   the fixed mark ` · program` always follows it; the program cannot remove the mark or write the title, so its
   push never reads as Collie's own (a permission request, a status alert). The title carries no catalogue code,
   because a code needs its key in the app's message catalogue, so every device shows the English. Body: the
   program's title and body through `wordsPart()`. Its own slot per pane, a bucket of 3 refilled one a minute per
   pane, a second bucket for the whole bridge (5 at once, then one a minute) that new panes cannot widen, and
   the session's mute gate. A pane that goes keeps its bucket until it is full again, so a pane that comes back
   under the same id gets no fresh burst. An empty title with a body `4;…` (an unknown progress state) and an empty
   notification are dropped at the parser.
7. **Ports are numbers and a link the bridge builds.** Read at the event (and once for a pane first seen, and
   after the watch went down). A row gets `url` only when the bind is reachable on the tailnet (every interface, or
   one of this machine's tailnet addresses), built as `http://<tailnet name>:<port>` from `cfg.tailscaleHosts` and
   the integer. No address, pid, process name, path or user name reaches a client or a log; a socket of the bridge's
   own process is never listed.
8. **A copy is taken at the event and handed out by id.** At most 256 KiB (else `tooLarge`, no text), ten minutes,
   memory only, under a 96-bit CSPRNG id; a second copy replaces the first. A copy too large for the event is
   read from the multiplexer, one read per pane at a time: a ref that arrives during a read waits (only the
   newest), and a whole copy cancels a waiting one. One Rex server is one runtime with one `events --all`
   stream, because the Rex adapter answers `listSessions` as unsupported, so an event gives one signal; and an old id answers `404
   clipboard.gone`. `POST /api/pane/:id/clipboard` with `{ id }` answers `{ text }` to a paired device that may write
   to the pane. Audit: the id and the size.
9. **The text rules.** A copy's text goes through exactly the pipeline of the pane's screen: escapes and control
   bytes out, line breaks and tabs kept, the secret mask when `COLLIE_REDACT` is on. No rule of its own for
   direction marks. A notification's text goes through the push's own `wordsPart()`. Neither text reaches a console
   line, an event, a receipt, an audit line, a trouble row or a snapshot body; a canary test holds it.
10. **Crews.** A member's four fields are read again by the lead in its own store's shape; a member's copy text
   crosses only through the forwarded route and is masked again on the lead. The lead keeps no text a member
   wrote: a port's `url` is only the member's mark that the port is reachable, and the lead builds the link
   from the DNS name in its trust store's address for that member (no DNS name, no link). A member sends
   `clipboard` and a port `url` only to a lead whose `X-Crew-Lead-Reads` says `paneSignals=1`: a lead from
   before the fields would copy them through to its phone and its client tokens unchecked. Additive-optional, protocol version
   stays 2 (CREW_PROTOCOL.md).
11. **Rex revisions.** The parser accepts a copy with no `id` and no `bytes`, ignores unknown fields, and
   `REX_TESTED_API_REVISIONS` stays as it was.

## Left out, on purpose

- **A push for a bell.** A bell marks the pane unseen and nothing more: shells ring for completion, for errors and
  by accident, and a push per bell would train a person to mute Collie.
- **Publishing a loopback port.** A port bound to `127.0.0.1` is listed with no link. Collie does not forward or
  proxy it to the tailnet: that would open a program's local-only service to every device of the tailnet.
- **A crew member's notifications.** A member's sink is muted in peer mode and the signal is not on the crew wire,
  so only the lead's own panes push. Progress, the bell mark, ports and copies do work for a member's pane.

## Consequences

- The app gains a setting ("Program notifications") and four optional pane fields; an older bridge sends none, and
  every rule reads absence as off or none.
- The docs say what each signal does, how to turn the push on and off, that a link does not open a firewall, and
  that only the lead's own sessions push.
- A new multiplexer that reports signals declares them and feeds `onPaneSignal`; the store, the rights and the
  text rules need no change.

## Addendum, 2026-12-04: Counsel round

Four readers read the built code; the lead's seven decisions add these rules (tests: `*-hardening`, `link-host`, `*-egress`).
1. **Flood control.** A pane is poked at most once per 250 ms (first at once, the rest folded into one), a bell stamps
   the ledger at most once a second, a port list keeps the 64 lowest ports, all copies hold at most 8 MiB together
   (oldest first out), and a progress value that is no finite number is dropped at the store.
2. **No hang, no throw.** Every multiplexer read has 5 s on an injected timer; the copy chain ends in `finally`; port
   seeds run per pane, a failed one is tried at the next snapshot, and a seed never overwrites a list an event set
   after it started. Listener and push failures are swallowed with no log of the words.
3. **Expiry on time.** One timer for the next expiry; every drop (expiry, the watch going down, a failed read) pokes.
4. **Push.** A token taken from a full bucket starts its minute then. The title is `Program in <pane name>`, the
   mark first because a phone cuts a title's end. No program push from a pane in `agents`: Collie's own covers it.
5. **Links.** A name of `cfg.tailscaleHosts` links only once all its addresses are non-loopback ones of this machine
   (`bridge/link-host.ts`: at start, every 10 minutes until proven, hourly after; the bridge does not learn its
   name from Tailscale). A lead links a member's port only when the member's `url` is `http://<name>:<port>` and
   `<name>` is the dial host or the dial host is its first label.
6. **A paired device is proven.** The snapshot's device-only fields need `pairedLabel`; `clipboardAnswer` refuses
   a call with no device (403, the rights table's text). The snapshot has no ETag or revision over its rows.
7. **The copy answer** is `{ text, lines, masked? }`, final line breaks dropped; the crew forward answers the same.
