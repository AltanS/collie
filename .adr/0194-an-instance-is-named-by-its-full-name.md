# 0194: An instance is named by its full name at the edges, and resolved by the 1.31.0 rule

- **Status:** Accepted
- **Date:** 2026-12-01
- **Trail:** the owner's decision of 2026-12-01 on the instance name; counsel and two code reviews the
  same day. The second review found that a second reading rule broke a running install, and the design
  went back to one rule. Files: `bridge/instance-name.ts` (`fullNameOf`, `storedInstanceValue`,
  `instanceSuffixOf`, `readTypedInstance`, `fullNameSlip`, `bridgeInstanceName`), `cli/context.ts`
  (`loadContext`, `resolveInstance`, `instanceAmbient`), `cli/program.ts` (`takeInstanceFlag`),
  `herdr-app-mod/collie/model.js` (`pickInstance`), and the tests `bridge/instance-name.test.ts`,
  `cli/context-instance.test.ts`, `cli/instance-table.test.ts` (with
  `cli/fixtures/instance-table-1.31.0.json`), `cli/instance-disk-names.test.ts`,
  `cli/instance-matchers.test.ts`, `cli/mcp.test.ts`.

## Context

A second instance was named by a short word, `COLLIE_INSTANCE=next`, and every name on disk added
`collie-` in front of it: the unit `collie-next.service`, the label `herdr.collie-next`, the folder
`herdr.collie-next`, the state folder `collie-next`. The first instance had no name at all (`null`
in code, `default` in JSON and on the `--instance` flag). So one instance had two names, a person
typed one and read the other, and the first instance answered to a word that appears nowhere on
disk.

## Decision

1. **One resolution rule, 1.31.0's, unchanged.** Which instance a process is, is decided by
   `COLLIE_INSTANCE` in the merged environment (the `.env` over the process environment), with the
   1.31.0 folder lookup and the 1.31.0 meaning of an injected `HERDR_PLUGIN_CONFIG_DIR`, of `default`
   and of an empty value. The variable holds the short word (`next`) and is absent for the first
   instance, in the process environment, in a unit, in a `.env` file and in the update runner's
   values. It has one reading. A table test runs this build's loader and 1.31.0's over 2058 config
   layouts and checks that every layout 1.31.0 resolved gives the same unit, config folder, state
   folder and record names, except the cells of the guard below, which it names (102 cells; with any
   trace of 1.31.0's reading present, none). The table proves names: which instance a layout is and
   which files it names. It does not prove file contents or the wire; those are audited by hand
   (round 8, audit 10: `status --json`, the door's health answer, the hook-target record, the unit's
   argv, the update runner's values, the crew wire).
2. **The full name at two edges.** `collie` is the host's first instance; any other one is
   `collie-<x>`, pattern `^collie(-[a-z0-9-]{1,16})?$`. Going in, `--instance` takes only the full
   name; a short word, `default` and an empty value are refused, and the refusal names the full name
   when that instance is here. It is read once before the verb runs (`scanInstanceFlag`), by the command
   table: `locateRow` finds the verb word and the sub-verb word past the flags in front of each, and
   every row carries one of three marks (`instanceFlag`, required, so a row with none fails the type
   check): `lane` (the row takes the flag after its words, up to the first `--`), `own` (the row reads
   `--instance` itself: `doctor`, `door`, `api`, `mcp` as the lane; `crew add` and `pack add` as the
   member's; `config init`'s bare switch; the short marker of `_exec-bridge` and `_supervise`), or
   `words` (a person's or an agent's text, a command line or arguments passed on: `walky send`,
   `reply`, `cancel`, `ask`, `trick view`, `beacon` and its rows, the other internal verbs). In front
   of the row's words the flag is always the lane flag. Given twice, or with no value, it is refused. Each config folder is named by the instance its `.env` makes
   it, by the 1.31.0 rule and the guard (`instanceFolders`), and the flag selects THE FOLDER of that name:
   it sets that folder's lane (`COLLIE_INSTANCE=<w>` for `herdr.collie-<w>`, nothing for the plain
   folder) and changes nothing else, so the process lands exactly where a plain run in that instance
   lands in 1.31.0. An exported `COLLIE_STATE_DIR` or `COLLIE_PORT` stays and counts as it would there;
   an exported `HERDR_PLUGIN_CONFIG_DIR` that names another folder is refused, naming both; `run()`
   puts `COLLIE_INSTANCE` back afterwards. The context the run loads must resolve to the name the flag
   asked for, or the run stops with both names. Two folders that are one instance are refused, naming
   both; `--instance collie` on a machine with no first instance is refused with the list. `doctor`, `door`, `api` and `mcp` read the flag
   themselves, with the same rules, and keep 1.31.0's handling of the other values: the lane's own
   `.env` decides `COLLIE_STATE_DIR` and `COLLIE_PORT` (`instanceAmbient`), so a report about lane B
   never reads lane A's exported values. Going out, every text and JSON shows
   the full name (`fullNameOf`), also `collie`. Every on-disk name is built as before
   (`instanceSuffixOf`), so nothing on disk is renamed.
3. **The Herdr panel's `instance` prop reads both spellings.** It is a person's stored config, so a
   1.31.0 layout keeps working after the update and the value the docs show keeps working after a roll
   back: `next` and `collie-next` are the same instance; `default`, `collie`, an empty value and no prop
   are the first instance. A value of the full-name shape is read as the full name, so an old short word
   that starts with `collie-` (`collie-x`, which 1.31.0 read as `collie-collie-x`) now means `collie-x`;
   no such name was found in use, and the 1.31.0 reading would make the documented full name ambiguous.
   The panel passes the short word to Collie.
4. **One guard, a hint and not a second rule.** A person who reads full names will one day write
   `COLLIE_INSTANCE=collie-next`. 1.31.0 reads that as `collie-collie-next`, and so does this build,
   except where the mistake is unambiguous: the value has the full-name shape, no config exists for
   the 1.31.0 reading (`herdr.collie-<value>`), the config folder in use is `herdr.<value>` (or,
   with none in use yet, `herdr.<value>` exists), and 1.31.0 left no file of its own reading: no
   unit, launchd agent, pidfile, log, Windows launcher record or `tailscale serve` record named
   `collie-<value>` (`instanceTraces`, built by the writers' own functions in
   `bridge/instance-files.ts`; the bridge reads the same evidence as the CLI, the config root under the
   home included). Where such a file exists, 1.31.0 really ran the install under
   the doubled name (`collie-collie-x`); this build runs it under the same name, nothing stops, and
   `doctor` prints one plain note that the name looks doubled and keeps working. The state folder is
   no sign: it is `COLLIE_STATE_DIR` or `~/.local/state/collie`, whatever the instance is called. Then an ordinary verb stops with the fix,
   and the fix depends on where the value sits. Each sentence leads with the rule, "COLLIE_INSTANCE takes
   the short word, the part after `collie-`." In a `.env` file only the file helps (`--instance` reads
   the same line again): "In <path>, write `COLLIE_INSTANCE=next`, not `collie-next`." (for
   `collie`: remove the line). In the process environment only, both ways work: "Set
   `COLLIE_INSTANCE=next`, not `collie-next`, or use `--instance collie-next`." A phone update whose
   runner stops on it writes the sentence into the run's record. On a fresh slip the
   CLI sees the value first: `start`, `install` and every Herdr action load the context without
   following the slip and stop before a unit is written. The bridge start, the
   hooks, the statusline and the Windows launcher's probe never stop for it: they run as the instance
   the folder names and log the sentence once.

