# 0208: The file mention is a contract a harness joins with a block and a recorded proof

- **Status:** Accepted
- **Date:** 2026-12-04
- **Amends:** [ADR 0203](./0203-a-pane-carries-its-harness-form-of-a-file-mention.md)
- **Trail:** the lead's design of 2026-12-04 for joining Claude Code, Codex and agy to the `@` file strip of
  ADR 0203, and the lead's shape change after the counsel of four the same day (`lead` split from `opens`, `none`
  gone). Lab: one scratch tmux server per harness, a scratch git repo, no model turn; live sends on a scratch rig.
  Files: `web/src/lib/surface/profile.ts` (`MentionProfile`, `parseMention`), `web/src/lib/surface/profiles/`
  (`claude.json`, `codex.json`, `agy.json`, `omp.json`), `bridge/mention.ts` (`memberMention`),
  `bridge/surface/protocol.ts` (`endsOnMention`, `withMentionEnd`, `mentionAsMessage`), `scripts/mention-proof.ts`,
  the recordings `web/src/fixtures/panes/{claude--v2-1-336,codex--v0-174-0,agy--v1-5-24}-at-*.txt`. Tests:
  `bridge/surface/mention-contract.test.ts`, `scripts/mention-proof.test.ts`, `bridge/surface/protocol.mention-end.test.ts`,
  `web/src/lib/surface/profile.mention.test.ts`, `bridge/mention.test.ts`, `web/src/components/composer-files.test.tsx`.
  Contract page: `web/src/lib/surface/profiles/README.md`, "File mentions".

## Context

ADR 0203 gave omp the strip and left every other harness out "until a recording proves it". It did not say what a
recording must show, how to make one without a model turn, or how a reviewer checks a new block. The docs were not
enough either: Codex 0.174.0's pick writes a plain path with no sign while its list still opens on `@`, and agy writes
a name with a space with no quotes. One field, `lead`, had been doing two jobs: what the pick writes, and what opens
the list. On Codex those differ.

## Decision

1. **The contract is the profile's `mention` block.** No harness name in shared code. A harness joins with its block,
   its recordings, and one row in `bridge/surface/mention-contract.test.ts`. A missing block is a correct result.
2. **The block.** `lead`: what the harness's own pick writes before the path, 0 to 8 code points, `""` for a plain
   path. `opens` (required): the sign that opens the harness's own file list for the word at the cursor, 1 to 8 code
   points. Both refuse white space, a quote, a control character, U+2028 and U+2029, and both parsers count code
   points. `quote`: `double` or null. `end`: `submit` or `space`, about a text whose last word starts with `opens`.
   `endsOnMention` and `mentionAsMessage` read `opens`, never `lead`.
3. **Three questions, each answered by a recording of the real program.**
   - **Form:** what the pick writes: `lead`, the quoting of a name with a space (`quote`), and the folder.
   - **End:** a text that ends on `opens` and a name, written as one bracketed paste as the Send Protocol writes it.
     If the list is open and one space closes it with the text kept, `end` is `space`. `submit` stays for a harness
     with the `popups.submitIgnores` proof (omp). If no list opens, `end` is still `space`: an unneeded space costs
     nothing, a missing one is a send that silently fails. A list that a space does not close means no block.
   - **Start:** a text that starts with `opens`. A sign the harness uses only for its list is a message; one it uses
     for something else stays in `reservedLeads` (the text goes as a command, with the end space), or the block is
     left out.
4. **The wire.** `mention: {lead, quote}` only; `lead` may be `""`; `opens` and `end` stay in the bridge.
   `MENTION_VERSION` stays 1: an older web app writes `lead` and the path, which for `""` is the plain path, and an
   older crew lead's `memberMention` takes 1 to 8 characters, so it drops an empty lead and that pane offers no files.
   Collie's own folder chip (`@src/`) keeps the app's `@`; the end rule guards it like any `@word`.
