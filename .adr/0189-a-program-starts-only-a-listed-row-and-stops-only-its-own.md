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

## Addendum (2026-11-28): the counsel round

Added after a counsel review of build 1. The decided text above stays; these points tighten it.

- **The stop resolves strictly (point 4).** A record keeps the pane the start made: multiplexer session, pane id
  and instance token. A stop closes only when that pane is in the live pane list now and holds exactly that
  instance; anything else answers `404` and drops the record. The 30 second grace of `bridge/api/ids.ts` no longer
  holds for a stop: each sweep, and each poll of the session's engine, drops a record as soon as its pane is not in
  the live list. What is left is a close and a reuse of the same pane id between two polls (about 1.5 seconds),
  which Collie cannot see. A record no poll has seen yet waits up to 30 seconds for one.
- **A revoke during a start (point 4).** After the launch returns, the token is checked again. A token that stopped
  working meanwhile owns nothing: the start answers `403 control.token_gone`, the pane stays for the person, and
  the audit line says so.
- **Live caps (point 5).** Besides the start cap, at most 5 live token-started sessions per token and 10 across all
  tokens, counted from the records after a sweep plus the starts still running; above either `429`
  (`control.live_limit`, `control.live_limit_total`). A stop frees a live slot and never refills the start budget.
- **The audit (point 6).** A start's line adds the row's label (never its command) and whether its pinned folder
  was used. A refused start (a bad body, no such row, the folder rule, a cap) and a refused stop (`404`) write a
  line too, with ids and a code only: no folder, no command, no body text. A folder that starts with `-` is
  refused (`control.bad_folder`); the folder reaches the multiplexer as its own argument, never as a typed `cd`.

## Addendum (2026-11-28): only rows the operator marks

Decided by the owner after the counsel round. It narrows point 2; the decided text above stays.

- **A row reaches a token only with `token = true`** in `launchers.toml` (default false; any other value drops
  the row with a warning, as every bad field does). `GET /api/client/launchers` and `list_launchers` list marked
  rows only. A start of an unmarked row answers exactly as a command that is no row (the same code and body), so a
  token learns nothing of it. The launch behind a token's start is handed the marked rows only.
- **A marked row with a pinned folder starts only there.** A `cwd` that differs is `400 control.fixed_folder`. A
  marked row with no pinned folder keeps the phone's folder rule, and a folder that starts with `-` is refused.
- **The phone's launches are unchanged** by the mark.
- The mint warning for `control` says so: "A control token can start the launchers.toml rows you mark with token =
  true, and stop the sessions it started. A row with a fixed folder starts only there; a row without one starts in
  any folder. A level is not a wall between programs of the same user: give this token only to a program you
  trust. Turn every token off with: collie token off"
