// The journal's shared vocabulary — the shape every harness adapter must produce, and the seams the
// store drives them through. Nothing agent-specific lives here.
//
// WHY A JOURNAL EXISTS AT ALL. A pane running an agent usually sits on the terminal's ALTERNATE
// SCREEN, which has no scrollback ring — Herdr's terminal core keeps nothing behind the viewport, so
// `pane.read` can never return more than one screenful (see journal/claude.ts for the measurements).
// The history does exist, though: every harness writes its own session log. This module's job is to
// make "read that log" a per-harness decision behind one interface, so a new harness is an adapter
// rather than a fork of the reader.

import type { CacheProbe, ChoiceOnly } from "../cache/engine.ts";
import type { Cursor, ReadSince } from "./cursor.ts";
import type { NameReading } from "../session-title.ts";
import type { RowReducer } from "./reduce.ts";
import type { ToolCall } from "./tool-call.ts";

/**
 * How an agent named its session, straight off Herdr's `agent_session` record.
 *
 * Two kinds are in the wild and they are NOT interchangeable:
 *  - `id`   — an opaque session id (Claude, Codex). The adapter must find the file itself, so the
 *             value never touches a path until the adapter has validated its shape.
 *  - `path` — an absolute path to the log, reported by the agent (pi). Convenient, but it is
 *             attacker-shaped input by construction: it arrives over the socket from a process we
 *             do not control, so the adapter must still confine it to its own root.
 */
export interface AgentSessionRef {
  kind: "id" | "path";
  value: string;
}

/**
 * The pane's visible text, plain (no escape sequences), read when an adapter's `discover` asks for
 * it. Null when the multiplexer cannot hand a screen over or the read failed. See
 * {@link JournalAdapter.discover} for why it is a thunk and why its text is never trusted as a path.
 */
export type PaneScreen = () => Promise<string | null>;

/** One renderable piece of a turn. Deliberately small — the phone renders these as text nodes. */
export type TranscriptPart =
  /**
   * `recap`: the harness wrote this text to the person as a recap of the session when they came back to it, not as a
   * reply to a prompt. Claude Code writes it as a `system` row of subtype `away_summary` and prints it as
   * `※ recap: …` (2.1.34x). Chat draws it apart from replies; every other reader takes it as the agent's text.
   */
  | { kind: "text"; text: string; truncated?: boolean; recap?: true }
  /**
   * Extended-thinking text. Whether this ever carries anything is per-harness: Claude Code mostly
   * persists `thinking` blocks with the text stripped, while Codex and pi both write real reasoning
   * summaries. The branch is universal; only the harnesses that fill it differ.
   *
   * `update`: the harness shows this text to the person as a progress line of its own, not as
   * reasoning. Claude Code writes such a line as a thinking block on a row with
   * `thinkingDisplay: "updates"` and prints it as `● … · summary` (2.1.33x). Chat draws it as speech.
   */
  | { kind: "thinking"; text: string; truncated?: boolean; update?: true }
  /** An image attachment or tool output. */
  | { kind: "image"; url: string; mimeType?: string }
  /** A tool call. `result` is filled in from the result row that answers it, when one exists. */
  | {
      kind: "tool";
      name: string;
      /** One-line gist of the call's input (the file read, the command run) — never the whole input. */
      summary: string;
      /**
       * The harness's own id for this call, where it has one (Claude's `tool_use_id`, pi's call id).
       * Kept so a view can match a call to a permission dialog about it, and so a result arriving
       * later addresses one call rather than the newest one.
       */
      id?: string;
      /**
       * The same call, structured (see tool-call.ts). ADDITIVE and OPTIONAL: `name` and `summary`
       * stay authoritative for anything that already reads them, and an adapter not yet taught to
       * fill this leaves it absent.
       */
      call?: ToolCall;
      /**
       * Calls a script inside this call made that draw no card of their own: today the background
       * subagents pi records in a result's `nestedCalls` (journal/pi.ts, #795). The Agents list
       * counts the ongoing ones; Chat draws only the call that holds them.
       */
      nested?: Extract<TranscriptPart, { kind: "tool" }>[];
      result?: {
        text: string;
        truncated?: boolean;
        isError?: boolean;
        imageUrl?: string;
        /**
         * The person refused the call. NOT the same as `isError`: nothing went wrong, somebody said
         * no, and a view that draws the two alike tells the reader a lie about their own session.
         */
        denied?: boolean;
      };
    };

/**
 * One turn of the conversation.
 *
 * `user`/`assistant` are speech. The other two are NOT, and are rendered set apart so they can't be
 * mistaken for it: `summary` is a compaction summary the agent wrote about its own history, and
 * `note` is machine-injected content that still belongs on screen (a background task finishing, a
 * local command's output).
 */
