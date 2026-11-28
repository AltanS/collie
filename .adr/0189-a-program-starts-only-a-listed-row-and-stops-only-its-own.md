# 0189: A program starts only a listed row, and stops only a session it started

- **Status:** Accepted (2026-11-28), M109 spec 05 build 1, experimental
- **Date:** 2026-11-28
- **Builds on:** [ADR 0184](./0184-named-client-tokens-with-a-level-one-rights-table-for-every-route.md) (the
  rights table gains the level `control`), [ADR 0185](./0185-an-mcp-endpoint-that-is-a-face-of-the-rights-table.md)
  (three tools for that level) and [ADR 0187](./0187-a-program-speaks-as-itself-into-one-session.md) (a
  `control` token is a `send` token plus these rows).
- **Trail:** M109 spec 05, signed off in a review of 2026-11-28. Files: `bridge/client-control.ts` (the
  operations), `bridge/server.ts` (`clientLaunch`, `clientClose`, the three routes, `clientGuard`),
  `bridge/api/http-routes.ts` (the rows), `bridge/api/mcp-tools.ts` (`list_launchers`, `start_session`,
  `stop_session`), `bridge/client-tokens.ts`, `cli/token.ts`.

## Context

An orchestrator agent wants to start the sessions it hands work to, and to stop them again when the work is
done. Before this, only a paired phone and the owner's client could start a session, and both act as the
person. The launch route takes much more than a row: a one-off line, a shell, an agent by id, a sign-in, an
account, a pane to open beside, a lead row, a starter. A program given any of these could run a line the
operator never wrote, or start under an account it should not hold.

## Decision

1. **No new switch.** A `control` token exists only when a person mints one in a shell, where the pane refusal
   of `collie token` holds; `collie token off` refuses every token. The wire and the docs say "experimental".
2. **Only a row of `launchers.toml`, by its exact command.** `POST /api/client/session` takes `{command, cwd?}`
   and refuses every other field. The route builds the launch body itself, `{command, cwd, requestId}`, and
   hands `launch()` the rows of `launchers.toml` alone, with no harness list, account, switch or state folder:
   no other kind of start can run. The folder takes the phone's rule; a row's pinned folder wins.
3. **The request id is the token's own.** It is derived from the token id and a fresh random value, never sent
   by the caller, so a known id can never answer another caller's launch. A start that the receipt store
   answers as `replayed` records nothing and hands out no pane id.
4. **Only its own sessions, in memory.** A start that made a pane records token id to full session id. A stop
   of any other id is `404`, the answer of an unknown id; the stop closes the pane through the close path, no
   key and no signal. The record goes on the stop, when the token stops working, and on a restart.
5. **A cap.** 6 starts per token per 10 minutes, counted when a start ran or may have; a refusal costs nothing.
6. **The token is the actor.** `token:<name>` on the audit lines and the answers; no command line or folder in
   the audit.
7. **This machine only in build 1.** `?host=` is `400 control.no_host`.

## Consequences

- A program can run the operator's own rows and clean up after itself, and nothing more.
- After a bridge restart a program cannot stop what it started; the person closes those panes.
- A pane id that the multiplexer reuses inside the 30 second grace of the instance tokens can be hit by an old
  session id (`bridge/api/ids.ts`); the docs say so.
- Revisit for the crew form: the close path takes a bare pane id, so a stop on a member needs a member route
  and a new client path version.

## Rejected

- **A free command line from a token.** It would make a token a remote shell, whatever its level.
- **The phone's launch route for a token.** It takes a run, a sign-in, an account and a pane, each a door.
- **A stop of any session.** A program could end the person's own work; it stops what it started.
- **A caller's request id.** A caller who knew a phone's id would get that phone's pane.
- **Ownership on disk.** In memory is the safe side: a restart forgets, and a stale record can never reach a
  pane that now holds another session.
