# 0211: A systemd unit another manager owns is driven, never changed

- **Status:** Accepted
- **Date:** 2026-12-23
- **Trail:** found on a NixOS host whose units Home Manager declares, while 1.33.3 was rolled out.
  Files: `cli/lifecycle.ts` (`foreignUnit`, `driveForeignUnit`, the systemd backend, `cmdUninstall`),
  `cli/sibling-bridges.ts` (`unitElsewhere`, `serviceBinary`), `cli/update.ts` (`ownManager`,
  `restartThroughCurrent`), `cli/update-check.ts` (`serviceCheck`, `binaryAfterUpdate`), and the tests
  `cli/foreign-unit.test.ts`, `cli/update-check.test.ts`, `cli/update-heal.test.ts`. ADR 0196 holds the
  macOS half.

## Context

On Linux Collie writes its own unit, `~/.config/systemd/user/collie.service`, on every `start`. A
`restart`, and the restart inside an update, is `systemctl --user disable --now`, then that write, then
`enable --now`. A person can also declare the unit elsewhere: Home Manager links it in from the Nix
store, and a dotfiles tool links it in from a repository.

Both forms were run on 1.33.3 against a real systemd user manager, separate from the host's own:

- **The unit is a symlink.** `systemctl disable` deletes the link, because systemd takes a unit linked
  into its folder for one that `disable` undoes. Collie then writes a regular file in its place. The
  bridge comes back, on Collie's unit: the declared environment, path and hardening are gone, nothing
  says so, and the other manager finds a file it did not make in the place of its link.
- **The unit is a regular file this user may not write.** The stop succeeds, the write fails with
  `EACCES`, and the bridge stays stopped and disabled. From the phone that is a bridge gone for good.

The update's preflight said "the update can restart it" in both cases.

## Decision

1. **A unit is another manager's when its path is a symlink, also one whose target is gone, or a regular
   file this user may not write.** Collie writes its unit in place as a regular file it can write again,
   so neither form is its own. The path is read with `lstat` before anything is stopped, because the
   stop is what deletes the link. A probe that cannot answer is not a no.
2. **Collie drives such a unit and never changes it.** `start`, `stop` and `restart` are the one
   `systemctl --user` verb of that name. A start and a restart run `daemon-reload` first: systemd would
   run the text from before an edit and only warn. No write, no `enable`, no `disable`, no removal.
   `stop` says that the next login can start the bridge again. `uninstall` stops it, keeps the file and
   names it.
3. **An update restarts it, and the health check decides as always.** The staged runner restarts it
   itself and not through the new binary: that detour exists so the new build writes the unit, which
   does not happen here, and a roll back can put a build in `current` whose own `restart` would still take
   the unit over.
4. **A unit under which the new files would not come up is not restarted.** It starts another binary than
   the one the update puts in place, or it sets `COLLIE_PLUGIN_ROOT` to another folder, which is where a
   bridge reads its version and its web files. A restart would bring the old version back and the health
   check would call a good build a bad one. A `WorkingDirectory` that is one of the install's version
   folders counts too: a later update prunes that folder, and then systemd starts nothing. Collie's own
   unit sets both to the version folder, so a copy of it has both. The update does its file work and ends
   as ADR 0196 ends under another manager's agent: an `idle` record, exit 0, and two lines that name what
   is in the way and what to change. A terminal `update --rollback` does the same. The preflight says it
   beforehand, in amber.
5. **What the unit starts is asked of systemd,** with `systemctl --user show`: a drop-in file, quotes, a
   prefix and `%h` are resolved there. The file is read only when systemd does not know the unit or holds
   the text from before an edit. One link is followed (the name `collie link` publishes), and a unit pinned
   to `versions/<v>` counts as another binary. When `ExecStart` names a wrapper, the running process's
   `argv[0]` says what it reached. When nothing names a `collie`, the restart and its health check answer.
6. **An in-place update does not go down to 1.33.3 or older under such a unit.** The build and the restart
   run in the target's own code there, and that code takes the unit over. `--to-tag` refuses before
   anything moves and prints the commands that go back by hand; a failed update does not name it as the
   way back. The staged runner needs no such stop, because of rule 3.
7. **Collie's own unit behaves exactly as before.** A regular file this user can write takes the same
   calls in the same order.

## Consequences

- Run in a virtual machine (Ubuntu 24.04, systemd 255) from the released 1.33.3, each update started with the
  bridge's own binary and environment: a linked unit and a read-only one that start `<checkout>/bin/collie`
  keep their file and come up on the new version, in the first update already, because the second half of an
  in-place update runs in the new code. So do a staged update, a roll back after a release that does not
  start, and both ways of `--rollback`, with the fix on both sides.
- **The first update from 1.33.3 is that build's own code where the update stages,** and nothing later can change
  it. A clone whose unit starts `<clone>/bin/collie` keeps its unit and its running bridge, and the run ends
  as failed. Once a version is kept, a unit that starts another binary than `current/bin/collie` meets a roll
  back that runs the old build's own `restart`: a linked unit loses its link, and a read-only one ends stopped.
  The release notes tell people to look at their unit first.
- A person who linked the unit in by hand and relied on `collie start` to replace it keeps the link now.
  To hand the unit back to Collie, remove the link and run `collie start`.
- What Collie's own unit gains later (a hardening line, a variable) does not reach a declared one.
- A folder link is not seen: when `~/.config/systemd/user` or a folder above it is the symlink, the unit in it
  is a regular file that Collie wrote and may write, and most such people never declared one. Collie writes
  it as before. A unit in `/etc/systemd/user` is not seen either.
- A wrapper that is itself named `bin/collie` counts as another binary: the update says so and restarts
  nothing, which leaves the bridge up.
- As root `access(2)` answers yes for every file, so only the symlink is seen there.
- Not decided: launchd. Collie's own label as a symlink stays as ADR 0196 left it.
