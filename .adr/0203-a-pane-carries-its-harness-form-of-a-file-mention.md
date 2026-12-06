# 0203: A pane carries its harness's form of a file mention, offered only where a send that ends on one is proven

- **Status:** Accepted
- **Date:** 2026-12-02
- **Amended in scope by:** [ADR 0208](./0208-the-file-mention-is-a-contract-a-harness-joins-with-a-block-and-a-recorded-proof.md): the block is a contract a harness joins with recordings and a conformance row; Claude Code, Codex (a plain path: `lead: ""`, its list opened by `opens: "@"`) and agy have it.
- **Trail:** pull request 813 (@GGGODLIN, `@` file suggestions in the composer, issue 757), taken over for
  1.32 with the owner's decisions of the 1.32 set. Files: `web/src/lib/surface/profile.ts` (`mention`),
  `web/src/lib/surface/profiles/omp.json`, `bridge/mention.ts` (the pane field, the member read, the
  contract number), `bridge/surface/shadow.ts` (`mentionOf`), `bridge/server.ts` (`withSurface`, the
  config route, `cwdDir` on the pane Files listing), `bridge/changes-root.ts` (`cwdUnderRoot`),
  `bridge/surface/protocol.ts` (`withMentionEnd`, `mentionAsMessage`), `bridge/crew/*` (the hello number, the merge),
  `web/src/lib/file-suggest.ts`, `web/src/hooks/use-file-suggestions.ts`, `web/src/components/composer.tsx`,
  `web/src/components/agent-chat.tsx`. Tests: `web/src/lib/surface/profile.test.ts`, `bridge/mention.test.ts`,
  `bridge/changes-root.test.ts`, `bridge/files-view.test.ts`, `bridge/surface/protocol.mention-end.test.ts`,
  `web/src/lib/file-suggest.test.ts`, `web/src/components/composer-files.test.tsx`,
  `web/src/components/agent-chat.test.tsx`.

## Context

Pull request 813 lets a person type `@` in the message box and pick a file from the agent's folder. It wrote
`@path` for every harness and worked the folder out in the web app from the pane's `cwd`. Three things made
that unsafe as a general rule. Harnesses read a file reference in different forms (omp and Claude Code take
`@path`, Codex a plain path, hermes `@file:path`). A text that ends on a mention leaves the harness's own
file list open, and on Claude Code and Codex Enter then takes that list's highlight instead of sending, so
the send fails in a way the person does not see. And a second client would have to compute the folder again
from strings that differ by host (Windows drives, symlinks).

## Decision

1. **The form is profile data.** A profile may carry a `mention` block: `lead` (the sign), `quote`
   (`"double"` or `null`), `end` (`submit` or `space`) and a `note` that names the proof. No harness name in
   shared code. An absent block means the composer offers nothing on that pane.
2. **Only where the end case is proven.** `end: "submit"` is accepted only on a profile whose submit key
   ignores the harness's own list (`idle.volatile.below.popups.submitIgnores`), which the recordings prove
   for omp. `end: "space"` makes the Send Protocol type one space after a text that ends on a mention before
   Enter, which closes the list; the stored record keeps the text the client sent. No shipped profile uses
   `space` yet: Claude Code, Codex, pi, kiro and hermes get a block when a recording proves it.
   A text that STARTS with the lead, on a profile whose `reservedLeads` do not hold it, is a message: the
   Send Protocol runs a `command` request for it as a `send` (`mentionAsMessage`), because a client that
   cannot see the profile (the web app's `COMMAND_LEADS` holds `@` for every harness) marks it a command,
   and on omp the command key Enter would act on the open list. The stored record keeps the client's mode.
3. **The pane row carries the form.** `mention: {lead, quote}` on the pane wire, from `read` level up, never
   in the `see` view. A crew lead reads a member's field again and keeps only that shape.
4. **The bridge names the folder.** The pane Files listing carries `cwdDir`: the pane's folder as a path
   under the root, `""` at the root, `null` when outside. The string rule runs first and the disk decides a
   symlinked spelling. The web app no longer computes it.
5. **One folder per tap.** A folder chip drills in and keeps the strip open; there is no deep search.
6. **No name the send would change.** A name with a control byte is never offered, nor one with a quote, nor
   one with white space where the harness takes no quotes.
7. **One strip over the box.** It belongs to the token under the caret (`@`, `/`, `$`), and the suggested
   prompts of ADR 0200 stand down while it shows.
8. **A contract number.** `/api/config` publishes `mention: 1`, the crew hello carries it, and a lead caps a
   member's number at its own, the rule of `launchPlace`. A machine with no number writes neither field.

## Consequences

- A person on omp gets the strip; on every other harness nothing changes until a recording lands.
- A send that ends on a mention needs the browser leg as proof, because it touches the Send Protocol.
- A 1.31 crew member sends no `mention`, so its panes offer no files from a 1.32 lead.
- The Files listing is still device level; the strip asks nothing a device could not already read.