export interface TranscriptEntry {
  /**
   * The paging cursor (`?before=`), and it must be stable across reads of the same log.
   *
   * Where a harness gives rows their own id (Claude, pi) this IS that id. Codex rows carry none, so
   * its adapter synthesises one — see journal/codex.ts for why that synthetic form has to be
   * anchored to the END of the file.
   */
  uuid: string;
  /** ISO timestamp from the log; empty when the row carried none. */
  ts: string;
  role: "user" | "assistant" | "summary" | "note";
  parts: TranscriptPart[];
  /**
   * The agent rewound past this turn: it is not on the session's current branch. Views hide it.
   *
   * ABSENT when false, never `false`, which is this module's convention everywhere.
   *
   * One harness needs it. pi keeps every branch in ONE append-only log and every row names its
   * parent, so a rewind is ANNOUNCED by the row that arrives rather than hidden in a flag that flips
   * on disk. That is what makes it expressible here at all, and it is the distinction ADR 0073's
   * addendum turns on: `Reduction` still has no `removed`, because nothing is removed. A turn that
   * left the branch is a turn that CHANGED, reported through `changed` like any other in-place edit,
   * and a rewind back onto it clears the mark the same way.
   *
   * It is a flag and not a filter on purpose. `?before=` pages come off the store and `pageEntries`
   * resolves the client's cursor by finding its uuid, so a hidden turn's uuid must still resolve;
   * dropping it in `parse` would break that and make the live path and the History path disagree
   * about one session. Both paths carry the flag, and the VIEWS hide it.
   */
  abandoned?: true;
  /**
   * This note is the error a turn ended on, one the program does not retry. A view shows it as an error and never
   * folds it. ABSENT when false. Only omp's log says so (journal/pi.ts).
   */
  failed?: true;
  /**
   * The text of this turn is still growing: the program has written part of it and will rewrite it under the same
   * id. A view draws a cursor and no time until it goes. ABSENT when false. Only a durable pane sets it (WIRE.md 7.15).
   */
  partial?: true;
  /**
   * The request id of the send that made this user turn, when the program says so. The phone matches its own unsent
   * line to the turn by it. Only a durable pane sets it (WIRE.md 7.15).
   */
  requestId?: string;
}

/** What the history endpoint answers with, minus the pane id the route adds. */
export interface TranscriptPage {
  paneId: string;
  /** Oldest-first, ready to render top-down. */
  entries: TranscriptEntry[];
  /** True when older turns exist before `entries[0]` — drives "load older". */
  hasMore: boolean;
  /** Total turns available in the parsed window (after sidechain filtering). */
  total: number;
  /** True when the on-disk log exceeded the byte cap and we kept only its tail. */
  fileTruncated: boolean;
}

/**
 * The fs seam. Real implementations live beside each adapter; tests inject a fake so no temp files
 * are needed (the repo convention — see sessions.test.ts / state-engine.test.ts).
 */
export interface TranscriptSource {
  /** Absolute path of the log this ref names, or null when it isn't on disk / isn't ours to read. */
  resolve(ref: AgentSessionRef): Promise<string | null>;
  /**
   * The key a ref WILL resolve to once its log exists, for a ref that names a session whose log has
   * not been written yet. Only the live window asks, and only after `resolve` answered null: a
   * session with a key here is a NEW EMPTY session, not "no log" (#526).
   *
   * Optional, and only pi has it. pi reports its new session as a PATH before it writes the file
   * (on start and after `/new`), so the bridge knows exactly where the log will be and can confine
   * that place now. An id ref names no place, so for the other harnesses a missing log stays "no log".
   */
  pending?(ref: AgentSessionRef): Promise<string | null>;
  /**
   * The real folders that hold this session's subagent logs, for the subagent tracker
   * (bridge/subagents.ts). Each one is contained in the adapter's own roots; the tracker only lists
   * and reads inside them.
   *
   * Optional, and only Claude has it: Claude Code writes `<session>/subagents/agent-<id>.jsonl` and a
   * `.meta.json` beside it. No other harness writes subagent files today. A harness that starts to
   * gives its source this method, and its panes get the belt's agents mark with no other change.
   */
  subagentDirs?(ref: AgentSessionRef): Promise<string[]>;
  /**
   * Size + mtime of a log, WITHOUT reading it — the store's cache-validity check.
   *
   * Split out from `load` on purpose: a journal can be 32 MB, and paging back through a long
   * conversation asks for the same file over and over. Reading it to discover the cache was already
   * valid made every "load older" tap a full re-read.
   */
  stat(path: string): Promise<{ size: number; mtimeMs: number } | null>;
  /** Tail-read a log. `complete` is false when the byte cap clipped the head. */
  load(path: string): Promise<{ text: string; complete: boolean; size: number; mtimeMs: number }>;
  /**
   * What is new since `cursor` — the LIVE read, beside `load`'s whole-window one.
   *
   * The two are not alternatives. `load` answers "show me this conversation", pays a bounded
   * whole-window read, and is what a History tap drives. `readSince` answers "what changed since I
   * last looked", and a session that gained one row must cost one row: the reason this method
   * exists at all is that `load` + `parse` on every mtime move costs a 32 MB read and a full
   * re-parse per new turn.
   *
   * EACH SOURCE ANSWERS IN ITS OWN LANGUAGE. A file harness counts bytes; opencode counts
   * `max(time_updated)`, because it mutates a row in place while a reply streams; hermes counts
   * `max(id)`. The {@link Cursor} that carries the number is OPAQUE above this seam — nothing over
   * it may read a byte offset, or know there is one — so a harness can change how it counts without
   * a caller changing at all.
   *
   * `lines` are complete rows, never a fragment, and `reset` says the answer REPLACES what the
   * caller holds rather than extending it (see {@link ReadSince}). `stat` stays the cheap
   * pre-check: a tick where size and mtime did not move needs no call here at all.
   */
  readSince(key: string, cursor: Cursor): Promise<ReadSince>;
}

