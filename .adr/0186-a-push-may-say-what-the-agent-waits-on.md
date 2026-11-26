# 0186: A push says what the agent waits on, masked, and only its words change

- **Status:** Accepted (2026-11-26), with the owner's three decisions on PR 791: on by default, a
  switch in Settings, and a push contract in which the words change only the title and the body.
- **Date:** 2026-11-14 (proposed in PR 791), 2026-11-26 (accepted)
- **Builds on:** [ADR 0146](./0146-a-durable-agent-is-a-session-with-no-screen-that-acts-by-id.md), rule 8. It widens to a
  terminal pane what that rule already allows a durable program: its own words in front of the
  generic push, 60 and 120 characters, cleaned again.
- **Trail:** `bridge/waiting-words.ts` (`wordsPart`) · `bridge/push-words-mask.ts` ·
  `bridge/push-parts.ts` · `bridge/notifications.ts` (`said`, `wordsFor`, `titleOf`, `bodyOf`,
  `routeOf`) · `bridge/notify-prefs.ts` (`words`) · `bridge/index.ts` · `bridge/config-schema.ts`
  (`push_words`) · `web/src/lib/push-decision.ts` (`pushWordsOf`, `pushRouteOf`, `pushPicturesOf`) ·
  `web/src/components/notify-prefs-control.tsx` · `bridge/push-words-web-contract.test.ts` ·
  `docs/voice-and-push.md` · `docs/security.md`

## Context

A push for a pane that needs you says "claude needs you" and where the pane sits. On a phone in a
pocket that is the least it can say: the operator has to open Collie to learn whether the agent wants
a yes to `git push`, an answer to a question, or a look at a plan, and a machine running several
agents sends several pushes that read the same.

The words exist. A Claude Code permission dialog is about a tool call the agent wrote to its session
log before it stopped, with Claude's own one-line description of a command, and an AskUserQuestion
call holds its question and options. The journal (`bridge/journal/`) already parses both into a
`ToolCall`, and the push path already knows how to carry a program's own words: a durable ask may set
a title and a line, which follow the pane's push name (ADR 0146).

They were kept off the push by rule: a call's words are the agent's, so they can hold a path, a
command line or a secret, and a push shows on a lock screen and crosses a third-party push service.
PR 791 proposed them behind a host setting that is off by default. The owner decided on 2026-11-26 that
the words are worth more on the lock screen than the plain push, provided a secret is masked first and a
person can turn them off from the phone.

## Decision

**A push for a blocked pane says what the agent waits on, in the agent's words, masked.**

1. **On by default, with two ways off.** The notify-prefs field `words` (Settings → Notifications,
   "Show what the agent needs", under "One notification per agent") is read live when an alert fires.
   `[bridge] push_words` / `COLLIE_PUSH_WORDS` (default on, read at start) turns the words off for the
   whole bridge. Words go out only when both are on: an off anywhere is off. While the switch is off,
   no journal is read for words.
2. **The words are the open call's, and only the agent's.** On each poll, a pane that is `blocked`
   and names its session has the tail of its journal read (64 KB, gated by a stat), and the newest
   call without a result in the agent's newest turn is worded: a question's text and its options, a
   command's description and the command (the command alone when it has no description), or the
   tool's name and the journal's one-line gist of its input. Nothing of Collie's own is added, so
   there is nothing to translate, and the title carries no code (ADR 0074).
3. **Cleaned, masked, then cut, in that order** (`wordsPart`). Escape sequences out and every run of
   whitespace one space; control, direction and invisible characters out; every secret shape masked
   on the whole text; then the ask's caps, a title of 60 characters after the pane's push name and a
   line of 120 as the body. The mask (`push-words-mask.ts`) is `redact.ts` plus the shapes it leaves
   alone for the mirror: a value after a key, token, secret, password, auth or credential flag or
   variable, an `Authorization`, `Cookie` or `X-…` key header, a URL's user and password, `-u
   user:pass`, and a long high-entropy run. It runs always, not only under `COLLIE_REDACT`; with that
   on, `Push.send` masks the push again. A masked run shows as four dots, whatever its length.
4. **The words change the title and the body, and nothing else.** A herd push is built from three
   parts, each by one builder (`push-parts.ts`): words (`titleOf`, `bodyOf`, the only readers of
   `said` and `askText`), the route (`routeOf` and the sink: slot, topic, pane, session, host, buzz,
   icon count), and the pictures, which never ride in the payload: the service worker draws them from
   the route's pane and host alone (`pushPicturesOf`, `pictureKeyOf`). `assemblePushMessage` is the one
   place a herd payload is put together. A contract test pins, for every kind of herd push, that the
   route and the pictures are the same with words on and off.
5. **Read off the push's path.** The coordinator asks for the words when its alert fires, after the
   debounce. The poll has read the journal by then; a read that failed or found nothing leaves the
   push generic, and none of it can delay or stop a push.
6. **Only into the payload.** The words never go to a log line, the event bus, a receipt, the audit
   log, a trouble row or the install ping. The status record's `msg` and `title` (ADR 0182) and an
   agent session id never reach a payload; the contract test pins both.
7. **Local panes only.** A crew member's panes are pushed by the lead from the swept snapshot, which
   carries no journal, so they keep the generic push. A peer instance reads no words for its own
   panes, since the lead pushes for them.

## Consequences

- By default a command line or a file path can show on the lock screen and pass through the browser's
  push service. The mask takes the secret shapes out; a path stays. The switch is the way back to the
  plain push.
- The mask over-matches on purpose (a word such as `keyboard` names a key; a git sha looks random), so
  a push can show `••••` where nothing secret was. One line on a lock screen can afford that; the
  mirror could not, which is why this mask is not `redact.ts`.
- A durable ask is unchanged: it keeps its own words or the generic "Permission needed in" title.
- The journal is read a little more often while a pane waits, bounded by the stat gate and the tail.
- The wording is harness-neutral (it keys on the `ToolCall` shape), and is tested on Claude Code logs.

**What would justify revisiting:** a member sending its panes' words over the crew link, which is a
wire decision (CREW_PROTOCOL.md) and not taken here; or a per-device choice, which would need the
push to be rendered per device rather than once.
