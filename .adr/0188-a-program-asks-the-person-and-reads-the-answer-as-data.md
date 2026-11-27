# 0188: A program asks the person through Asks and reads the answer as data, never typed

- **Status:** Accepted (2026-11-27), M109 spec 04 build 2 with the lead's decisions on its design note
- **Date:** 2026-11-27
- **Builds on:** [ADR 0187](./0187-a-program-speaks-as-itself-into-one-session.md) (the level `send`, the sender
  kind `client` and the token's mailbox) and [ADR 0185](./0185-an-mcp-endpoint-that-is-a-face-of-the-rights-table.md)
  (the MCP endpoint gains `ask_operator`).
- **Trail:** M109 spec 04 build 2. Files: `bridge/hill/service.ts` (`postClient`, `clientLook`, `clientWithdraw`,
  `answerProgram`, the sweep's `clientEnds`), `bridge/hill/parse.ts` (`readClientFrom`), `bridge/hill/client-ask.ts`
  (the operations), `bridge/walky/client-box.ts` (the answer items), `bridge/walky/client-send.ts`
  (`sendBySession`), `bridge/api/http-routes.ts` (the rows), `bridge/api/mcp-tools.ts` (`ask_operator`,
  `frameAnswer`), `cli/api.ts`, `web/src/lib/hill/asks.ts`, `web/src/components/asks-board.tsx`.

## Context

A program with a `send` token can tell a session something. It also needs to ask the person a plain question,
"deploy the nightly build?", and act on the answer. Asks already holds questions with options for agents and
tricks. Two harms must never happen: an answer typed into a pane because a program asked, and a program's ask
or its answer reaching a conversation or a client other than the one that asked.

## Decision

1. **A sender kind of its own in the Hill store, `client`.** The asker is the authenticated token: its id
   (`clientId`, stored, never served to the phone) and its stored name (the label). No body field names it. The
   key is `client:<token id>`; the client's request id maps to a Hill request id by a hash of the token id and
   that id, so two tokens cannot meet on one id.
2. **No pane, no session, no typing.** A client's ask has no target, no `about` and no `replyTo`, so every path
   that closes or re-addresses an ask by its pane or session skips it. Its answer is written as a receipt with
   delivery `none` and goes to the token's mailbox and its status; `answerProgram` never sends. The reminder
   hook lists only agent asks. Nothing under `bridge/api/` imports typing code, as before.
3. **Plain only.** A question, up to 240 characters of details, 2 to 5 options with an optional `does`. No body,
   file, link, picture or view; a request that names one is refused `ask.not_plain`.
4. **Its own asks only.** A token reads, waits on and withdraws only its own asks. Another token's ask id
   answers `ask.unknown`, as an unknown id does.
5. **A `send` token never answers.** `POST /api/hill/answers` and every ask-answer row stay device rows. The
   new rows are `POST /api/client/ask` (`ask.post`), `GET /api/client/ask/<id>` (`ask.status`) and
   `DELETE /api/client/ask/<id>` (`ask.withdraw`), at level `send`.
6. **Caps and closes.** At most 5 open asks and 10 posts an hour per token; a replay posts once. An ask expires
   after its hours (1 to 168, default 24) with the existing reason. The sweep withdraws a client's open asks
   when Asks is off ("Asks was turned off") and when the token stops working ("the program's token stopped
   working"); an open status wait ends then. The lead holds them; a peer or a deposed lead refuses, and they are
   not carried to a deputy.
7. **The answer is untrusted on the way back.** In MCP it is quoted between `[collie-quote <nonce>
   from=operator]` marks with a fresh nonce, after a fixed sentence, and capped at 4,000 characters. It is in no
   console line, event, audit line, trouble row, ping or push. The audit line of a post holds counts only.
8. **The phone says a program asks.** A program's asks stand in their own group, **Programs**, after every agent
   session, with the caption "A program asks: <name>". An older phone drops the unknown kind.
9. **`send_message` by the session id alone.** The session id names its machine; the lead sends to a known crew
   member by it and refuses an id of no known machine (`send.unknown_machine`). The MCP tool takes no `host`.

## Consequences

- A program can ask the person and act on the answer with no agent in between.
- No ask push: ADR 0179's addendum removed every ask and card notification, and a program's ask follows it.
- A program's ask shows some of the agent's wording on its answer sheets ("What the agent gets"). Its own words
  need the owner's look first.
- Revisit when a program needs a background, files, or a push.

## Rejected

- **Typing the answer into a session the program names.** It is the first harm.
- **The asker named in the body.** Any caller could read or withdraw another program's ask.
- **A program's ask under Other cards.** It would read as Collie's own card.
