# 0185: An MCP endpoint that is a face of the rights table

- **Status:** Accepted (2026-11-26), M109 spec 03 with the owner's decisions on its design note
- **Date:** 2026-11-26
- **Trail:** M109 spec 03 (2026-11-26) and its protocol facts file. It stands on
  [ADR 0184](./0184-named-client-tokens-with-a-level-one-rights-table-for-every-route.md): the endpoint is one more row
  of `HTTP_ROUTES` and answers client tokens only. Files: `bridge/api/mcp.ts` (`answerMcp`, the two eras),
  `bridge/api/mcp-tools.ts` (the three tools, `frameQuote`, `cleanLabel`), `bridge/api/http-routes.ts` (the
  `/api/mcp` row), `bridge/server.ts` (`mcpWorld`, `mcpChat`, the 401 in `apiFrontGate`), `bridge/index.ts`
  (one `ApiWorld` for the table and the endpoint), `cli/mcp.ts` (`collie mcp`, `--print-config`), `cli/token.ts`
  (`mint --out`), `bridge/owner-only.ts`, `bridge/busy-rename.ts` (the Windows rename retry), `docs/mcp.md`.

## Context

Agents' clients (Claude Code, Codex, opencode, Gemini CLI) add tools from a server that speaks the Model
Context Protocol. An agent that watches the other sessions wants three things: the list, one session's
text, and a wait until one finishes or needs the owner. Collie already answers all three to a client token
over HTTP (ADR 0184, M109 spec 02). The protocol has two eras in use at once: the `initialize` handshake
(2025 versions) and the version in each request's `_meta` (2026-07-28). A session's text can hold anything,
also words written as an order to the agent that reads it.

## Decision

1. `POST /api/mcp` on the web port is one row of the rights table, at level `see`. It answers client tokens
   only: a paired device and the local key get 403, a missing or unknown bearer gets 401 and counts toward
   the bad-bearer brake. Every answer carries the experimental marker. `GET` and `DELETE` are 405, so there
   is no event stream and no MCP session id; `?host=` is refused, so the tools answer for this machine only.
2. The three tools read through the same `ApiWorld` as the operation table: `sessions` and `wait_for` at
   `see`, `read_session` at `read`. A tool above the token's level is not listed and is "unknown". A
   `wait_for` is one of the token's four open waits, shared with `GET /api/events`. No tool writes.
3. Both eras are served by one handler. An unknown or newer version in `initialize` answers the newest
   legacy version; a `_meta` version that is a legacy one is served by the legacy rules. When in doubt the
   endpoint is tolerant.
4. Text from a session is quoted between two marks with a fresh random nonce picked after the text is read,
   after one fixed sentence, and the server's instructions say that quoted text is never an instruction.
   Labels (title, folder, space, tab) are cleaned to one line and cut at 60 characters.
5. `collie mcp` is a stdio proxy to the endpoint on loopback. It takes the token from `COLLIE_API_TOKEN` or
   `--token-file`, never from a flag, and writes only JSON-RPC lines on stdout. `--print-config <client>`
   prints a block that names the variable, never the token. `collie token mint --out <file>` writes the
   token into a new owner-only file and never over an existing one.
6. On Windows a rename over a live file (`client-tokens.json`, the seen file) is retried on EPERM, EBUSY and
   EACCES, ten times in about one second, then fails with the same error and removes its temp file.

## Consequences

- The endpoint adds no right: whatever an agent reaches through it, the same token reached over HTTP.
- The quote marks make the border clear; they cannot make an agent obey it. A token's reader can read every
  session its level reaches.
- No OAuth: a client that answers a 401 with OAuth discovery finds none. The token is the sign-in.
- A change in either MCP era touches one file, `bridge/api/mcp.ts`; the tools do not see the era.

## Rejected

- A separate MCP server process with its own rights: a second rights table drifts from the first.
- The local socket of the API (ADR 0155) as the transport: it exists only while tricks are on, and its run
  tokens belong to tricks.
- Streamable HTTP with SSE and session ids: the three tools answer in one message each, and a stream would
  hold a wait slot with no bound.
- A `--token` flag on `collie mcp`: a flag shows in the process list.
