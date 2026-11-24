# 0180: An ask outlives its agent process, marked ended

- **Status:** Accepted (2026-11-24), the lead's decisions on the design note of 2026-11-24; built on
  `feat/asks-keep-ended`
- **Date:** 2026-11-24
- **Trail:** The design note and the lead's decisions of 2026-11-24 ("Keep, mark ended"). Files:
  `bridge/hill/ask-stamps.ts` (the stamp file), `bridge/hill/ask-ended.ts` (the one decider),
  `bridge/hill/ask-process.ts` (the liveness reading), `bridge/hill/remind.ts` (`AskRemindBook`),
  `bridge/surface/edges.ts` (`withStartSource`, `agentSessionViewOf`), `bridge/hill/service.ts` (`keptAsks`,
  `reconcileAsk`, `reconcilePane`, `askEdgeStamps`, both answer gates, the `seen` rule), `bridge/index.ts` (the
  wiring), `web/src/lib/hill/wire.ts` (`HillAsk.endedAt`, `isAskEnded`, `session_ended`), the board and the ask
  screen.

## Context

An ask is addressed to a pane (`<member>/<paneId>#<token>`). The token stays while the pane is listed, also as a
shell pane. The sweep closed an ask as "target session ended" two sweeps (about 30 s) after its agent left the
pane. That had two faults:

1. **A new agent in the same pane inside the sweep window got the answer.** When the agent exited and another one
   started in that pane before the second sweep, the address still placed an agent, and the answer was typed into a
   conversation that never asked.
2. **An exit lost the question.** A person who closed Claude Code by mistake, or after the ask, lost the ask and
   the answers marked on the phone, though `claude --resume` brings the same conversation back.

