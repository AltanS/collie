# Proposal: data-road input for `dsh-tui`

- **Status:** Proposal for upstream review (no bridge code changed)
- **Date:** 2026-12-05
- **Tested on:** `dsh-tui` 0.20.2 (`dsh-core` 0.2.2-rc.5) on Linux with `herdr-core` 0.1.22
- **Related:** `.adr/0140-a-part-inside-the-agent-dials-the-bridge.md`, `bridge/inside/WIRE.md`, `bridge/surface/path.ts`, `bridge/surface/data-send.ts`

## Summary

`dsh-tui` 0.20.2 already listens on a per-session local Unix socket (`~/.dsh-tui/inject/<sessionId>.sock`, indexed in `~/.dsh-tui/inject/servers.json`). We tested it live against a sandbox `dsh-tui` session and inspected its implementation.

We did **not** add an outbound dialer to `bridge/surface/` because `dsh-tui`'s current inject socket does not meet the safety and neutrality contract of Collie's data road (ADR 0140). Instead, this note records what the socket actually does today, why dialing it directly from the bridge is unsafe, and the two clean paths upstream can choose between.

## What `dsh-tui`'s inject socket does today (verified live and from code)

From `@deepseek-harness-tui/dsh-tui` 0.20.2 (`dsh-adapter/inject-channel.ts`, `dsh-adapter/plugin.ts`, `screens/Chat.tsx`):

- **Transport:** Unix domain socket at `~/.dsh-tui/inject/<sessionId>.sock` (named pipe `\\.\pipe\dsh-tui-inject-<sessionId>` on Windows), bound per mounted session id (`channel.agentId`).
- **Discovery:** `~/.dsh-tui/inject/servers.json` records `{ pid, sessionId, cwd, socketPath, startedAt }`.
- **Wire format:** newline-delimited JSON, write-only from client to `dsh-tui`:
  - `{"type":"prompt.append","text":"..."}` calls `promptControllerRef.current?.append(text)`.
  - `{"type":"command.execute","command":"prompt.submit"}` reads the full composer buffer (`controller.append('').trim()`), calls `channel.submit(text)`, clears the composer (`controller.clear()`), and displays a toast (`Sent from editor` when idle, `input-sent-after-turn` when working).
- **Live sandbox verification (2026-12-05):** Sending `prompt.append` followed by `command.execute` (`prompt.submit`) over the sandbox session's socket submitted the prompt into the running `dsh-tui` session without typing keys through `herdr-core`, displayed the `Sent from editor` toast, and triggered a normal model turn.

## Why dialing `~/.dsh-tui/inject/<sessionId>.sock` from Collie does not fit ADR 0140

1. **It clobbers and submits the desk user's draft.** `prompt.append` appends onto whatever text is already in `PromptInput`, and `prompt.submit` submits the combined buffer and calls `controller.clear()`. Collie's Send Protocol and ADR 0140 both guarantee that a remote send or WalkyTalky message never merges into or overwrites a draft the operator typed at the desk.
2. **It is fire-and-forget with zero acknowledgment.** `openInjectChannel` never writes bytes back on the socket. If `promptControllerRef.current` is null (for example on the launchpad before entering Chat, or during teardown) or `refusedAtStartup()` returns true, the prompt is silently dropped with no error, no receipt, and no `dropped` signal that would let Collie fall back safely to the screen road.
3. **It exposes no `wake`, `draft.state`, or dialog state.** `bridge/surface/path.ts` requires a data-road provider to declare both `send` and `wake` (and `draft.state` for WalkyTalky `mail`) so the bridge can hold sends during a running turn, release them on `turn.end`, and avoid firing over drafts or open dialogs. Without `wake`, `pickSendPath` intentionally stays on the screen road.
4. **No request-id idempotency.** ADR 0140 rule 5 requires one request id to execute at most once across retries or socket disconnects. A write-only NDJSON socket cannot acknowledge handoff (`taken`) or final status (`sent` / `failed`).
5. **Harness-neutrality boundary.** `bridge/surface/path.ts` and `bridge/inside/` contain no harness names (`no-harness-names` boundary). ADR 0140 explicitly chose one bridge-owned socket (`<stateDir>/inside/sock`) that harness-specific parts dial into, rather than teaching the bridge a separate outbound client per vendor socket.

## Two viable paths forward

### Option A (Recommended): a `dsh-tui` inside part (`inside/dsh-tui/`) speaking Collie inside wire v1

`dsh-tui` runs on a Cordis plugin runtime (`dsh-adapter/extensions.ts`, `~/.dsh-tui/extension-grants.json`). A small plugin loaded inside `dsh-tui` can dial Collie's existing `<stateDir>/inside/sock` using the exact same HTTP/JSON wire (`bridge/inside/WIRE.md`) that `inside/claude/` already speaks, requiring **zero** harness-specific code in `bridge/inside/` or `bridge/surface/`:

- **Placement:** `hello` sends `process.pid` (or the parent `dsh-tui` PID), `session` (`channel.agentId`), `cwd`, and the inherited multiplexer marker variables (`HERDR_PANE_ID`, `HC_TERMINAL_ID`, `TMUX_PANE`, etc.).
- **State words (`wake`, `draft.state`):** subscribe to `channel` working/idle transitions for `turn.start` / `turn.end` and to composer draft non-empty transitions for `draft.state`, keeping `seq` monotonic.
- **Direct submission (`send`, `mail`):** submit directly through `channel.submit(text)` **without** touching `PromptInput`, preserving any desk draft and checking draft presence atomically before submitting `mail` (returning `failed` with `reason: "draft"` if a draft exists and `overDraft` is not set).
- **Idempotency and receipts:** track handled command ids in plugin memory, report `taken` / `sent` / `failed`, and return `reason: "dropped"` only when `dsh-tui` guarantees the prompt did not enter.
- **What `dsh-tui` needs upstream:** expose a small host plugin service (or grant-gated capability alongside `ctx.tuiDialogs` / `ctx.tuiStatus`) for read-only draft presence, turn lifecycle events, direct submit without mutating the composer buffer, and optional permission-ask interception.

### Option B: extend `dsh-tui`'s inject channel and add a generic outbound adapter seam

Only worth considering if `dsh-tui` prefers extending `inject-channel.ts` rather than adding a plugin seam (the ADR 0140 Consequences caveat: "revisit when a vendor ships a supported local service that does the same job"). Even then, `dsh-tui` would need to add:

1. A separate direct-submit message (e.g. `prompt.submitDirect` with `requestId` and `requireEmptyDraft`) that does not append to or clear the composer buffer.
2. Synchronous JSON response lines (`{"ok":true,"id":...}` / `{"ok":false,"reason":"draft"|"busy"|"modal"|"not-ready"}`).
3. A state/event stream (turn start/end, draft presence) or a query endpoint so Collie can satisfy ADR 0140's `wake` and `draft.state` contract.

## Recommendation

Keep `dsh-tui` on the screen road (`dsh-tui.json` + Tier-1/Tier-2 adapter) for now. It already protects drafts, handles running turns (`hold`), and works without modifying `dsh-tui`. Pursue **Option A** once `dsh-tui` exposes a plugin-accessible submit/turn/draft seam so `collie harness link dsh-tui` can speak inside wire v1 with no bridge-side harness special cases.
