# 0195: A doctor error blocks an update only when its line marks it

- **Status:** Accepted
- **Date:** 2026-12-02
- **Amends:** [ADR 0143](./0143-how-an-install-updates-and-what-a-release-offers-it.md), rule 11's
  enforcement line for `doctorCheck`. The rest of 0143 stands.
- **Trail:** PR #873 by @GGGODLIN (a Claude pane with no session file turned the preflight red and
  kept the Update button off). Files: `cli/finding.ts` (`blocksUpdate`, `blockingUpdate`),
  `cli/update-check.ts` (`doctorCheck`), the marked lines in `cli/doctor.ts`, `cli/setup-findings.ts`
  and `cli/durable-findings.ts`, and the tests `cli/doctor-update-stamps.test.ts`,
  `cli/doctor-blocks-update.test.ts`, `cli/update-check.test.ts`, `cli/crew-update.test.ts`.

## Context

Until 1.31, every local `collie doctor` error made the update preflight red, except a
`sends-<harness>` row. Most doctor errors are a health report: a pane whose session cannot be found,
a missing web build, a durable agent that does not answer. An update neither needs them fixed nor
makes them worse, and some it cures (the update builds `web/dist` itself). Yet each one kept the
phone's Update button off and stopped `collie crew update` and a member's follow, for as long as it
stood. On 2026-11-27 one Claude pane started on its own config folder did exactly that.

The other road, a list of the check ids that do not block, fails twice. One id can mean both: `bind`
on a peer is a lead that has not dialled in yet, and `bind` on a solo instance is a bridge that will
not start. And a new check would land red by default, which brings the same complaint back with each
new row.

## Decision

1. **The line that knows marks it.** A doctor branch marks its error `blocksUpdate` (with
   `blockingUpdate(...)`) only when one of three things is true: the restart is refused, the new
   bridge and the rollback both exit at boot, or no version is left to roll back to.
2. **The marked lines today:** `versions` (both cases), `update-source`, `bind` on a solo instance,
   `mux` when it is undecided or names an unknown multiplexer, `sources` when it cannot be read or an
   entry takes the primary session's name, and `store-drift` on a packaged install.
3. **`doctorCheck` is red only on a local error that carries the mark.** Every other error is amber
   and named by check id, never by its detail. A crew error stays amber even when marked (0143 rule
   11 on crew faults is unchanged).
4. **An unmarked error is amber, and no error is unmarked by accident.**
   `cli/doctor-update-stamps.test.ts` reads every module that builds an error finding. Each `bad(`
   site is either wrapped in `blockingUpdate(` or listed in the test with the reason it does not
   block. A new error branch fails that test until its author picks one.
5. **A slip in the config never starts an update, on any road.** The `config` check is not a doctor
   finding and this rule does not touch it: the shell `collie update` stops when the config does not
   load, `collie update --check --json` prints one red `config` check, the phone's start refuses it
   with 412 `update.preflight_red`, the rollback with 409, `collie crew update` stops on it, and a
   member's follow refuses with its own sentence.
6. **The rule lives in the CLI of the machine that runs the check.** The wire shape of a preflight
   check does not change, and no capability is added. A 1.31 bridge or member keeps the stricter rule,
   which is the safe side; a lead reads only a member's verdict.

## Consequences

- The Update button stays on for a health report. Fewer installs see the refusal, and the ones that
  do see only the errors an update cannot get past.
- The cost is a fail-open default for a mistake in the list: an error that does stop the bridge at
  boot, listed as not blocking, lets an update start. A staged install rolls back after the health
  wait. An in-place checkout does not roll back on its own (0143 rule 2): the run is recorded as stuck
  and needs `collie update --to-tag v<from> --downgrade` by hand. The test makes that a choice someone
  wrote down, with a reason, and not a silent default.
- The errors that do not block reach a client only inside the doctor check's reason sentence. A second
  client that wants to list them would need a field such as `errors: [{check, blocks}]` on that check.
  It is not added now; add it when a client shows the preflight.
- `docs/upgrading.md` lists the blocking errors in prose and must move with the marks.
- Revisit when a doctor error is found that stops boot but is listed as not blocking, or when a
  second client needs the split as data.
