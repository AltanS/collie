# 0207: A hook edge from outside the foreground needs a session host that names the viewer

- **Status:** Accepted
- **Date:** 2026-12-04
- **Trail:** pull request 891 by @migueltorrezd (issue 890): Claude Code on macOS over the Herdr core kept its
  session in a host process and left a viewer in the pane, so every hook edge was dropped `not-foreground`. Its
  first form placed an edge whose parents all carried the agent's binary name up to a foreground pid, for
  every harness; its second form switched the walk on by a boolean in the profile, tied the writer to the
  viewer through the host's flag (a literal in shared code), and kept the name chain for a writer with no host
  between it and the viewer. Files: `bridge/surface/relay.ts`, `bridge/surface/edges.ts` (`placeEdge`, `EdgeRouter.mayHold`), `bridge/beacon-io.ts` (`procProcessTable`),
  `web/src/lib/surface/profile.ts` (`identity.viewerInFront`), `web/src/lib/surface/profiles/claude.json`,
  and the tests `bridge/surface/relay.test.ts`, `bridge/surface/relay-proc.test.ts`,
  `bridge/surface/edges-relayed.test.ts`, `bridge/hill/ask-ended.test.ts`.

## Context

The edge router places a hook edge on a pane only when the pane's foreground, where the multiplexer reads it
(Herdr, the Herdr core), holds the edge's pid. That rule keeps a nested run (an agent the pane's agent started
from its own shell) off the pane: a placed edge sets the pane's hook state, its model, its prompt latch and the
agent session the asks are checked against. A harness that runs its session under a host and leaves a viewer
in front breaks the rule for its own sessions: the writer is never in the foreground.

Two roads were offered. A name chain (every parent runs the binary's name up to a foreground pid) needs no
vendor knowledge, but an agent that starts a child of its own name with no shell between would have the
child's conversation joined to the pane. A flag in shared code is a vendor's word in harness-neutral code.

## Decision

1. **The shape is profile data.** `identity.viewerInFront: { "hostFlag": "--<name>" }` declares that the
   harness's session host runs `identity.binary` and names its viewer's pid as the argument after the flag. A
   boolean is refused. No harness name and no flag live in `bridge/surface/`.
2. **Only a session host that names the viewer places.** The walk from the writer climbs processes of the
   binary only, each no younger than its child, at most six; a shell or any other program ends it, and so does
   a foreground pid reached before a host. The host must name exactly one pid; that pid must be in the pane's
   foreground, readable, of the binary, no younger than the host, and not one of the walk's own. A name chain
   alone never places. Every failed read is a drop.
3. **A relayed edge only informs.** It is told as another process of the pane (the inside wire keeps the
   screen road), an answer to its asks still needs the stamped process in the foreground, the hold server and a
   part's hello place without the walk, its end edge ends only its own source, and while two live relayed
   writers claim one pane neither holds the pane's source: their edges only ask for a fresh read.
4. **Nothing changes elsewhere.** Without a process table, on a host with no reading (Windows), or for a
   profile with no shape, every edge is handled as before, and an edge from the foreground reads nothing.

## Consequences

- A hosted session's pane shows its working, asking and done states. Its asks stay muted: the viewer, not the
  session, owns the terminal, and a wrong recipient is worse than a mute (0180).
- A harness that hosts a session under a parent that does not name its viewer stays dropped until its profile
  can declare a shape that names it. Revisit if a second harness needs another way of naming the viewer.
- A macOS command line is one `ps` line split at white space: a path with a space reads as another program
  name, and the walk drops. Not proven live on macOS; the proof is tests on Linux and on parsed `ps` lines.
