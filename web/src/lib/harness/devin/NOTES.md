# Devin adapter notes

Evidence: the `devin--v30001813-*` pane fixtures, captured on Devin CLI 3000.18.13 through tmux
(ANSI) and herdr-core `terminal.read` (plain). The original corpus is 120 columns wide; the later
live-verification core workspace-trust read is 200 columns wide. The corpus README records the capture
and scrubbing facts.

Tier 1 deliberately reads but does not answer Devin's permission, session-lock and workspace-trust
dialogs. Their shared select tail is positive modal evidence; only the named captured families lift
to `read-only-dialog`. An unknown modal with the same footer stays raw, so the unread-dialog card can
offer the declared Escape key.

Known boundaries:

- The composer evidence is a one-row editor with exactly one status row. A taller future editor
  or another status layout fails closed instead of being stripped from the mirror. The cost is that
  such a Devin screen reads as not composer-ready and keeps its raw rows until new evidence widens
  the grammar.
- Plain herdr-core rows cannot distinguish typed text identical to a placeholder from the ghost.
  The exact placeholder strings therefore read as no draft there; ANSI rows use the captured grey.
- `Exec(sleep)` is fixture evidence for the permission title, not a claim that every permission
  subject is an exec. Other subjects still match by the scope/edit footer and scale, with a generic
  title when no trailing subject extracts.
- No paste, multiline, submit-key or input-profile claim is made in this tier.
