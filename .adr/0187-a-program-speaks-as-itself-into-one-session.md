# 0187: A program speaks as itself into one session, and reads only its own replies

- **Status:** Accepted (2026-11-27), M109 spec 04 build 1 with the lead's decisions on its design note
- **Date:** 2026-11-27
- **Builds on:** [ADR 0184](./0184-named-client-tokens-with-a-level-one-rights-table-for-every-route.md) (the
  rights table gains the level `send`) and [ADR 0185](./0185-an-mcp-endpoint-that-is-a-face-of-the-rights-table.md)
  (the MCP endpoint gains two tools for that level).
- **Trail:** M109 spec 04 and its design note, the lead's decisions of 2026-11-27. Files:
  `bridge/walky/types.ts`, `address.ts`, `deliver.ts` (the sender kind `client`), `bridge/walky/client-box.ts`
  (the mailbox and the record), `bridge/walky/client-send.ts` (the operations), `bridge/walky/client-crew.ts`
  and `bridge/crew/forward.ts` (the crew route), `bridge/api/http-routes.ts` (the rows),
  `bridge/api/mcp-tools.ts` (`send_message`, `inbox`), `cli/token.ts`, `cli/api.ts`, `web/src/lib/walky.ts`,
  `web/src/components/walky-card.tsx`, `CREW_PROTOCOL.md` §21.

## Context

Owners want a script or an orchestrator to tell one agent session something and read the answer: "run the
tests", then "three fail". Before this, a program had two roads. A `read` token types nothing. An owner token
types, but as the person: its words are the person's turn, and an agent obeys them as its operator's. A
program's words must not carry the operator's weight, and the agent must see who wrote them.

The other road kept coming back: let the program use the owner token and trust it, or type the program's
text with the operator's header and a note. Both make a program's text the person's turn.

## Decision

1. **A sender kind of its own.** A `send` token's message is a WalkyTalky message of kind `client`, never
   `operator`. Its address is `<home>/client~<token id>`; `~` is outside every pane id. The header is built by
   the bridge from the token's stored name: `from client "<name>": a message from a program, not your
   operator.` The caller gives the body and an optional subject only, both cleaned, capped and with closers
   neutralised. No path for a `send` token writes the operator's form, the person's turn, `fromPhone` or the
   owner's `via`.
2. **The delivery is the agent's.** One session per message, through the same walky delivery an agent's
   message takes: nothing into a shell, a dialog or a running turn holds it, the session's off switch refuses
   it, the Send Protocol is unchanged. Stricter is allowed, never looser. The nudge where the walky socket
   runs; the inline form, at most 1,000 characters, where it does not.
3. **Replies only, into a mailbox keyed by the authenticated token.** The lead records each message (id,
   target pane, token id). A reply enters the token's mailbox only when that record matches; no agent can
   address a program first. The mailbox file is named by a hash of the token id, private, and deleted on
   revoke. A program reads only the box of the token it authenticated with.
4. **Rows of their own, before the device families.** `POST /api/pane/<session id>/message` and
   `GET /api/client/inbox` at level `send`. A `send` token is a `read` token plus these rows: no owner row, no
   device row. An owner token does not gain them: it writes as the person.
5. **Across the crew by the client path, version 2.** The lead counts the caps, keeps the record and sends
   `pane/<id>/message` on the client path to a member at version 2; an older member is refused
   `send.member_too_old` before any dial. A client's message never crosses the walky seam. The reply comes back
   as an agent's message on the seam.
6. **Taken back when the token stops.** A held message is taken back at its next check after `token off`, a
   revoke or the expiry, also on a member, where the lead tells it once.

## Consequences

- A program can drive an agent without speaking as its operator, and the agent's skill reads the mark.
- The phone learns the kind: a program's message is its own card, "From a program: <name>", never the person's
  turn and never an agent's logo. An older phone shows the kind as "operator" in the Messages sheet only.
- The mailbox lives on the lead. A lead restart forgets which messages wait on members; those still end at the
  hold's end.
- Asks from a program are build 2 and need their own record.
- Revisit when a program needs more than one session per message, or a scope.

## Rejected

- **The owner token for programs.** Its words are the person's turn.
- **The operator's header with a note.** The header is what an agent weighs; a note does not change it.
- **A mailbox keyed by a name the caller sends.** Any caller could read another program's replies.
- **A client's message on the walky seam.** A member could then claim to speak for a client.