/**
 * One process from a pane's foreground group, as argv. The multiplexer saw it; the adapter
 * decides what it means. argv only — nothing here names a harness, so the route can pass it
 * through without knowing which grammar will read it.
 */
export interface ForegroundProcess {
  readonly argv: readonly string[];
  /**
   * The process id, when the multiplexer reports it (Herdr does). The hook edges (M56 spec 11) use it
   * to check that the pid an edge names is in the pane's foreground, and `discover` may match it to
   * the harness's own record of which process owns a session. Absent means "not reported".
   */
  readonly pid?: number;
}

/**
 * What the bridge knows about a pane beyond its folder, handed to {@link JournalAdapter.discover}.
 * Each hint comes from one method of reaching the pane (the screen, the process list), and an
 * adapter reads only the ones it needs. Either may be absent: a multiplexer without the call, or a
 * pane that has no such thing, simply yields no hint.
 */
export interface DiscoverHints {
  /**
   * The pane's own harness name before adapter aliasing (`journalAgentOf(pane)`, e.g. `"pi"` or `"omp"`).
   * Used when foreground argv does not name the harness binary directly (for example Windows npm shims
   * launching `node.exe ...\dist\cli.js`, or a multiplexer that reports agent status without argv).
   */
  agent?: string;
  /** The pane's visible text, as a thunk read only when asked ({@link PaneScreen}). */
  screen?: PaneScreen;
  /** The pane's foreground argv ({@link ForegroundProcess}). */
  processes?: readonly ForegroundProcess[];
  /**
   * The pane's terminal labels, as the multiplexer reported them in its latest snapshot. A hint under
   * ADR 0024: the value is attacker-shaped, so an adapter confines whatever it reads from here the same
   * way it confines a path from the pane's command line. Absent on a multiplexer with no labels.
   */
  labels?: Record<string, string>;
  /**
   * True when another pane running the same harness sits in the same folder. Set only then, never
   * `false`. A folder walk cannot tell those panes' sessions apart, so an adapter that answers by
   * folder must answer null here rather than hand this pane a neighbour's session (#508).
   */
  shared?: true;
}

/**
 * One harness's journal support: how to find its log, and how to read its grammar.
 *
 * `agent` is matched against the Herdr snapshot's `agent` string, and it is also the registry key —
 * the map is built FROM this field so the two can never drift (journal/registry.ts). An agent with
 * no adapter simply has no journal, which the route reports as an ordinary "no-session".
 *
 * `parse` is PURE — no fs, no clock — so every harness's grammar is table-testable under `bun test`.
 */