ADR 0178 already gives the bridge the conversation id of each Claude Code pane (the hook edges' `session_id`) and
stamps each ask with it.

## Decision

**A stamped ask follows its conversation, not its pane. While the pane stays, an ask whose conversation's process
is gone stays open, marked ended (`HillAsk.endedAt`). The phone mutes it and turns its session's Send off; the
bridge refuses an answer to it at its own gate. A resume of the same conversation in that pane takes the mark
away. The ask closes as gone when the pane is not listed at two good sweeps, or when a different conversation
provably took the pane.**

1. **The stamp lives in `asks/stamps.json`, never served.** It holds the ask id, the conversation, the terminal
   session and pane, and the process (pid and start time) that last named that conversation in the pane. The
   folder is 0700, the file 0600. The conversation id never reaches a route, a socket answer or the stored record;
   a test checks that.
2. **One decider** (`askStanding`) gives `live`, `ended`, `unknown`, `gone` or `close`. Only `live` lets an answer
   through. `live` needs the pane's address to place an agent now, and positive proof that the stamped
   conversation's process owns the pane's terminal now (item 7). Alive is not that proof.
3. **`close` needs proof that the stamped conversation's own process is not the pane's agent any more**: the same
   process named another conversation with a `SessionStart` source `startup` or `resume`, or the stamped process is
   dead and a new conversation started in the pane. Another process while the stamped one lives never closes the
   ask; whether it stays answerable is item 7. Unknown is never proof. `/clear` keeps its own rule and reason
   (0178).
4. **No time limit.** An ended ask stays until its pane closes or a new conversation takes it.
5. **One visibility rule.** `ask --list`, the open cap, `cancel` and `--replaces` from a pane see a stamped ask only
   when the pane's current conversation is the stamped one, or when the bridge knows no conversation for the pane.
   Else the answer is "not found".
6. **The phone.** The row reads `data-state="ended"`, muted, and sinks with the unchecked asks; Next up skips it.
   The ask screen says "Session ended. Resume it to answer." A refused Send keeps every pick and note. The receipt
   reason of a refused single answer is the fixed English "the session ended".

7. **Who owns the terminal (amended 2026-11-24, after the lead's read of the first build).** The first build
   took "the stamped process is alive" as proof for `live`. It is not: a Claude stopped with Ctrl+Z, or in the
   background, is alive while a new `claude` or a hookless agent (Codex) runs in front, and the answer went to
   that one. The pane's hook source is replaced only by another process's edges, so it can also still name the
   stamped conversation while a hookless agent runs in front. The proof now, by host (`ask-foreground.ts`):
   - **Herdr and the Herdr core** report the pane's foreground processes (`MuxAdapter.foregroundProcesses`, the
     read the edge router's foreground check uses). `live` needs that reading to name the process: the edges'
     process when they name the stamped conversation, else the stamped process. A reading that names another
     process is `ended`. A reading that is not in (never read yet, failed, empty, or older than 3 s for an
     answer and 30 s for a mark) is no fact: the standing is `unknown`, an answer is refused, and no mark is set
     or cleared, so a first read after a restart never shows a false "Session ended". An answer awaits a fresh
     read first (up to 1.5 s), and a retry a moment later goes through once a reading is in. The core's reading may trail a process that just took the pane by its lag.
   - **tmux and zellij** have no such read. When the edges name the stamped conversation, `live` needs its
     process not to be proven stopped (Linux `/proc/<pid>/stat` state `T`). When another process holds the hook
     source, `live` needs that holder to be a proven descendant of the stamped process: its parent chain, read
     from `/proc` with each parent's start time (a parent younger than its child is a reused pid and breaks the
     chain), at most 32 steps. With no holder there is nothing to prove: `ended`.
   - **macOS and Windows** (a tmux or zellij there) read no process table here: no process is proven stopped and
     no chain is proven. A nested run there mutes the parent's asks until the parent's next edge names its
     conversation again.

   A short mute is acceptable; a wrong recipient is not. A stopped or nested run never closes an ask.

8. **The restore runs when the conversation is back (amended 2026-11-24, after a red step of the browser leg on
   the Herdr core).** The edge that named the stamped conversation again decided on the last foreground reading,
   which was from before the resume (the shell), and the read it started was decided on only by a later sweep.
   The sweep runs every 15 s and starts a new read only for a reading at least 10 s old, so it decides on a
   reading up to 15 s old: the mark went two or three sweeps after the resume, up to about 40 s. Now an edge
   (not an end edge) that names the conversation of an ask marked ended starts a follow: it reads the pane's
   foreground then (up to 1.5 s) and decides the pane's stamped asks again, at once and after pauses of 1, 2 and
   2 s, until the mark goes, the pane's edges name another conversation, or four reads are done. The rules of
   item 7 do not move: `live` still needs the fresh reading to name the edges' process, `unknown` clears
   nothing, nothing is typed by the follow, and an answer still awaits its own fresh read. The mark goes within
   about 5 s of the resume's start edge when the reading and the census are in by then (measured on a scratch
   rig with a stand-in agent: 0.2 to 1.2 s on Herdr and on the core); else the sweep decides as before.

An unstamped ask keeps the old rule: it closes two sweeps after its agent leaves.

## Consequences

- The gap of fault 1 is closed for stamped asks: an answer is typed only while the stamped conversation is the
  pane's agent.
- **The crew limit.** A member's ask is unstamped on the lead (the member's edges never reach the lead), so it
  keeps the old rule, and fault 1 stays open for it. So do asks from harnesses with no Collie hooks, and from Claude
  Code without them.
- While a nested run holds the pane's hook source, the parent conversation cannot list or cancel its own asks from
  that pane (the nested run is the pane's current conversation). The parent is usually blocked in that tool call.
- The start source is held in memory. After a bridge restart no ask closes on a new conversation until a new start
  edge is seen; the asks stay ended, never answerable by the wrong conversation.
- The first liveness reading of a process is unknown, so a close, or a restore that no edge of the conversation
  starts (item 8), can wait one sweep.
- On tmux and zellij, a stamped conversation whose edges still name it, running in the background WITHOUT being
  stopped while a hookless agent runs in front, still reads `live`: no read there tells the foreground. A Claude
  Code in the background stops as soon as it touches the terminal, so this needs a background job that never
  draws. The answer would be typed into the agent in front.
- A process stopped with Ctrl+Z on macOS or Windows under tmux or zellij is not proven stopped either, so the same
  limit holds there while its edges name it.
- A pane closed and opened again inside 30 s with the same id keeps its token; the stamp's process check still
  refuses an answer there.
