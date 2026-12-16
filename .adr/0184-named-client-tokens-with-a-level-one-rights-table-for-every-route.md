# 0184: Named client tokens with a level; one rights table for every route

- **Status:** Accepted (2026-11-26), M109 spec 01 with the owner's decisions on its design note
- **Date:** 2026-11-26
- **Amends in scope:** [ADR 0086](./0086-reads-need-the-pairing-token.md): every `/api/*` route still needs a
  bearer, but a client token is a second kind of bearer, and it reaches only the routes of its level.
- **Trail:** M109 spec 01 (2026-11-26) and its design note. The note turned down the spec's first road,
  fields for a level and a kind in `paired-devices.json`, and weighed the local door
  ([ADR 0181](./0181-a-local-door-for-programs-of-the-same-user.md)) as the other road. Counsel of
  2026-11-26. Files: `bridge/client-tokens.ts` (`ClientTokenStore`, `findClient`), `bridge/api/http-routes.ts`
  (`HTTP_ROUTES`, `clientMay`), `bridge/server.ts` (`guard`, `clientGuard`, `apiFrontGate`, `badBearer`),
  `bridge/client-mark.ts`, `bridge/audit.ts` (`via: "token"`), `cli/token.ts`, `docs/tokens.md`. Events over HTTP
  (M109 spec 02): `bridge/api/http-events.ts`, `cli/api.ts`, `scripts/api-reference.ts`, `docs/api.md`.

## Context

Owners want their own programs on Collie's web port: an agent that watches the other sessions, a terminal client, a
script that waits for "done". Until now the only bearer was a paired device's token, and it holds full rights. A
program that only reads had to hold a phone's power, and the audit log could not tell it from the phone.

The spec first put a level and a kind on the device records. The phone registry's reading rule (`coerceRegistry`) drops
every field it does not know. An older build, a rollback or the deputy's copy would read a `see` token as a device with
full rights. So the level cannot live in that file.

The local door (0181) reaches programs on the same machine only, and its check is the pane guard. A program on another machine, behind the owner's front door, needs a bearer.

The routes had no one list of what each needs. Each guard named a level in its own place, and a new route could land with none.

## Decision

1. **A separate token file, written only by the CLI.** `client-tokens.json` in the state folder holds each token's
   id, name, level, creation time, expiry and the SHA-256 hash of its secret. Only `collie token` writes it. The
   bridge writes the time of last use to `client-tokens-seen.json`, so a stamp can never undo a revoke. The phone
   registry does not change. A token reads `ct_<8 base32 id>_<43 base64url secret>`; the id finds the entry and the
   secret is compared in constant time.
2. **Two levels in this build.** `see` lists the sessions with the snapshot and config views that hold no screen or
   message text (the same views the local key gets). `read` adds the screens, the chat, the scrollback, the pins,
   pictures, a durable agent's conversations and the send receipts. `send` and `control` came later (M109 specs 04
   and 05; ADR 0189). The default expiry is 90 days; `--expires never` is allowed. An expired token answers as an unknown one.
3. **One rights table for every route.** `HTTP_ROUTES` names each `/api/*` route with the level it needs, `see`, `read`
   or `device`, and the reason. A test fails when a route in `server.ts` has no row. The front gate refuses a client
   token on every route its level does not reach, before the route runs. A client token never reaches pairing, devices,
   tokens, updates, writes, uploads, push, the Hill, WalkyTalky, the Files and Changes views or the crew's own routes.
4. **The origin rule.** Only a valid client token skips "origin required". A request that sends an `Origin` must still
   send Collie's own. The open routes do not change.
5. **Bad bearers are slowed, good ones never.** Ten unknown bearers in a minute from one source give `429` with
   `retry-after`, with one audit line per burst. A valid bearer always passes.
6. **A person's act.** `mint`, `list`, `revoke`, `off` and `on` refuse in a pane that is not a proven shell
   (`paneNotProvenShell`), and write an audit line. `collie token off` refuses every client token at the next request; paired phones keep working.
7. **The audit names the client.** Each request of a token stamps `via: "token"` with its name and id.
8. **Crew.** A forward to a member carries `X-Crew-Device: token:<name>`. Only the declared client reads are forwarded.
   A client write is never forwarded to a member whose header gate is off; a test stub that fails by design holds that line until `send` exists.

The mint output says, word for word: "Any program that runs as you can read a file that holds this
token. A level limits mistakes and outside clients, not a program on this machine."