export interface JournalAdapter {
  readonly agent: string;
  readonly source: TranscriptSource;
  parse(text: string): TranscriptEntry[];
  /**
   * A fresh folder for ONE session, fed a row at a time (journal/reduce.ts).
   *
   * `parse` and this are the same grammar seen from two ends, not two implementations: every adapter
   * builds a reducer and `parse` is `parseWith(reducer, text)` over it, so a row cannot be read one
   * way by a History page and another way by a live window.
   *
   * REQUIRED, not optional, and that is the point. Spec 02 built the six reducers and deliberately
   * left this seam out, because a seam with no caller is a guess at what a caller needs; the live
   * window (journal/live.ts) is the caller, and it needs exactly this. Optional would have meant
   * every call site writing `adapter.reducer?.()` with a fallback nothing can reach.
   *
   * A reducer is STATEFUL and single-use: it remembers the tool calls it is still waiting on. One per
   * window, never shared, and never reused after a reset — a reset means the rows before it are not
   * this window's any more, and a call waiting from before them will never be answered.
   */
  reducer(): RowReducer;
  /**
   * Find the session running in the pane without a reported ref, or null when none matches.
   *
   * OPTIONAL, and absent everywhere but the harnesses whose panes carry no `agentSession`:
   * custom-source session reports never surface in the pane record (Herdr keeps a session only
   * from its own integrations), Muse has no integration of its own (journal/muse.ts), and OpenClaw
   * reports through a source Herdr drops (journal/openclaw.ts), and Herdr names none for a Kiro
   * pane (journal/kiro-discovery.ts). The history and chat routes call this when the pane names no session, and
   * `toPaneWire` offers the History affordance on its presence, so a discoverable pane reads
   * exactly like a reporting one.
   *
   * Two clues, and an adapter takes the one its harness gives. `cwd` is the pane's folder, which is
   * enough where a folder holds one session (Muse). `screen` is the pane's visible text, for a
   * harness that prints which session it is on and whose folder says nothing (OpenClaw's agent
   * workspace is shared by every session of that agent). It is a THUNK, read only when an adapter
   * asks, so an adapter that never calls it costs no multiplexer read; it answers null when the
   * multiplexer cannot hand a screen over. The text is the pane's own output, so it is a hint and
   * never a path: whatever an adapter reads off it must pass the same shape checks and the same
   * `resolve` as a reported ref.
   *
   * `processes` is the pane's own foreground argv, when the multiplexer can say: several live
   * sessions may share one `cwd` (two tabs in one workspace), and newest-wins across them shows
   * every pane the same transcript. An adapter that can read its session out of argv answers
   * exactly; one that cannot — or a multiplexer that offers none — falls back to the cwd walk,
   * but only while `shared` is unset: with a same-harness neighbour in the folder the walk's
   * answer may be the neighbour's session, and no session beats another pane's (#508).
   * Absent is always a legal answer to ignore, never an error.
   *
   * The returned ref is an ordinary id ref: it goes through the same `resolve`, containment and
   * caching as a reported one, so discovery widens WHICH panes answer, never how an answer is
   * read. It must be cheap enough to run per tap (bounded walk, early exit, one screen read),
   * because the chat route calls it on every poll that finds no ref.
   */
  discover?(cwd: string, hints?: DiscoverHints): Promise<AgentSessionRef | null>;
  /**
   * Correct a reported ref the multiplexer kept after the harness moved to another session, or
   * return it unchanged.
   *
   * OPTIONAL, and present only on grok, whose in-agent `/resume` Herdr does not take
   * (journal/grok.ts). Called only while the pane still runs this harness, because a pane whose
   * agent exited has no live session to move to. Like `discover`, the answer is an ordinary id ref
   * that goes through the same `resolve` and containment.
   */
  reconcile?(ref: AgentSessionRef, cwd: string): Promise<AgentSessionRef>;
  /**
   * This adapter's `discover` answers null whenever `hints.shared` is set and nothing else names the
   * pane's session (Muse, #508). The chat route then says WHY there is no session
   * (`detail: "shared-folder"`), so the phone can name the remedy. OPTIONAL and set only where it is
   * true: an adapter that reads a screen (OpenClaw) can still answer in a shared folder, and its
   * null there means something else.
   */
  readonly sharedFolderBlind?: true;
  /**
   * The prompt-cache reading for one session, off the same log `parse` reads — or null when there is
   * nothing to read yet.
   *
   * OPTIONAL ON PURPOSE. grok and hermes publish no cache TTL Collie could quote, so they ship no rule
   * and need no probe, and they stay exactly as they are. Nothing in the history path calls this: it is
   * driven only by `bridge/cache/tracker.ts` on the state engine's own poll (ADR 0041).
   *
   * Unlike `parse` this one IS impure — it reads a 128 KB tail, or one indexed query. It must never
   * throw: a missing file, a malformed line or a locked database all mean `null`, which the tracker
   * turns into "no reading", which renders as nothing. Every path it opens goes through
   * `containedRealpath` like every other journal read.
   */
  cacheProbe?(ref: AgentSessionRef): Promise<CacheProbe | null>;
  /**
   * The choices in a log whose window holds no turn, or null: Claude's `/model` or `/effort` before the
   * first message, which Claude Code writes to the log at once (seen on 2.1.310). The tracker asks it
   * only when {@link cacheProbe} found no turn, so the pane's label names the chosen model before the
   * first message. It says nothing about the cache. Never throws; the same tail read as `cacheProbe`.
   */
  choiceProbe?(ref: AgentSessionRef): Promise<ChoiceOnly | null>;
  /**
   * What the harness's own records call this session, or null when there is nothing to read.
   *
   * OPTIONAL, and present only where the records hold a name: Claude Code (`custom-title` and
   * `agent-name` for a `/rename`, `ai-title` for its own title), pi and Oh My Pi (pi's `session_info`,
   * Oh My Pi's `title` header and `title_change` rows) and OpenCode (the session row's `title`).
   * `person` is a name the person set in the harness, `agent` the title the agent gave the session
   * itself (session-title.ts `NameReading`). The raw strings come back; the tracker cleans them through
   * the one normalizer (bridge/session-titles.ts), so no adapter decides how a name looks.
   *
   * Driven only by the title tracker on the state engine's own poll, keyed by the harness session id
   * like {@link cacheProbe}. Impure (a bounded head or tail read, or one indexed query) and it never
   * throws: a missing file or a malformed row means null or an absent field.
   */
  nameProbe?(ref: AgentSessionRef): Promise<NameReading | null>;
  /**
   * The keys that make this harness take its queued messages NOW instead of at its next turn
   * boundary, in the neutral spelling (`bridge/mux/keys.ts`) — or absent when it has no such key.
   *
   * OPTIONAL, and absent everywhere but Claude Code: it prints "ctrl+enter to send now" under a
   * queued message, and Ctrl+Enter hands the whole queue to the running turn at its next tool
   * boundary. The list rides the live window's answer beside `queued` (journal/live.ts), so the phone
   * learns it as DATA from the bridge and its code names no harness. It sits on this adapter because
   * this is where a harness already declares what its queue is; nothing here sends a key.
   *
   * The harness names the key; the MULTIPLEXER decides whether it can be pressed. The chat route drops
   * the list where the pane's multiplexer declares one of its keys unsupported (`keysDeliverable`,
   * mux/capabilities.ts), because tmux and zellij deliver `ctrl+Enter` as a plain Enter.
   */
  readonly sendQueuedNow?: readonly string[];
  /**
   * The key that takes this harness's whole queue back into its input box, and how its journal proves
   * that it did (ADR 0122, the 2026-11-22 addendum). OPTIONAL, and set only where a test proved both:
   * Claude Code, whose screen says "Press up to edit queued messages" and whose log writes a `popAll`
   * row when the queue goes back to the box.
   *
   * `keys` in the neutral spelling (`bridge/mux/keys.ts`); the bridge presses them, never the phone. The
   * live window's answer carries them as `dequeueQueued` so the phone learns that the Edit button may
   * show, and the chat route drops them where the pane's multiplexer cannot deliver them, as for
   * {@link sendQueuedNow}.
   *
   * `proof` names what the journal must show after the key: `back`, a `back` move of the reducer's
   * {@link RowReducer.queueMark} for the queue read before the key. A box read is never the proof: on an
   * idle box the same key recalls the last prompt from the harness's history.
   *
   * pi, Oh My Pi and Muse have their own dequeue keys; each needs its own lab proof before it is set.
   */
  readonly dequeue?: { readonly keys: readonly string[]; readonly proof: "back" };
  /**
   * This harness's journal records its message queue (its reducer's `queued()` reads real queue rows),
   * so the live window takes its queued cards from the journal and never from Collie's own receipts
   * (ADR 0122, journal/receipt-queue.ts). OPTIONAL and set only where it is true: Claude Code
   * (`queue-operation` rows) and Muse (`run/inbox_item_queued`). Every other harness writes nothing
   * about a queued message until the turn yields, and its window lists the sends Collie's receipts
   * say are queued. Data, so the shared code names no harness.
   */
  readonly recordsQueue?: true;
  /**
   * Whether `written`, a text this harness's journal holds for a message (a queued place or a prompt), can be
   * its own spelling of `sent`, the text Collie sent, when the two are not equal by text. Claude Code writes
   * each attached picture's path as `[Image #N]`, so a screenshot sent while the agent works never equals its
   * queue row (journal/receipt-queue.ts, ONE PLACE, ONE SEND). OPTIONAL: absent, only an equal text is the
   * same message. STRICT: a wrong yes hides a message that still waits, a wrong no only shows it twice.
   */
  readonly spellsSend?: (sent: string, written: string) => boolean;
}
