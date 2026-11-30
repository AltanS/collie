# 0191: Collie reads no login token; account windows come from what the agent states

- **Status:** Accepted (2026-11-30)
- **Date:** 2026-11-30
- **Supersedes:** [ADR 0118](./0118-account-windows-come-from-the-vendors-usage-endpoint-with-the-operators-own-login.md)
- **Supersedes in part:** [ADR 0149](./0149-usage-figures-are-what-the-agent-states-and-the-account-is-asked-with-its-own-login.md),
  rules 6 and 7, the login half of rules 8, 10 and 12, and its "Consequences" on the vendor's objection.
- **Trail:** 0118 (2026-10-24) and 0149 rule 6 argued for the login road: the windows must show without a
  statusLine, and the read is the one the harness makes, from the same file. The owner's order of
  2026-11-30, for the Stable 1.31.0 line, closed it: a Claude login used by a third-party program is what
  Anthropic's terms forbid, and the rule is the same for every vendor. Files: `bridge/account-windows.ts`,
  `bridge/account-windows-setting.ts`, `bridge/usage.ts`, `cli/doctor.ts`, `bridge/index.ts`,
  `bridge/account-windows-statusline.test.ts` (the guard), `docs/security.md`, `docs/configure.md`.

## Context

0118 opened a road that 0115 had declined: read the login Claude Code keeps on this machine
(`~/.claude/.credentials.json`, the macOS Keychain) and call Anthropic's undocumented usage endpoint with
its access token. OpenCode Go and Grok followed, reading their CLIs' login stores. 0149 kept the road and
recorded the risk: "A vendor may object to a third-party program reading the login." That objection is
now the rule. Anthropic's terms forbid a third-party program from using a Claude login, and Collie's own
rule for profiles (0141) already said the bridge opens no login file.

Claude Code states the same windows to the statusLine command on every answer: `rate_limits.five_hour`
and `rate_limits.seven_day`, each `used_percentage` and `resets_at` in epoch seconds, for a Pro, Max or
Ultra account after the first answer (its public statusLine docs). The wrapped statusLine of 0149 rule 4
already writes them into the session's usage file (`usageFromStatusLine`, `cli/statusline.ts`), and 0149
rule 9 already draws them when the account road has no reading.

## Decision

1. **Collie reads no login.** No code of the bridge or the CLI opens, reads, copies, moves or writes the
   login file, the Keychain item or the token of another program, and none calls a vendor's account
   endpoint with one. A new source that needs a login is refused, not reviewed.
2. **Account windows are what the agent states.** Claude's come only from the wrapped statusLine's usage
   files. With no wrapped statusLine, or a document with no `rate_limits`, Claude has no windows reading,
   and the dots show the "no reading" state they already have. Collie adds no statusLine where there is
   none (0149 rule 4 stands).
3. **Codex stays as it is.** Its windows come from its own session files, with no login and no request.
4. **OpenCode Go and Grok are removed.** Their only road read a login. In `COLLIE_ACCOUNT_WINDOWS` the ids
   `opencode`, `opencode-go` and `grok` are ignored with one warning in the bridge log and the doctor row
   that names them as removed. `all` means `claude` and `codex`.
5. **The setting governs only the sources that remain.** `codex` turns the session-file read on or off.
   Claude's statusLine windows cost no login read and no network call, so they show whatever the
   setting says, `0` included. `claude` in a list is accepted, draws no warning and changes nothing.
   The default stays `claude` and `codex`.

## Today in the code

- Rule 1: the guard in `bridge/account-windows-statusline.test.ts` scans every non-test file under
  `bridge/` and `cli/` for the usage endpoint, the login file names, the Keychain command and the removed
  hosts.
- Rule 2: `UsageTracker.get` and `newestLimits` (`bridge/usage.ts`), unchanged; `usageFromStatusLine`
  (`cli/statusline.ts`). The source table in `bridge/account-windows.ts` has no Claude row.
- Rule 3: `codexAccountSource`, `AccountWindows` (`bridge/account-windows.ts`), with the cadence of 0149
  rule 8.
- Rules 4 and 5: `ACCOUNT_WINDOWS_REMOVED` and `accountWindowsProblem`
  (`bridge/account-windows-setting.ts`); `defaultAccountSources` builds only `codex`, and
  `UsageTracker.get` draws a statusLine window without asking the setting.

## Consequences

- A Claude session without a statusLine shows no windows. This is the case 0118 was written for; the cost
  is accepted. An operator who wants them adds a statusLine and runs `collie hooks install claude`.
- The statusLine reports the windows only while a session answers, so an idle account's windows age. The
  last-seen store (`bridge/usage-seen.ts`) still shows the last reading with its age.
- OpenCode Go and Grok show no windows until their CLI states them somewhere Collie may read without a
  login.
- Revisit only if a vendor documents an endpoint that a third-party program may call with a key the
  operator gives Collie for that purpose, and then as a new record.

## What we tried before

- 0115 (2026-10-23): the wrapper as the only source, the login road declined.
- 0118 (2026-10-24) and 0149 rule 6 (2026-11-16): the login road for Claude, Codex's files, OpenCode Go and
  Grok behind the setting. Removed on 2026-11-30.
