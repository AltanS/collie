# 0192: Speech uses no other vendor's login: the Codex transcription provider is removed

- **Status:** Accepted
- **Date:** 2026-11-30
- **Supersedes:** [ADR 0097](./0097-codex-speech-can-be-chosen-from-settings.md), whole: the Settings
  switch to Codex and its consent sheet.
- **Supersedes in part:** [ADR 0029](./0029-speech-to-text-is-a-provider-seam-collie-owns.md), its
  `codex` provider (the borrowed token, the consent, the honest-first probe and the recorded wire
  identity). The provider seam, setup as a CLI act, `openai-compatible` and `local-cli` stand.
- **Amends in scope:** [ADR 0096](./0096-speech-can-stay-on-the-phone.md): the switch on Host speech
  is between Whistle and Off, and Whistle is the provider `collie stt setup` offers first.
- **Trail:** the owner's order of 2026-11-30, for the Stable 1.31 line. Files: `bridge/stt/config.ts`
  (`REMOVED_STT_PROVIDER`, `REMOVED_STT_PROVIDER_WARNING`), `bridge/stt/host-http.ts` (`PUT
  /api/stt/host` answers `stt.codex_removed`), `cli/stt.ts` (`setup`), `cli/stt-whistle.ts`
  (`removedProviderFindings`, the doctor row), `bridge/stt/no-borrowed-login.test.ts` (the guard).

## Context

ADR 0029 took in a `codex` provider: Collie asked the operator's `codex` binary for a short-lived
ChatGPT token and sent each recording to `chatgpt.com`'s private transcription path with it. 0029
made that acceptable with a consent step and an identity probe; 0097 let a write device turn it on
from Settings. The rule that stands above both is Collie's own: it never opens, reads, copies, moves
or writes a login file or a token, and it does not use another vendor's login. Asking another
program for its token, to spend the operator's subscription on an endpoint no vendor published for
this, is that use, whatever the consent says. Whistle (0096) now does the same job on the host with
no account at all.

## Decision

1. **The provider is gone.** Its request code, the token broker, the sign-in check, the consent, the
   probe, `codex_bin` and `stt_wire_identity` are deleted. Nothing in `bridge/` or `cli/` names the
   private endpoint; a test holds that.
2. **A setting that still names `codex` is off.** The resolve answers "not configured" with one
   sentence that names the way forward (`collie stt setup`, which offers Whistle). No audio is sent,
   and nothing falls back to another service on the operator's behalf: a leftover endpoint or key in
   the same file is not read. The bridge logs the sentence once per change, `collie stt status` and
   `collie doctor` (`stt.provider-removed`) print it, and Settings shows it as the host's reason.
3. **The app's choices are Whistle and Off.** `PUT /api/stt/host` refuses `codex` with 400
   `stt.codex_removed` and writes nothing. A file that names `codex` may be replaced from Settings
   or by `collie stt whistle --host` without a question, because it runs nothing.
4. **Whistle is the default where a default is chosen.** `collie stt setup` lists it first and takes
   it on an empty answer; it then runs `collie stt whistle --host`. An update downloads and turns on
   nothing: a host with no speech settings stays off.

## What we tried before

- The `codex` provider with a typed consent and an honest-first probe (0029), then the same choice
  from Settings behind a tap on "I accept" (0097, now a stub). Both asked for consent to something
  Collie should not do at all.

## Consequences

- A host that used Codex for speech has speech off after the update until its operator chooses
  again. The changelog, `stt status`, `doctor` and Settings each say how.
- The old error codes (`stt.consent_required`, `stt.codex_*`) and the status fields `identity` and
  `codexBin` leave the wire; `switchable` carries `whistle` and `off`.
- With [ADR 0191](./0191-collie-reads-no-login-token-account-windows-come-from-what-the-agent-states.md),
  which took the login road out of the account windows, Collie reads no login token anywhere, with no
  exception.