5. **The proof helper.** `scripts/mention-proof.ts` types a fixed list of steps into an idle pane of a scratch tmux
   server whose socket name starts with `mention-lab-`, and saves the screen after each in the bridge's capture
   format. The steps are data. Planning refuses every Enter, every key `--never` names, and a text with a control
   character or U+2028/U+2029; numeric arguments are whole numbers. It knows no harness and attaches no client.
6. **The conformance test** runs over every shipped block and fails when a block has no row. Per row: the note names
   every recording; a positive control (the list detector finds the list on the row's typed list screen); the pick
   against `lead` and `quote`; each pasted pair (list open, then gone with the text kept, and where the profile reads
   the version, a free box holding the text); the start pair from the start recordings; the start mode; one space
   from `withMentionEnd` for a send and a command, none for a sign-in code.

## The harnesses

| Harness | Block (`lead`, `opens`, `quote`, `end`) | Recorded (no turn) | Live send |
| --- | --- | --- | --- |
| omp | `@`, `@`, null, `submit` | 18.6.1, 18.12.6 (ADR 0203) | as ADR 0203 |
| Claude Code | `@`, `@`, double, `space` | 2.1.336: `@path`, `@"my notes.md"`; the pasted text keeps the list open, one space closes it; the same at the start | ends on `@README.md`: `sent`, file read, 1 turn (Haiku). Starts with `@"my notes.md"`, mode `command` (kept, `@` reserved): `sent`, the file read, the turn started; the rig replayed it, so the model call met a recording mismatch and no turn was spent |
| agy | `@`, `@`, null, `space` | 1.5.24: `@path`; a spaced name comes out bare, so it is not offered; list open after the paste, closed by one space; the same at the start | ends on `@README.md`: `sent`, 1 turn. Starts with `@docs/guide.md`, mode `command` (kept): `sent`, the sub folder file read, 1 turn |
| Codex | `""`, `@`, double, `space` | 0.174.0: a plain path, `"my notes.md"`; a pasted text ending on `@README.md`, `@READ` or `@src/`, and `@README.md` at the start, opens the list above the box, and one space in the same paste closes it with the text kept; a text ending on the plain path opens none. `@` is not reserved | ends on the plain path: `sent`, 1 turn. Ends on `@README.md`: `sent` with the space, the text kept, 1 turn |

All three versions are above their profile's range. Five model turns in all. Each receipt is `sent`, and each stored
line is the text the client sent, with no added space. pi, kiro and hermes get no block: nothing is recorded.

## What the Send Protocol does when it cannot read the box

Codex 0.174.0's box reads `unknown(no-match)` under its profile, and agy's open list reads `modal unreadable`. At S0,
`takesManualSend` opens the manual road on such a read (an idle turn, no draft), and `state.manual` is set. A send
on it is still probed: `looseLanding` finds the row where the probe character landed, with no frame. After the text
is written, S1 (`awaitTyped`) passes only when `typedOnLanding` reads the typed text, the end space included, on that
row of the bottom window, with the rows above only losing text and the rows under it held or blank. Otherwise it ends
`typed_not_submitted(mismatch)`, or `modal_cue` when a cue grew, and no submit key goes out. Only then `commit`
presses the submit key. S2 (`awaitSent`) reports `sent` only when `emptyBoxBack` reads the landing row as S0's empty
box again, with nothing below holding the text. Else it ends `typed_not_submitted` (the text still there) or
`unknown(no_evidence)`. So it never reports `sent` without reading the screen. On an unreadable screen it reads raw
rows, not a parsed box. A pane with no profile at all is the blind road, which does report `sent` with no read. A
pane with a mention block always has a profile.

## Consequences

- On Claude Code, Codex and agy panes the composer offers files. The block reaches every pane its profile matches,
  versions outside the range included. This record moves no range.
- The path is relative to the pane's own folder, and no field says otherwise yet.
- No rig case keeps the live sends yet. A case with a recording is a later step.
