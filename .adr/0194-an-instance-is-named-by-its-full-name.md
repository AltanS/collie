# 0194: An instance is named by its full name, and Collie stores what it stored

- **Status:** Accepted
- **Date:** 2026-12-01
- **Trail:** the owner's decision of 2026-12-01 on the instance name, then counsel and a code review of
  the update path the same day, which moved the design to "read both forms, write the old one". Files:
  `bridge/instance-name.ts` (the name, `storedInstanceValue`, `folderInstanceName`,
  `readInstanceValue`, `bridgeInstanceName`), `cli/context.ts` (`loadContext`, `resolveInstance`,
  `instanceEvidence`), `cli/unit.ts`, `cli/lifecycle.ts` and `cli/task-scheduler.ts` (the marker and
  the matchers), `cli/update.ts` (`runnerEnv`), `cli/remote.ts` (`crew add`),
  `bridge/beacon/hook-targets.ts`, and the tests `bridge/instance-name.test.ts`,
  `cli/context-instance.test.ts`, `cli/instance-disk-names.test.ts`, `cli/instance-matchers.test.ts`,
  `cli/update-instance.test.ts`.

## Context

A second instance was named by a short word, `COLLIE_INSTANCE=next`, and every name on disk added
`collie-` in front of it: the unit `collie-next.service`, the label `herdr.collie-next`, the folder
`herdr.collie-next`, the state folder `collie-next`. The first instance had no name at all (`null`
in code, `default` in JSON and on the `--instance` flag). So one instance had two names, a person
typed one and read the other, and the first instance answered to a word that appears nowhere on
disk.

## Decision

1. **A person types and reads the full name.** `collie` is the host's first instance; any other one
   is `collie-<x>`, pattern `^collie(-[a-z0-9-]{1,16})?$`. `--instance` (doctor, door, api, mcp,
   `crew add`) and the Herdr panel's `instance` setting take only the full name; a short word,
   `default` and an empty value are refused, and the refusal names the full name when that instance
   is here. `status`, `doctor`, `door status` and the door's `/api/health` print the full name, also
   `collie`. One module holds the pattern and the readers.
2. **What Collie stores and passes between its own parts stays what 1.31.0 stored and passed.** The
   service definition's `--instance next` marker and `COLLIE_INSTANCE=next`, the environment
   `_exec-bridge` gives the bridge, the update runner's values, the hook-target record and the line
   `crew add` writes on a member are the short word, and nothing for `collie`
   (`storedInstanceValue`). Only the unit's `Description` says the full name. The process matchers
   are the 1.31.0 rule. Tests pin the definitions and the matchers against literals from 1.31.0.
3. **Nothing on disk is renamed.** Every on-disk name is the part after `collie` joined as before
   (`instanceSuffixOf`).
4. **Reading takes both forms, and the config folder in use decides.** A folder named
   `herdr.collie` or `herdr.collie-<x>` is that instance, in the CLI and in the bridge; a
   `COLLIE_INSTANCE` that disagrees loses to it, with one line. Without such a folder a stored value
   is read as a full name, or as a short word when its folder holds a `.env` or a folder was really
   injected; anything else is refused with the folder it looked for.
5. **The stored form is short-only in this release, also in a person's file.** A full name as
   `COLLIE_INSTANCE` inside an instance `.env` is refused by every verb that loads the context, with
   the line to write (`fileInstanceProblem` in `cli/context.ts`). The verbs that must run on a broken
   config only warn: `_exec-bridge` and the Windows launcher, the hooks, `doctor`, `version` and the
   update preflight. The process environment (a shell) keeps reading both forms. `COLLIE_INSTANCE=default`
   beside the first instance's folder stays the instance 1.31.0 ran as `default` (`collie-default`).
6. **The bridge never comes up as another instance.** With no folder evidence and a value it cannot
   read, it starts as `collie` but creates, adopts and removes no front-door record and leaves
   `tailscale serve` alone, and logs why.

## Why the stored form stays

The review found every blocker in the machinery that moved the stored form. The `.env` rewrite had
to wait for proof that the update passed, and every way to learn that (the run record, the lock, the
version) had a path where it was wrong or late. A wrong guess left a file the next build could not
read.

The restore put the short line back before a roll back, keyed on a version constant. It added a write
to the one path that must always work, and a roll back that was not recorded as one skipped it.

The full marker in the service definition made an older build's `stop` miss the bridge this build
started. It also made `collie-collie-x` and `collie-x` match the same process.

Writing the old form removes all three.

The `.env` file is short-only too, because the 1.31.0 loader lets the file's value win over the
environment and reads a full name there as the short word of another instance: under its unit it
came up as `collie-collie-next`, with other unit, pidfile and record names, and its `collie version`
smoke passed. Only a shell with no folder for that other name made it stop, so a roll back could
finish with the bridge under the wrong name. An older build always finds, stops and reads an install, and
no file of the person's is changed.

A later release may move the stored form to the full name, and read the full form in the `.env`
file, once every roll back target reads it.

## Consequences

- The first instance is `collie` everywhere a person reads it, and the JSON field `instance` is a
  string, never `null` or `default`. A program that read `null`, `default` or a short word in
  `status --json` or the door's `/api/health` changes. The update runner's health gate reads only
  `version` and `deposed`.
- A pasted MCP config and a Herdr panel setting with a short name are refused and must be changed by
  hand; the refusals say how.
- The roll back verbs (`update --rollback`, `update --to-tag`) cannot run while the `.env` holds a
  full name, so no older build meets it through Collie's own commands. A person who edits the file
  and then starts an old build by hand, with no `collie` command between, still meets it.
