# 0197: Codex names its session through its own hooks, on a person's word

- **Status:** Accepted
- **Date:** 2026-12-02
- **Trail:** PR #727 by @evrimalacan (a Codex pane on the Herdr core has no Chat and no History), which
  takes the lifecycle hook part of PR #596 by @djbclark. Files: `cli/codex-native.ts` (the install,
  the uninstall, `readNativeState`, `CODEX_DAEMON_RULE`), `cli/codex-hook.ts` (`beacon codex-hook`,
  `codexHookEvents`, the daemon lookup), `cli/hooks.ts` (`--native`, `uninstallCodex`), `cli/doctor.ts`
  (`beacon-hooks-codex`), `web/src/lib/surface/profile.ts` (`nativeHooks`, `nativeHookEvents`),
  `web/src/lib/surface/profiles/codex.json`, and the tests `cli/codex-hook.test.ts`,
  `cli/codex-native.test.ts`, `cli/doctor.test.ts`, `web/src/lib/surface/profile.test.ts`.

## Context

The Herdr core, tmux and zellij know that a pane runs Codex, but not which conversation. A pane with
no session has no Chat and no History. The Herdr TUI has its own Codex integration and names the
session; the others name nothing. Claude Code panes there get the session from Collie's beacon hook
(`collie hooks install claude`). Codex had only its `notify` line, which fires after a turn and
names no session to Collie.

Codex now runs hooks of its own from `$CODEX_HOME/hooks.json`. That file belongs to the person, not
to Collie. Codex keys its trust in a hook by the entry's place in the file, and asks the person to
review every change.

Plain `codex` runs its sessions in a shared `codex app-server` and runs the hooks there, with the
environment of whichever pane started that process. A hook that trusts its own environment there
would hand one pane another pane's conversation.

## Decision

1. **Only a person's explicit command writes `hooks.json`.** `collie hooks install codex --native`
   adds Collie's entries, after a backup (`hooks.json.collie-backup`) before the first change. It
   adds its entries at the end and never changes, moves or removes another entry, so the person's
   own entries keep their trust. `collie hooks uninstall codex --native` removes only Collie's
   entries, and removes the file when the install created it. The bare `hooks install codex` and
   `hooks uninstall codex` keep to the `notify` line in `config.toml` and never write `hooks.json`;
   the bare uninstall says when the native hooks are still there. `collie doctor` says on its
   `beacon-hooks-codex` line whether they are installed. A symlinked or invalid file is refused
   untouched. Windows refuses the install: the command is a POSIX shell line.
2. **No install, no change.** Each entry runs `collie beacon codex-hook`. It writes a hook edge and,
   outside the Herdr TUI, a beacon with harness `codex` and Codex's `session_id`. The existing
   decorator joins the beacon to the pane (ADR 0024: a beacon names, never acts). Without the
   install no hook runs, so the profile's new edge events take effect nowhere. The one fact that
   reads the profile alone was the wait of M102 spec 13: an `unknown` send on a harness whose profile
   names a prompt event carries `awaitingEventUntil`, and the app holds **Send again** until then.
   That wait now also needs the pane's own word: the edge router's live hook source for the pane sent
   a prompt or a start edge from the same process (`EdgeRouter.promptEdgesOf`, given to the Send
   Protocol as `promptEdges`). A Codex pane with only the `notify` line (stops only), or with no hook
   at all, gets no wait, as before this change.
3. **The event map is profile data.** The Codex profile's `nativeHooks` block lists the events and
   the seconds `hooks.json` gives each. The parser requires each event to be an `edge` in `hooks` and
   a `start`, `prompt`, `stop` or `end` in `edges.events`, and that kind gives the beacon's status (a
   prompt is `working`, the rest `idle`). The emitter and the installer read it; a second harness with
   its own hook file adds a block, not code.
4. **The edge has staging's shape.** Every edge carries the agent `session` (the one reader is
   `sessionIdOf` in `cli/beacon.ts`), and the start edge carries `source`, as Claude's do. So the
   Hill's session key and `noPromptYet` work for Codex panes as for Claude panes.
5. **The daemon is looked through on Linux, and refused elsewhere.** A hook whose parent, past any
   shell, is the Codex window (`codex --no-daemon`) uses its own environment. A hook whose parent is
   the shared app-server finds the window by the notify path's rule (`codexTuiFor`): the one Codex
   window on the daemon's `CODEX_HOME` whose thread folder is the payload's `cwd`, and it uses that
   window's own markers, never the daemon's. The thread folder is the window's working folder, moved
   by `-C`/`--cd` (resolved against it); a window that runs `resume` or `fork` opens a recorded
   conversation whose folder its arguments do not say, so it counts in every folder. No window, two
   in one folder, or no `/proc` (macOS) writes nothing at all. Fixture tests prove the lookup;
   `CODEX_DAEMON_RULE` says the limit in doctor, the install and the first-prompt note: on macOS, for
   two Codex windows in one folder, or beside a `codex resume` or `codex fork`, start Codex as
   `codex --no-daemon`.
6. **A sub-agent is not the pane.** A payload that names `agent_id` writes nothing.

## Consequences

- The fact a client reads does not change: `hasSession` and `noPromptYet` on the pane row. The web
  app, collie-tui and a token client get the same answer from the bridge. No route installs or
  reports the hooks; the install is local on the machine that runs the agent, and a crew lead cannot
  install them on a member.
- A thread whose working folder moved away from its window's folder in a way the arguments do not say
  (a `cd` inside Codex, a moved folder) matches no window, or the window now in that folder. The
  notify path takes the same risk. `codex --no-daemon` removes it. A `resume` or `fork` window costs
  every other plain `codex` on its `CODEX_HOME` its session while it runs: the price of never
  naming the wrong pane.
- Codex asks again after each change to `hooks.json`. A hook left untrusted runs never, and doctor
  cannot read Codex's trust store, so it cannot see that.
- A person with both the `notify` line and the native hooks gets two stop edges per turn: one more
  screen read.
- The wait rule is the pane's, not the harness's, so it holds for Claude Code too. A Claude pane whose
  live source the bridge joined mid-way (no saved source, only stop or tool edges since the bridge
  started) gets no wait until its next prompt or start edge. A saved source keeps it across a restart.
- Not proven here: a live current Codex running these hooks in the window and in the daemon, the
  four events on tmux, zellij and Linux, and the `source` words Codex sends. The owner's live check:
  in a scratch HOME on Linux, start a plain `codex` in a core terminal, run the install, trust the
  hooks, send one prompt; the pane shows Chat and History; `/new` and a prompt move the Chat to the
  new session; a second plain `codex` in the same folder gives neither pane a wrong session.
- Credit: the install, the verb, the doctor row and the docs are PR 727's commits, cherry-picked
  with their author. The profile block, the edge shape, the daemon lookup and the uninstall rule are
  new commits on top that name the author as co-author.
