# 0196: The macOS agent moves to Collie's own label in two steps

- **Status:** Accepted
- **Date:** 2026-12-02
- **Trail:** PR #889 by @waynehoover (the macOS agent is named after the Herdr plugin, `herdr.collie`,
  while the Linux unit is plain `collie`). Files: `bridge/instance-files.ts` (`AGENT_LABEL`,
  `OTHER_AGENT_LABEL`, `TASK_NAME`, `agentFilePaths`, `agentFileInUse`, `instanceTraces`),
  `cli/lifecycle.ts` (`retireOtherAgent`, the launchd backend, `launchdServiceDescriptions`,
  `otherInstalledInstances`), `cli/sibling-bridges.ts`, `cli/update-check.ts` (`serviceCheck`), and
  the tests `cli/launchd-label.test.ts`, `cli/instance-traces.test.ts`,
  `cli/instance-disk-names.test.ts`, `cli/sibling-bridges.test.ts`, `cli/update-check.test.ts`.

## Context

On macOS the bridge runs as a launchd agent whose label is the Herdr plugin id, `herdr.collie` (and
`herdr.collie-<x>` for a named instance, by the suffix rule of ADR 0194). Herdr is one multiplexer of
three, and a person types this label into `launchctl`. The label Collie owns is the reverse name of
its domain, `dev.colliepwa.collie`.

The label is a stored name: it is the plist's file name, the job launchd keeps loaded, and the name
`stop`, `status` and the update look for. Pull request 889 renamed it in one step, with a migration
on the next start. The walk of that migration found the blocker. After the move, a roll back to
1.31.0 (by hand, with `update --rollback` or `--to-tag`, or by the 1.31 updater's own automatic roll
back when the new build fails its health wait) runs a binary that knows only `herdr.collie`. It loads
`herdr.collie`, while `dev.colliepwa.collie` stays loaded with `KeepAlive`: two agents for one port,
one of them in a crash loop, and both race at every login. A crew member that follows its lead takes
the same road with no person at the Mac. The rule for a stored name: it changes only when every roll
back target reads the new form.

## Decision

1. **Two steps.** Step 1 ships in the minor after 1.31. Step 2 ships in a later minor, once step 1 is
   the oldest roll back target that matters, and it needs its own yes.
2. **Step 1: every reader knows both labels, and Collie still writes `herdr.collie`.**
   `bridge/instance-files.ts` is the one place that builds both names, with the instance suffix rule.
   The plist in use is the written label's when it is on disk, else the other label's
   (`agentFileInUse`). `status`, the update's service check, `serviceRunsInstall`, `serviceBinary`,
   the sibling list, the kept allowlist, the installed-instance count and the ADR 0194 guard
   (`instanceTraces`) read it under either label. `status` probes the other label only while its
   plist is on disk.
3. **`start` retires the agent under the other label before it loads its own.** It boots the job out,
   removes the plist and clears a disable record (`enable`). `restart` and the update's restart run
   `start`, so they do the same. `stop` disables and boots out both; `uninstall` removes both. Only a
   regular file counts: a symlink is another manager's (Home Manager links its agents in), and Collie
   does not stop or remove it.
4. **What step 1 buys.** No step 1 build writes the new label, so a roll back from step 1 to 1.31
   finds exactly what 1.31 wrote. A roll back from a step 2 build to step 1 runs step 1's `start`,
   which retires `dev.colliepwa.collie` and loads `herdr.collie`: one agent. Nothing is renamed on a
   person's disk in step 1.
5. **Step 2: Collie writes `dev.colliepwa.collie`.** The two constants swap, and the retire then
   removes a `herdr.collie` agent. A plain `start` or `restart` by a person moves the label. A restart
   called by an updater moves it only when that updater is itself a build that reads both labels; a
   1.31 updater's automatic roll back must find the old label in place. `update --rollback` and
   `--to-tag` to a version older than step 1 either remove the new-label agent before the old binary
   restarts, or refuse with a line that names the command. The docs move to the new label in step 2.
6. **The Windows task keeps its name.** It has its own constant (`TASK_NAME`, `scheduledTaskName`), so
   the launchd move never renames it. A move of the task name would be its own decision, with the
   same two steps.

## Consequences

- A death between the retire and the new bootstrap leaves no agent running, as a crash inside any
  restart does. The plist this build writes is on disk before the retire, so the next login or the
  next `start` of either build loads one agent.
- An agent under the other label that is loaded while its plist was deleted by hand is retired too.
  Before `start` loads its own agent, and only when no entry sits at the other label's path, it asks
  `launchctl print gui/<uid>/<other label>` once; when that agent is loaded, it boots it out and runs
  `enable`, as the retire does for a file (`retireLoadedOtherAgent`). A start whose retire found the
  file makes no probe. Every `start` on a Mac makes this one extra call.
- A Home Manager agent declared under the other label is left alone, and Collie loads no agent of its
  own beside it. When the other label's plist is a symlink, `start`, `restart` and the update's restart
  print one line that names the label and says Collie does not manage that agent, and they end with
  nothing to do: nothing is stopped, nothing is written, and the bridge keeps running under the
  person's own manager (`foreignOtherAgent`). Two agents never hold one port. An update under such an
  agent does its file work, restarts nothing and waits for nothing: it ends as the heal ends when a
  restart is not Collie's to make, with an `idle` record, exit 0 and one line that tells the person to
  restart the instance through their own manager, so the phone and a crew leg read no failed update.
- Not decided: Collie's own label as a symlink. A plist under the label this build writes is written
  over as before, also when it is a symlink, and no rule for another manager's agent under that label
  exists yet.
- None of this was run on a Mac. Before step 2 ships, a real Mac proves: a bootout of a running agent
  and a bootstrap of the other label in one `start`; `launchctl enable` on a label whose plist is
  gone; that two labels with `KeepAlive` crash loop as described; that a disable record survives a
  login; an update from 1.31 with a forced health failure, to watch the automatic roll back; a
  `--to-tag v1.31.0` after the move; a Home Manager agent in the `user` domain beside Collie's `gui`
  agent; and a Mac with no console session, where the `gui` domain is missing.
- Credit: the two-label readers, the retire, the stop and uninstall handling, the two-label status
  probe, the service check fallback, the symlink rule and the split of the Windows task name come
  from PR 889. Its commits do not apply onto this line, so the code is a rewrite that names
  @waynehoover as co-author.