## Why `COLLIE_INSTANCE` stays the short word

Decided 2026-12-01: `COLLIE_INSTANCE` keeps the short word in this release; only `--instance` takes the
full name.

It is what the unit files, the update runner and the line `crew add` writes on a member carry, and
what every roll back target reads. Rounds before this one gave this build its own reading (the config
folder decides, the variable reads both forms, a full name in a file is refused). A review found two
breaks of a running install in the gap between the two rules: a member made by `crew add --instance`
(folder `herdr.collie`, line `COLLIE_INSTANCE=hc`) came up as the first instance after the update, and
a named instance set up by the new docs without the line, then rolled back, let a Herdr action rewrite
the first instance's unit. With one rule there is no gap.

The forward path, honestly: two things block a later switch of the internal form. The short marker
sits in every unit's argv (`_exec-bridge --instance next`), and `collie-x` is ambiguous (1.31.0 reads it
as `collie-collie-x`). An old CLI on PATH can meet a new instance for as long as both exist. So a later
step will more likely add a new variable beside `COLLIE_INSTANCE` than change its meaning. Nothing of
that is built.

## Consequences

- The first instance is `collie` everywhere a person reads it, and the JSON field `instance` is a
  string, never `null` or `default`. A program that read `null`, `default` or a short word in
  `status --json` or the experimental local door's `/api/health` changes. The update runner's health
  gate reads only `version` and `deposed`.
- A pasted MCP client config from 1.31.0 with `--instance next` is refused, because `--instance` is
  typed input; the refusal prints `collie mcp --print-config <client> --instance collie-next`.
- A named instance's `.env` still needs `COLLIE_INSTANCE=<short>`, as in 1.31.0.
- `crew add <host> --instance collie` writes no line, so it refuses a member whose `.env` already
  names an instance, before the first write, with the two ways on. Every case that worked before
  writes the same script bytes.
- Where 1.31.0 came up under a surprising name (for example `COLLIE_INSTANCE=default` in the first
  instance's `.env`, which it ran as `collie-default`), this build comes up under the same name.
