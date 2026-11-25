# 0182: A pane carries the program's own status record, beside Collie's verdict

- **Status:** Accepted (2026-11-25), the owner's six decisions of the status-record brief and the lead's six
  calls on the design note
- **Date:** 2026-11-25
- **Trail:** The status-record brief and design note (2026-11-25). Files: `bridge/mux/program-status.ts` (the
  type and the one cleaner), `bridge/mux/herdr-core/client.ts` and `layout.ts`, `bridge/mux/rex/protocol.ts` and
  `adapter.ts`, `bridge/state-engine.ts` (`toView`), `bridge/answer-mask.ts`, `bridge/crew/merge.ts`
  (`untagPane`), `bridge/local-key.ts` (`PANE_FIELDS`), `MUX_CONTRACT.md` (the status record row),
  `CREW_PROTOCOL.md` §5.

## Context

A program that speaks OSC 7501 (the Program Status Protocol) reports its own state: `state`, and `kind`, `msg`,
`progress`, `app`, `title`. Claude Code, pi, Codex and omp from 18.8.7 send `error` with the reason in `msg`.
Collie read only the state word, and only the herdr-core adapter turned `error` into `blocked` plus
`blockedBy: "error"`. Rex read `error` as `unknown` and dropped `kind` and `msg` on purpose. A client that wants
the reason of an error, the kind of a question or how far a turn is, had to know which multiplexer a pane is on,
and a terminal client reading `/api/snapshot` had nothing to read.

Two roads were argued against. One reads an agent's screen for error text, as the dialog readers do for
questions. The other adds a reader of the protocol for tmux, zellij and the Herdr TUI.

## Decision

1. **One record in the mux contract.** `MuxPane.programStatus` (so `AgentView` and `PaneWire`) holds the
   program's root OSC 7501 record, cleaned by one function, `cleanProgramStatus`: `state` (one of the five
   words, else no record), `kind` (with `blocked` only), `msg` (one line, 200 graphemes), `progress` (0 to 100 in
   steps of 10), `app` (printable ASCII, 64), `title` (one line, 80). `msg` and `title` go through the title
   normalizer (`bridge/session-title.ts`, `normalizeText`). The field is named `programStatus`, the protocol's
   own name and rex's `program_status`, and it is its own object because the pane already has a `progress` that
   the card draws.
2. **An error comes from the report, never from the screen.** No adapter reads a screen to make a record.
3. **No reader for tmux, zellij or the Herdr TUI.** Their adapters, and tuios, tern and durable, leave it absent.
4. **The first two adapters are herdr-core and rex.** On rex, `error` now arrives as `blocked` plus
   `blockedBy: "error"`, with the record filled, as on herdr-core.
5. **The record rides beside the verdict and decides nothing.** `status` and `blockedBy` stay Collie's word; the
   crew wire's status union stays as it is. A screen ask still takes `blockedBy` away, and the record stays as the
   program sent it. A record change alone fires no transition, so the event bus sees nothing new.
6. **Nothing a person sees or taps changes.** The record reaches `/api/snapshot`, the crew body and the local
   key's view; no card, row, colour or word reads it. Showing a reason is a later change that needs the owner's
   look.
7. **Harness-agnostic.** One shape, filled by adapters; no `if (harness === …)` or `if (mux === …)` in shared code.
8. **The lifetime is the multiplexer's.** The protocol says `done` and `error` outlive the program, but the core
   wipes the record at exit and when the shell is in front again, and rex drops it with its owner. The adapter
   passes that on as it is: a record it kept itself would sit on a pane that now reads as a shell, or keep an
   agent that quit under Needs you, which is a visible change. A host that owns the pty can keep them.
9. **Untrusted text, bounded places.** `msg` and `title` go to the snapshot, the crew body and the local key's
   view, masked under `COLLIE_REDACT` like a terminal title, and nowhere else: no console line, receipt, audit
   line, trouble row, install ping, push payload or bus event. The lead cleans a member's record again by its own
   rule. A lead that predates the field passes it through unmasked; that gap is accepted and written in
   `CREW_PROTOCOL.md` §5, as for titles one release behind. `CREW_PROTOCOL_VERSION` stays `2`.
10. **The local key's view carries the record.** Its allow list already holds program-set text
    (`workspaceLabel`), and the first reader of the record is a terminal client that reads the snapshot
    through the local door, so the record joins it, its six fields picked again.
11. **Proof on rex is a child process, no agent.** The field names were probed with a process that printed
    reports in a `collie-lab-*` session; no agent session ran. A real agent's `error` is recorded under the core.

## Consequences

- A client reads one record on any pane and never asks which multiplexer it is on.
- `progress` moves in steps of 10, so a program that ticks by one percent changes the snapshot's bytes ten times a
  turn, not a hundred. No snapshot revision or ETag exists today; one added later inherits that.
- A child task's record (an `id` other than the root) is not carried. Revisit when a reader needs one.
- Revisit the lifetime (8) when Collie owns the pty of an agent: then `done` and `error` can outlive the program
  as the protocol says.