## Events over HTTP (M109 spec 02)

`GET /api/events?after=<cursor>&wait=<seconds>` is a row of the table at level `see`, op `events`. It is not a
second implementation of the wait: the route builds the operation table's own `events` row over the same bus
and runs it, so the cursor, the event shapes, the 25 second ceiling and the `gap` and `reset` markers are the
plugin socket's. The route adds only the caller's side. At most four waits are open per token and the fifth
answers `429`. A token that is revoked, switched off or expired while a wait is open ends it within two
seconds: a one second tick asks the store again, and the wait answers `403`. `?host=` is refused, because
events are per machine in this build. An event holds ids and states and never text, and a test holds every
event type's wire fields to an allowlist, so a later event with a text field fails there first. The route is
the one client row that is on neither the local key's list nor the door's read rows; a test names it. A paired
device reads it through the read gate; the local key and the door do not reach it.

Every answer to a client token carries `Collie-Api: experimental; v=1`, read before the request runs, so the
answer that ends a revoked token's wait carries it too. A device's, the local key's and an unknown bearer's
answers do not, and no body changes. `v` moves when a shape breaks.

`collie api` is a client of this port. The token comes from `COLLIE_API_TOKEN` or `--token-file`, never from a
flag, because a flag shows in the process list. `docs/api.md` is generated from the client rows of the table
(`scripts/api-reference.ts`), and a test fails when the page and the table differ.

## The owner's client (M109 spec 04a)

The owner's own client gets a token, not more door rows: a record with `owner: true` (`collie token mint <name>
--owner`, stored at `read`). 18 `device` rows gain `owner?: true`: the door's write rows, the start (launchers,
folders, launch), the close and the stop (pane close, tab close, abort) and a pane's Files reads. An owner token
reaches the client rows at `read` and those rows, nothing else, also no `send` or `control` row added later.
`guard` passes it at `write` and `device-read` only there, on the routed path, and never asks the header-device
gate: the token is the credential. Its send is the owner's own turn (ADR 0181 §6), recorded with `via: "token"`
and `{kind: "owner", name, id, claims}`; an answer keeps the route's checks. `bridge/owner-client.ts` holds its
write rules: local only (withdrawn, see below), an `id` on a reply and keys, a `requestId` on a launch, a close
and a stop (a repeat acts once, another request under it is `owner.id_reused`), no `run` or `signIn`
(`owner.not_from_token`). The receipts are the door's in-memory store, gone at a restart; a launch keeps its own
on disk. `--out <file>` writes a token into a new owner-only file (the ACL on Windows) and never prints it.

## Amendment 2026-11-26: the crew (M109 spec 04b, the owner's decision)

A token's write holds on every machine of the crew; `owner.local_only` is gone. The lead's table decides, then sends it
on `/crew/v1/client/<route>` with `X-Collie-Lead-Client` (CREW_PROTOCOL §5, §6, §12); the member acts on that word,
not its device gate. No `clientForward` in its hello: `409 owner.member_too_old`. Any kind; a machine scope sits on the lead.

## Amendment 2026-12-16: Changes, uploads and the command list (issue #938)

Four `device` rows gain `owner: true` on `--owner` with no new mint flag: `GET /api/pane/<id>/changes` and
`GET /api/workspace/<id>/changes` (read-only git diffs, lead-masked across a crew, `wide` from `device-read`),
`POST /api/pane/<id>/upload` (multipart temp file under `<stateDir>/uploads`, 48h sweep, no request id or session
state, crew-forwarded on `/crew/v1/client/`), and `GET /api/pane/<id>/claude-commands` (local-only disk scan). An
owner client already holds Files reads and writes; `see`, `read`, `send` and `control` still get `403`.

## Consequences

- A program gets the least power it needs, and the audit log names it.
- The level is a limit for mistakes and for outside clients. It is no wall against a program that runs
  as the owner, which can read the token file and write Collie's own files ([Security](../docs/security.md)).
- A new route needs a row in the table, or the test fails.
- The client refusals are plain text, not error codes, so the app's catalogs do not change.
- Windows: both files are state secrets under the state folder's access list; the VM proves the rename
  over a file the bridge reads.

## Rejected

- **Fields in `paired-devices.json`.** An older reader drops them and grants full rights.
- **The local door only.** It does not reach a program on another machine.
- **A guard per route with no table.** A new route could land with no level.
