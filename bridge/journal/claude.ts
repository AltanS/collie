// Claude Code's journal adapter.
//
// WHY THIS EXISTS. A pane running Claude sits on the terminal's ALTERNATE SCREEN, and the alternate
// screen has no scrollback ring — Herdr's terminal core (Ghostty) keeps nothing behind the viewport.
// Empirically: every claude pane reports `scroll.max_offset_from_bottom: 0`, and `pane.read` returns
// exactly `viewport_rows + 1` lines no matter how many you ask for (200, 600, 5000, 10000 — all 52).
// A plain bash pane on the primary screen, by contrast, reports 6895 and pages fine. So "load older"
// against a Claude pane can never work: the bytes were never retained. This is upstream terminal
// behaviour, not a Collie bug and not a config knob.
//
// The history does exist, though — Claude Code writes every turn to its own session log at
// `~/.claude/projects/<mangled-cwd>/<session-uuid>.jsonl`, and Herdr hands us that uuid on the pane
// record (`agent_session.value`, kind `id`). It is strictly BETTER than terminal scrollback would
// have been: real message boundaries, timestamps, tool calls folded together with their results, and
// it survives the pane being closed.
//
// SHAPE OF THE SOURCE (verified against Claude Code 2.1.220, 2026-07-26):
//   {"type":"user",      "message":{"role":"user","content":"..." | [ {type:"tool_result",...} ]}, ...}
//   {"type":"assistant", "message":{"role":"assistant","content":[ {type:"text"|"thinking"|"tool_use"} ]}}
//   plus bookkeeping rows we ignore (mode, permission-mode, ai-title, file-history-*, queue-operation…).
// Human turns carry a STRING content; a `user` row whose content is a LIST is usually tool-result
// traffic, not something the user typed — we fold those into the tool call that produced them rather
// than rendering fake "user" turns. `isMeta` marks a row the operator did not write. Most are
// addressed to the model (a skill body, an attached image's source path, the local-command caveat)
// and are dropped; a prompt Claude sent on its own (`promptSource: "system"`) becomes a note.
// `isSidechain` marks subagent traffic (dropped by default); `isCompactSummary` marks the summary
// Claude writes when a session is compacted.

import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { observedClaim, type Sourced } from "../cache/claims.ts";
import type { CacheProbe, ChoiceOnly } from "../cache/engine.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import {
  createUnknownCounter,
  type KnownTypes,
  QUEUE_MAX,
  QUEUE_MOVES_KEPT,
  NO_CHANGE,
  noteBlockTypes,
  parseWith,
  reduction,
  rememberPending,
  type PendingTool,
  type QueueMark,
  type QueueMove,
  type Reduction,
  type RowReducer,
} from "./reduce.ts";
import { asRecord, asText, probeTail, tokenCount } from "./cache-probe.ts";
import { isClaudeBranchName } from "./claude-branch.ts";
import { newestOf, stringField } from "./name-probe.ts";
import type { NameReading } from "../session-title.ts";
import { choicesBeforeFirstTurn, claudeResets, effortChosenAfter, lastTwoTurns, modelChoiceAfter } from "./claude-resets.ts";
// The shared guard on what an image block may become. It lives in pi's adapter because it also
// resolves pi's `blob:sha256:` refs against pi's own store, and `bridge/server.ts` reaches for it
// from there for the same reason. The rule it enforces is not pi's, though: a journal is an AGENT's
// output, so an `http://` value in a block never becomes a fetch the phone makes.
import { resolveImage } from "./pi.ts";
import { liftedSpelling } from "../../web/src/lib/harness/claude/paste.ts";
import {
  containedRealpath,
  exists,
  existingNewestFirst,
  firstContained,
  head,
  loadTail,
  readSinceFile,
  rootReader,
  type RootSource,
  statFile,
  tailBytes,
} from "./files.ts";
import { clamp, fenced, MAX_RESULT_CHARS, MAX_TEXT_CHARS, stripAnsi, summarizeToolInput, type Clamped } from "./text.ts";
import { classifyToolCall, type Hunk, type ToolCall } from "./tool-call.ts";
import type {
  AgentSessionRef,
  JournalAdapter,
  TranscriptEntry,
  TranscriptPart,
  TranscriptSource,
} from "./types.ts";

/** A session uuid as Claude writes it — canonical 8-4-4-4-12 hex. Anything else never touches fs. */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Guard used before any path work. Exported so tests can pin the shape the fs layer relies on. */
export function isSessionId(value: string): boolean {
  return SESSION_ID_RE.test(value);
}

/** A subagent id as Claude writes it (`agent-<id>.jsonl`): `a` followed by 6–32 hex digits. */
const AGENT_ID_RE = /^a[0-9a-f]{6,32}$/i;

/** Guard used before any subagent path work. Rejects traversal and internal `acompact-*` files. */
export function isAgentId(value: string): boolean {
  return AGENT_ID_RE.test(value);
}

/** Inner text of the first `<tag>…</tag>`, trimmed; null when the tag isn't present. */
function inner(tag: string, text: string): string | null {
  // `indexOf`, not `<tag>([\s\S]*?)</tag>`: on an open tag repeated with no close that regex read the
  // rest of the text again from each one (quadratic, 2 s at 256 KB). The first open tag pairs with
  // the first close after it, as the regex did.
  const open = `<${tag}>`;
  const start = text.indexOf(open);
  if (start === -1) return null;
  const end = text.indexOf(`</${tag}>`, start + open.length);
  return end === -1 ? null : text.slice(start + open.length, end).trim();
}

/** True when the content IS this envelope (rather than merely mentioning the tag in prose). */
function isEnvelope(tag: string, text: string): boolean {
  return text.trimStart().startsWith(`<${tag}>`);
}

/**
 * A bracketed paste as Claude Code records it in a `user` row: the pasted text between an opening
 * and a closing tag that both carry the same id (or an unlabelled close), each on a line of its own,
 * with blank lines in front when nothing was typed before the paste (measured on Claude Code 2.1.287,
 * 2026-10-05):
 *
 *     "\n\n<pasted_content id=\"6100\">\n…pasted lines…\n</pasted_content id=\"6100\">\n"
 *
 * Collie sends every long reply and voice note this way (#349), so this is the common shape of what
 * the operator said, not an edge case. The tags are Claude Code's own and the operator never typed
 * them; drawn as text they open the turn with markup, and in the queue row they took a tenth of its
 * 200 characters.
 *
 * The grammar, as the regex `(^|\n)<pasted_content id="([0-9a-f]+)">\n?([\s\S]*?)\n?<\/pasted_content(?:\s+id="\2")?>`
 * had it: an open tag at the start or after a line break, a hex id, one optional line break, the
 * pasted text up to the FIRST close that fits (an unlabelled `</pasted_content>` or one with the same
 * id), one optional line break before that close. It is walked by hand now, because the text is
 * whatever a person pasted: on open tags repeated with no close, that regex read the rest of the
 * prompt again from each one (quadratic, 2.6 s at 256 KB, the bridge stopped meanwhile).
 */
const PASTE_OPEN = '<pasted_content id="';
const PASTE_CLOSE = "</pasted_content";
const PASTE_ID = /[0-9a-f]+/y;
const PASTE_CLOSE_ID = /\s+id="([0-9a-f]+)">/y;

/** One close tag: where it starts, where it ends, and the id it names (null: unlabelled). */
interface PasteClose {
  at: number;
  end: number;
  id: string | null;
}

/** Every close tag in `text`, in order. A `</pasted_content` of neither shape closes nothing. */
function pasteCloses(text: string): PasteClose[] {
  const closes: PasteClose[] = [];
  for (let at = text.indexOf(PASTE_CLOSE); at !== -1; at = text.indexOf(PASTE_CLOSE, at + PASTE_CLOSE.length)) {
    const after = at + PASTE_CLOSE.length;
    if (text[after] === ">") {
      closes.push({ at, end: after + 1, id: null });
      continue;
    }
    PASTE_CLOSE_ID.lastIndex = after;
    const m = PASTE_CLOSE_ID.exec(text);
    if (m) closes.push({ at, end: PASTE_CLOSE_ID.lastIndex, id: m[1] ?? "" });
  }
  return closes;
}

/**
 * The first close at or after `from` that fits an open tag with `id`. Each list is read once from its
 * front, so the calls must come with `from` never moving back, as the walk in `unwrapPastes` does.
 */
function pasteCloseFinder(closes: readonly PasteClose[]): (id: string, from: number) => PasteClose | undefined {
  const lists = new Map<string | null, { closes: PasteClose[]; next: number }>();
  for (const close of closes) {
    const list = lists.get(close.id);
    if (list) list.closes.push(close);
    else lists.set(close.id, { closes: [close], next: 0 });
  }
  const firstIn = (key: string | null, from: number): PasteClose | undefined => {
    const list = lists.get(key);
    if (!list) return undefined;
    while (list.next < list.closes.length && list.closes[list.next]!.at < from) list.next++;
    return list.closes[list.next];
  };
  return (id, from) => {
    const plain = firstIn(null, from);
    const named = firstIn(id, from);
    if (!plain || !named) return plain ?? named;
    return plain.at < named.at ? plain : named;
  };
}

/** The text with each recorded paste replaced by what was pasted, trimmed at both ends. A tag with no
 *  matching close (same id) is left as it is.
 *
 *  TWIN: `unwrapPrompt` in cli/beacon.ts cuts the same wrapper off a `UserPromptSubmit` prompt before
 *  it is hashed against a send's receipt. They stay two on purpose: that one takes any id, needs a
 *  labelled close, matches anywhere and keeps the ends, and a change to it moves which prompts match
 *  a receipt. Change the two together when Claude Code changes the wrapper. */
export function unwrapPastes(text: string): string {
  if (!text.includes("<pasted_content ")) return text;
  const firstClose = pasteCloseFinder(pasteCloses(text));
  let out = "";
  let copied = 0;
  for (let at = text.indexOf(PASTE_OPEN); at !== -1; ) {
    PASTE_ID.lastIndex = at + PASTE_OPEN.length;
    const id = at === 0 || text[at - 1] === "\n" ? PASTE_ID.exec(text)?.[0] : undefined;
    const idEnd = at + PASTE_OPEN.length + (id?.length ?? 0);
    if (id === undefined || !text.startsWith('">', idEnd)) {
      at = text.indexOf(PASTE_OPEN, at + 1);
      continue;
    }
    const body = text[idEnd + 2] === "\n" ? idEnd + 3 : idEnd + 2;
    const close = firstClose(id, body);
    if (close === undefined) {
      at = text.indexOf(PASTE_OPEN, at + 1);
      continue;
    }
    const bodyEnd = close.at > body && text[close.at - 1] === "\n" ? close.at - 1 : close.at;
    out += text.slice(copied, at) + text.slice(body, bodyEnd);
    copied = close.end;
    at = text.indexOf(PASTE_OPEN, copied);
  }
  return (out + text.slice(copied)).trim();
}

/**
 * A skill or a command file the person ran (`/greet Bob`), as Claude Code writes it: these tags one after the
 * other and nothing else (2.1.346 and 2.1.358). A message that quotes them has words before, between or after.
 */
const SKILL_ROW =
  /^<command-message>[^<]*<\/command-message>\s*<command-name>\/[^<\s][^<]*<\/command-name>(?:\s*<command-args>([\s\S]*)<\/command-args>)?$/u;
/** What a `!` command printed, both streams in one row. The log holds their `<` as an entity, so a bare one is a person's. */
const BASH_OUTPUT_ROW = /^<bash-stdout>([^<]*)<\/bash-stdout><bash-stderr>([^<]*)<\/bash-stderr>$/u;

/** Whether a string content is a slash command the person ran: a built-in one opens with its name, a skill with its message. */
function isCommand(text: string): boolean {
  if (isEnvelope("command-name", text)) return true;
  const skill = SKILL_ROW.exec(text.trim());
  return skill !== null && skill[1]?.includes("</command-args>") !== true;
}

/** The shell command of a `bash-input` row, or null when the text is no such row. A second open tag makes it a message. */
function shellCommand(text: string): string | null {
  const row = text.trim();
  const [open, close] = ["<bash-input>", "</bash-input>"];
  if (!row.startsWith(open) || !row.endsWith(close) || row.includes(open, open.length)) return null;
  return row.slice(open.length, -close.length).trim();
}

/** One stream of a shell command as it was printed, without the blank lines around it. */
function printed(stream: string): string {
  return stream.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").replace(/^(?:[ \t]*\n)+/u, "").trimEnd();
}

/**
 * Classify a `user` row's string content.
 *
 * Only about half of these are things a human typed — Claude Code reuses the user role as the
 * carrier for injected plumbing. Measured across 60 session logs: 1196 string-content user rows, of
 * which 359 `task-notification`, 82 `local-command-caveat`, 82 `command-name`, 78
 * `local-command-stdout` and 21 `system-reminder` were envelopes rather than speech. Rendering those
 * verbatim as "You" would be actively wrong, so each is handled on its merits:
 *
 *  - `system-reminder` / `local-command-caveat` → DROPPED. Both are addressed to the model, never
 *    shown to the operator in the TUI (the caveat literally says "DO NOT respond to these").
 *  - `command-name` → a slash command the user really did run; shown as `/compact`, args included. A
 *    skill or a command file is the same with `command-message` in front ({@link isCommand}).
 *  - `local-command-stdout` → that command's output. Real, but not speech → a `note`.
 *  - `bash-input` → a shell command the person typed with `!`; shown as they typed it.
 *  - `bash-stdout` (with `bash-stderr` after it in the same row) → what that command printed → a `note`.
 *  - `task-notification` → a background agent finishing. Reduced to its `<summary>` line → a `note`.
 *
 * Returns null for "drop this row entirely".
 */
export function classifyUserText(
  raw: string,
): { role: "user" | "note"; text: string; truncated?: true } | null {
  const text = stripAnsi(raw);

  if (isEnvelope("system-reminder", text)) return null;
  if (isEnvelope("local-command-caveat", text)) return null;

  if (isCommand(text)) {
    const name = inner("command-name", text) ?? "";
    const args = inner("command-args", text) ?? "";
    const line = `${name} ${args}`.trim();
    return line === "" ? null : { role: "user", text: line };
  }

  if (isEnvelope("local-command-stdout", text)) {
    const stdout = inner("local-command-stdout", text) ?? "";
    return stdout === "" ? null : { role: "note", text: stdout };
  }

  const command = shellCommand(text);
  if (command !== null) return command === "" ? null : { role: "user", text: `!${command}` };

  const output = BASH_OUTPUT_ROW.exec(text.trim());
  if (output !== null) {
    const said = [output[1]!, output[2]!].map(printed).filter((stream) => stream !== "").join("\n");
    if (said === "") return null;
    // A note is drawn as Markdown, which would take a diff's `-` and `+` for bullets.
    // Clamp before fencing so a long multi-line output never loses its closing fence.
    if (said.includes("\n")) {
      const clamped = clamp(said, MAX_TEXT_CHARS);
      return clamped.truncated ? { role: "note", text: fenced(clamped.text), truncated: true } : { role: "note", text: fenced(clamped.text) };
    }
    return { role: "note", text: said };
  }

  if (isEnvelope("task-notification", text)) {
    const summary = inner("summary", text);
    return summary ? { role: "note", text: summary } : null;
  }

  const spoken = unwrapPastes(text);
  return spoken.trim() === "" ? null : { role: "user", text: spoken };
}

/**
 * The two sentences a `task-notification` opens its `<result>` with when the report is not in it: the
 * subagent handed it back through SubagentHandback, which the session shows as a message of its own,
 * or it will once its own background work ends. Claude Code 2.1.352 marks the first with a
 * `reportPointer` field on the delivered row; these starts are the fallback for the versions before it
 * (2.1.277 to 2.1.351 wrote 997 such rows with no field, measured 2026-12-23 over 784 local sessions).
 * Only the START is read: a report that merely mentions SubagentHandback is still a report.
 */
const DELIVERED_POINTER_START = "This agent's report was delivered to you as a message from";
const WAITING_POINTER_START = "This agent has not reported yet:";

/** The statuses that end a subagent without a report. A waiting pointer with any other one is still at work. */
const FAILED_STATUSES: ReadonlySet<string> = new Set(["failed", "killed", "stopped"]);

/**
 * What a subagent's `task-notification` brings the session, read at the row that delivers it:
 * - `report`: the summary line and the result, the input the next reply answers. It draws as a note.
 * - `pointer`: the report came by SubagentHandback, which draws as a note of its own, so the
 *   notification draws nothing. It still says how the subagent ended, which the card shows.
 * - `waiting`: the report will come by SubagentHandback, once the subagent's own background work ends.
 *   It draws nothing, and the card stays running unless the status says the subagent ended.
 * - `silent`: nothing to show (no summary, no result). The card still folds, as before.
 */
type SubagentReturn = { readonly kind: "report"; readonly text: string } | { readonly kind: "pointer" | "waiting" | "silent" };

/**
 * The {@link SubagentReturn} of a notification, or null when it is not a subagent's (a background
 * shell task keeps its old handling). `reportPointer` is the delivered row's own field: at the top of
 * a `user` row, inside an attachment's object.
 */
function subagentReturn(raw: string, reportPointer: JsonValue | undefined): SubagentReturn | null {
  const text = stripAnsi(raw);
  if (!isEnvelope("task-notification", text)) return null;
  const taskId = inner("task-id", text);
  if (taskId === null || !isAgentId(taskId)) return null;
  const result = (inner("result", text) ?? "").trim();
  // The sentence before the field: a waiting pointer that ever carries the field is still waiting.
  if (result.startsWith(WAITING_POINTER_START)) return { kind: "waiting" };
  if (asRecord(reportPointer) !== null || result.startsWith(DELIVERED_POINTER_START)) return { kind: "pointer" };
  const report = [(inner("summary", text) ?? "").trim(), result].filter((piece) => piece !== "").join("\n\n");
  return report === "" ? { kind: "silent" } : { kind: "report", text: report };
}

/**
 * The string a `system` / `local_command` row carries, when it is a slash command or that command's
 * output, else null. Only these two envelopes are read: any other `system` row stays bookkeeping.
 * The string goes through {@link classifyUserText}, exactly as the same envelope on a `user` row does.
 */
function localCommandContent(row: RawRow): string | null {
  if (row.subtype !== "local_command" || typeof row.content !== "string") return null;
  const text = stripAnsi(row.content);
  return isEnvelope("command-name", text) || isEnvelope("local-command-stdout", text) ? row.content : null;
}

/**
 * The text of a recap row, `system` / `away_summary`: what Claude Code prints as `※ recap: …` when the person comes
 * back to a session that sat idle (2.1.34x). Its own tail, "(turn off recaps in /config)", is a hint for the
 * terminal and is cut. Null for any other row, and for an empty one.
 */
const RECAP_HINT = "(turn off recaps in /config)";

function awaySummary(row: RawRow): string | null {
  if (row.subtype !== "away_summary" || typeof row.content !== "string") return null;
  let text = stripAnsi(row.content).trimEnd();
  if (text.endsWith(RECAP_HINT)) text = text.slice(0, -RECAP_HINT.length);
  text = text.trim();
  return text === "" ? null : text;
}

/**
 * What Claude Code writes as a `user` row of its own when the person stops a turn: a text block, where a
 * typed message is a string (2.1.346 and 2.1.358). Matched whole, so a message that quotes it stays the
 * person's.
 */
const STOP_MARKS: ReadonlySet<string> = new Set(["[Request interrupted by user]", "[Request interrupted by user for tool use]"]);

/** Whether a row's content is one text block that holds the stop mark and nothing else. */
function isStopMark(content: JsonValue | undefined): boolean {
  return Array.isArray(content) && content.length === 1 && STOP_MARKS.has((firstText(content) ?? "").trim());
}

/** Flatten a `tool_result.content`, which is either a plain string or a list of text blocks. */
function toolResultText(content: JsonValue | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b !== null && typeof b === "object" && !Array.isArray(b) && typeof b.text === "string"
      ? b.text
      : ""))
    .filter(Boolean)
    .join("\n");
}

/**
 * An image block as a URL the phone may load, or `null`.
 *
 * Claude's own image shape, measured over 17 blocks in the 500 newest sessions here:
 * `{ type: "image", source: { type: "base64", media_type, data } }`, png or jpeg. It is NOT pi's
 * `{ data, mimeType }`, which is why the shared resolver is fed the two fields rather than the block.
 * A `source.type` of `url` is refused for pi's reason: a reference this build will not load
 * contributes nothing, rather than a broken <img>. A base64 picture over the cap comes back as a
 * `note` (journal/pi.ts § MAX_INLINE_IMAGE_CHARS), so the caller can say it was left out.
 */
function imageBlock(b: JsonObject): { url: string; mimeType?: string } | { note: string } | null {
  const source = b.source;
  const src = source !== null && typeof source === "object" && !Array.isArray(source) ? source : {};
  const mimeType = typeof src.media_type === "string" ? src.media_type : undefined;
  const image = src.type === "base64" && typeof src.data === "string" ? resolveImage(src.data, mimeType) : null;
  if (image === null || "note" in image) return image;
  return mimeType === undefined ? { url: image.url } : { url: image.url, mimeType };
}

/** What a tool result's pictures come to: the first loadable URL, and a note for each one left out for size. */
interface ResultImage {
  readonly url?: string;
  readonly notes: readonly string[];
}

/**
 * The first loadable image in a `tool_result.content`: what `Read` returns for a picture, and what a
 * screenshot tool returns. A plain-string content has none. Each picture over the cap adds a note.
 */
function toolResultImage(content: JsonValue | undefined): ResultImage {
  const notes: string[] = [];
  let url: string | undefined;
  if (!Array.isArray(content)) return { notes };
  for (const b of content) {
    if (b === null || typeof b !== "object" || Array.isArray(b) || b.type !== "image") continue;
    const image = imageBlock(b);
    if (image === null) continue;
    if ("note" in image) notes.push(image.note);
    else if (url === undefined) url = image.url;
  }
  return url === undefined ? { notes } : { url, notes };
}

/** A `tool` part's answered result — {@link Clamped} plus the error flag and image the result row carried. */
type ToolResult = Clamped & { isError?: boolean; imageUrl?: string; denied?: boolean };

/**
 * An error result that is a REFUSAL, not a failure.
 *
 * Claude marks both with `is_error: true`, so the flag alone cannot tell "the command exited 1" from
 * "the person said no". Only the text can, and these are the phrasings observed in real logs (Claude
 * Code 2.1.146 to 2.1.284). A phrasing this misses degrades to `isError`, which is the old behaviour.
 */
const REFUSED =
  /The user doesn't want to proceed|Request interrupted by user for tool use|user rejected|was rejected|dismissed the question/i;

/** One row's `tool_result` payload, folded onto the call it answers. */
function toolResult(text: string, isError: boolean, image: ResultImage = { notes: [] }): ToolResult {
  const result: ToolResult = clamp(text, MAX_RESULT_CHARS);
  // The note rides after the clamp, so a long result never cuts it off.
  if (image.notes.length > 0) result.text = [result.text, ...image.notes].filter((line) => line !== "").join("\n");
  // Assigned, never conditionally spread: `isError` is ABSENT when false, not `false`.
  if (isError) result.isError = true;
  if (image.url !== undefined) result.imageUrl = image.url;
  if (isError && REFUSED.test(text)) result.denied = true;
  return result;
}

/** The same result with its error flag set or absent, the text untouched. */
function withError(result: ToolResult, isError: boolean): ToolResult {
  const { isError: _was, ...rest } = result;
  return isError ? { ...rest, isError } : rest;
}

/** Whether a joined multi-select answer holds `label` as one whole item, quoted or not. */
function namesItem(joined: string, label: string): boolean {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|, )(?:"${escaped}"|${escaped})(?=, |$)`).test(joined);
}

/**
 * Enrich a classified call from the row's `toolUseResult`, which is where Claude records what the
 * call actually DID rather than what it was asked to do.
 *
 * Only an edit and a command carry anything worth reading there: `structuredPatch` is the diff Claude
 * computed against the file it wrote, and it is strictly better than anything reconstructable from
 * the input. The function MUTATES `call`, which already sits in an emitted entry — the same
 * in-place fold the result text uses, and for the same reason.
 */
function enrichCall(call: ToolCall, raw: JsonValue | undefined): void {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
  if (call.kind === "edit") {
    const patch = raw.structuredPatch;
    if (Array.isArray(patch) && patch.length > 0) {
      const hunks: Hunk[] = [];
      for (const h of patch) {
        if (h === null || typeof h !== "object" || Array.isArray(h)) continue;
        const lines = Array.isArray(h.lines) ? h.lines.filter((l): l is string => typeof l === "string") : [];
        if (lines.length === 0) continue;
        hunks.push({
          header: `@@ -${String(h.oldStart ?? 0)},${String(h.oldLines ?? 0)} +${String(h.newStart ?? 0)},${String(h.newLines ?? 0)} @@`,
          lines,
        });
      }
      if (hunks.length > 0) {
        const all = hunks.flatMap((h) => h.lines);
        call.diff = hunks;
        call.added = all.filter((l) => l.startsWith("+")).length;
        call.removed = all.filter((l) => l.startsWith("-")).length;
      }
    }
    // A Write against nothing is a NEW file. `originalFile` absent or empty says so, and it is the
    // only signal here: the input looks identical either way.
    if (typeof raw.originalFile !== "string" || raw.originalFile === "") call.created = true;
  } else if (call.kind === "execute") {
    const code = raw.exitCode ?? raw.exit_code ?? raw.returnCode;
    if (typeof code === "number" && Number.isFinite(code)) call.exitCode = code;
  } else if (call.kind === "task") {
    if (typeof raw.agentId === "string" && isAgentId(raw.agentId)) {
      call.agentId = raw.agentId;
    }
  } else if (call.kind === "question") {
    // AskUserQuestion's `answers` is an object keyed by the question's own text, one string each:
    // `{"Which fruit?": "Apple"}` (verified in a real 2.1.x log). A multi-select answer is ONE string
    // joining the picks with ", " and quoting only the ones that contain a comma, so it is read back
    // by finding which option labels it names. A free-text "Other" answer names none and stays whole.
    const answers = raw.answers;
    if (answers === null || typeof answers !== "object" || Array.isArray(answers)) return;
    const chosen: string[][] = [];
    for (const q of call.questions) {
      const given = answers[q.question];
      if (typeof given !== "string") return;
      const named = q.multiple ? q.options.map((o) => o.label).filter((l) => namesItem(given, l)) : [];
      chosen.push(named.length > 0 ? named : [given]);
    }
    call.answers = chosen;
  }
}

/** A log line, once JSON.parse has admitted it is an object at all. */
type RawRow = JsonObject;

/** What {@link ClaudeTranscriptSource.followContinuation} compares candidate siblings against. */
type LogStamp = { root: string | null; size: number; mtimeMs: number };

/**
 * Parse a Claude session log into oldest-first turns.
 *
 * PURE — no fs, no clock — so the whole grammar is unit-testable (`bun test`). Unparseable lines are
 * skipped rather than thrown on: a log is appended to live, so the final line can be a partial write,
 * and a tail-read window starts mid-line by construction.
 *
 * `includeSidechains` defaults false: subagent traffic is a different conversation and would swamp
 * the thread you opened.
 */
export function parseClaudeTranscript(
  text: string,
  opts: { includeSidechains?: boolean } = {},
): TranscriptEntry[] {
  return parseWith(createClaudeReducer(opts), text);
}

/**
 * A machine envelope the operator never typed, matched even when it carries attributes.
 *
 * {@link isEnvelope} is an exact `<tag>` test, which is all a `user` row's content needed: the four
 * envelopes that reach THAT branch carry none. The QUEUE carries two that do —
 * `<cross-session-message from="uds:/run/…">` and `<agent-message from="…">` — so it needs the wider
 * test. Both are plumbing Claude Code enqueues on its own behalf.
 */
function opensEnvelope(tag: string, text: string): boolean {
  const open = text.trimStart();
  return open.startsWith(`<${tag}>`) || open.startsWith(`<${tag} `);
}

/**
 * Envelopes that may sit in the queue and are NOT the operator's words.
 *
 * Counted over the 400 newest sessions on one host, 2026-10-01: of 5,738 `enqueue` rows,
 * `<task-notification>` is 4,906, `<cross-session-message …>` 513 and `<agent-message …>` about 16.
 * **286 are plain text** — the human's own. So 95 in 100 queued messages are Claude Code talking to
 * itself, and a queue drawn without this list is a screen of plumbing. Code Mode's `<event …>`, a REPL
 * result for the agent, joined the list on 2026-11-30: 193 of the 216 `enqueue` rows of one session.
 *
 * A DENY list rather than an allow list, deliberately. An allow list of "what a human types" has no
 * end. If Claude Code adds another envelope, one plumbing line appears in the queue row, which is
 * visible and fixable; an allow list would instead hide the operator's own message, which is not.
 */
const QUEUE_ENVELOPES = [
  "task-notification",
  "cross-session-message",
  "agent-message",
  "system-reminder",
  "local-command-caveat",
  "local-command-stdout",
  "command-name",
  "event",
] as const;

/**
 * Plain-text messages Claude Code queues on its own behalf, matched by their EXACT opening words.
 *
 * They carry no envelope, so {@link QUEUE_ENVELOPES} cannot see them, and without this list they are
 * drawn as the operator's own message. Measured 2026-10-08 over the 570 newest sessions on one host:
 * of 1,389 plain-text `enqueue` rows, 49 were `[Cross-session idle notice] "<session>", which you asked
 * to be notified about, is idle now …`, 1 was `[Cross-session delivery notice] Your message to another
 * session was held …`, and 16 were the auto-continuation `Your claude.ai usage limit has reset.
 * Continue the task …`. The idle notice and the usage-limit one land in the transcript as a `user` row
 * with `isMeta` and `promptSource: "system"`, which is Claude Code saying so itself.
 *
 * PREFIXES, EXACT, AND ONLY THESE. The other 1,300-odd plain rows are the human's own words and
 * nothing else in their shape tells them apart, so a guess (any `[`, any sentence that looks
 * automated) would hide a real message, which is the failure {@link QUEUE_ENVELOPES} refuses too.
 * A notice Claude Code adds later shows up as one line in the queue row, visible and fixable.
 */
const QUEUE_NOTICES = [
  "[Cross-session idle notice]",
  "[Cross-session delivery notice]",
  "Your claude.ai usage limit has reset.",
] as const;

/**
 * What a queued message IS, as far as the queue is concerned.
 *
 * `kind` names the plumbing (an envelope tag or a {@link QUEUE_NOTICES} prefix), or is null for the
 * operator's own words. `id` is the identity a later row can be matched on even when Claude Code
 * spells the message differently there (see {@link createQueueTracker}). `text` is what the phone
 * draws, and is null for plumbing.
 */
interface QueueEntry {
  readonly kind: string | null;
  readonly id: string;
  readonly text: string | null;
}

/** How much of a message its identity keeps. Long enough that two different messages differ in it. */
const QUEUE_ID_CHARS = 256;

/** How much raw text {@link readQueueEntry} looks at: room for colour codes and runs of spaces. */
const QUEUE_READ_CHARS = QUEUE_ID_CHARS * 16;

/** How much raw text {@link readQueueEntry} reads for the operator's own words, so a recorded paste's
 *  closing tag is still in the read and {@link unwrapPastes} can take both tags off. */
const QUEUE_PASTE_READ_CHARS = QUEUE_READ_CHARS * 8;

/** ANSI off, whitespace runs to one space, ends trimmed: the spelling-proof form of a message. */
function queueNormal(text: string): string {
  return stripAnsi(text).replace(/\s+/g, " ").trim().slice(0, QUEUE_ID_CHARS);
}

/**
 * Classify one queued message.
 *
 * `classifyUserText` is not reused here and the reason is worth stating: it MAPS plumbing onto
 * something showable — a `task-notification` becomes a `note` carrying its summary, which is right
 * for a turn that already happened and wrong for a queue. Nothing in the queue is a turn yet. The
 * only question is "did the operator type this", and the answer is yes or it is nothing.
 *
 * An envelope's identity is its tag and its BODY, everything after the opening tag. The attributes are
 * left out on purpose: Claude Code rewrites them between the `enqueue` and the `remove` of the same
 * message (measured 2026-10-08, a `<cross-session-message …>` loses its `hop-chain="…"` attribute on
 * the way out, 498 characters in and 461 out), and the body is what stays.
 */
function readQueueEntry(content: string): QueueEntry {
  // Bounded first: the identity reads the first QUEUE_ID_CHARS and the drawn text far fewer, and a
  // delivered turn can be a whole pasted file. Both sides of a match are cut the same way.
  const text = stripAnsi(content.slice(0, QUEUE_READ_CHARS)).trim();
  const tag = QUEUE_ENVELOPES.find((name) => opensEnvelope(name, text));
  if (tag !== undefined) {
    const body = text.slice(text.indexOf(">") + 1);
    return { kind: tag, id: `<${tag}>${queueNormal(body)}`, text: null };
  }
  const notice = QUEUE_NOTICES.find((prefix) => text.startsWith(prefix));
  if (notice !== undefined) return { kind: notice, id: queueNormal(text), text: null };
  // Unwrapped BEFORE the cap, or the tags spend the row's budget. A cut message ends in "…", so the
  // row never reads as the whole of what is waiting. Still bounded, but wider than `text`: a paste's
  // closing tag sits after the whole pasted text, and a read cut short of it leaves both tags in. A
  // paste longer than the wider read keeps its tags, which costs the row its look, never its identity:
  // both sides of a match are cut the same way.
  const queued = unwrapPastes(stripAnsi(content.slice(0, QUEUE_PASTE_READ_CHARS))).trim();
  return {
    kind: null,
    id: queueNormal(queued),
    text:
      queued === ""
        ? null
        : queued.length <= MAX_QUEUED_CHARS
          ? queued
          : `${queued.slice(0, MAX_QUEUED_CHARS - 1).trimEnd()}…`,
  };
}

/** A string content, or the first text block of an array one: what a delivered message says. */
function firstText(content: JsonValue | undefined): string | null {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (block !== null && typeof block === "object" && !Array.isArray(block) && block.type === "text" && typeof block.text === "string") {
      return block.text;
    }
  }
  return null;
}

/**
 * What a delivered `user` turn says, in the words it was QUEUED in.
 *
 * The same text, except for a slash command: queued as `/compact be ready`, it arrives as a
 * `<command-name>/compact</command-name>…<command-args>be ready</command-args>` envelope, which
 * {@link classifyUserText} already reads back into the line the operator typed.
 */
function deliveredAs(said: string): string {
  if (!isCommand(stripAnsi(said))) return said;
  return classifyUserText(said)?.text ?? said;
}

/** One `queued_command` attachment: a message Claude Code took into a turn that was already running. */
interface QueuedCommand {
  /** The message as the attachment carries it: a string, or a list of content blocks (a pasted image). */
  readonly prompt: JsonValue;
  /** Its text, in the words it was queued in, which is what the queue tracker knows it by. */
  readonly text: string;
  /** The operator typed it, and it is a prompt: the only kind that is drawn as a message. */
  readonly drawn: boolean;
  /** The attachment's own time: when the operator sent it, which can be well before the row. */
  readonly timestamp: string | null;
  /** What names this one delivery, so the same attachment can never be drawn twice. */
  readonly key: string | null;
}

/** The `origin` of a subagent's SubagentHandback (`kind: "peer"`, `handback: true`), or null. */
function handbackOrigin(origin: JsonValue | undefined): JsonObject | null {
  const record = asRecord(origin);
  return record !== null && record.kind === "peer" && record.handback === true ? record : null;
}

/**
 * What a hand-back puts on the card, or null when it carries no text: the report alone, or for a `flagged`
 * one the report under Claude Code's security warning. Its own field notes (read in 2.1.358) say `flagged`
 * marks a report auto mode's review blocked or could not judge, delivered under the warning `handbackNote`
 * carries, and ask to show both. `body` holds the same warning over the framed report, so it stands in
 * when the note is missing.
 */
function handbackText(origin: JsonObject): string | null {
  const report = typeof origin.handbackReportText === "string" ? origin.handbackReportText : null;
  const body = typeof origin.body === "string" ? origin.body : null;
  if (origin.flagged !== true || report === null) return report ?? body;
  const note = typeof origin.handbackNote === "string" ? origin.handbackNote.trim() : "";
  return note === "" ? (body ?? report) : `${note}\n\n${report}`;
}

/** A field of an attachment row's own object (`row.attachment.<name>`), or undefined. */
function attachmentField(row: JsonObject, name: string): JsonValue | undefined {
  return asRecord(row.attachment)?.[name];
}

/**
 * The message a `queued_command` attachment row carries, or null for every other attachment.
 *
 * Shape measured 2026-10-08 and again 2026-10-09 over 2,900 rows in the local logs:
 * `{ type: "queued_command", prompt, commandMode, origin: { kind }, source_uuid, delivery_id,
 * timestamp, humanTurn? }`, written right after the `remove` of every message absorbed mid-turn.
 * Four kinds exist. The operator's: `commandMode: "prompt"` with `origin.kind: "human"` (357 rows,
 * 231 of them with `humanTurn: true`; the older ones carry no `origin` at all and `humanTurn` alone).
 * Claude Code's own: `"peer"` (431), and `commandMode: "task-notification"` (2,218). No `bash` mode
 * has been written by any version here, so a `!` command typed while busy has no sample: it stays off
 * screen, as does anything that is not a prompt.
 */
function queuedCommand(row: JsonObject): QueuedCommand | null {
  const attachment = row.attachment;
  if (attachment === null || attachment === undefined || typeof attachment !== "object" || Array.isArray(attachment)) return null;
  if (attachment.type !== "queued_command") return null;
  const text = firstText(attachment.prompt);
  if (text === null || attachment.prompt === undefined) return null;
  const origin = attachment.origin;
  const kind =
    origin !== null && origin !== undefined && typeof origin === "object" && !Array.isArray(origin) ? origin.kind : undefined;
  // The origin names who sent it; `humanTurn` speaks for the rows that predate it. A named origin that
  // is not the operator wins over the flag.
  const human = kind === "human" || (kind === undefined && attachment.humanTurn === true);
  const mode = attachment.commandMode;
  const key = [attachment.delivery_id, attachment.source_uuid, row.uuid].find((id) => typeof id === "string" && id !== "");
  return {
    prompt: attachment.prompt,
    text,
    drawn: human && (mode === undefined || mode === "prompt"),
    timestamp: typeof attachment.timestamp === "string" ? attachment.timestamp : null,
    key: typeof key === "string" ? key : null,
  };
}

/**
 * How much of one queued message the wire carries.
 *
 * Short on purpose, and shorter than {@link MAX_TEXT_CHARS}: this is a reminder of what is waiting,
 * drawn on one row under a working mark, not the message itself. The message arrives as a real row
 * the moment the agent starts on it, and that row carries the whole thing: a `user` turn after a
 * `dequeue`, a `queued_command` attachment after a `remove` (`absorbed_mid_turn`), which
 * {@link queuedCommand} turns into a user turn here, because Claude Code writes no `user` row for it.
 */
const MAX_QUEUED_CHARS = 200;

/**
 * THE MESSAGE QUEUE, as Claude Code records it. `RowReducer.queued`'s one real implementation.
 *
 * FOUR OPERATIONS, and the row shapes are measured over 19,000-odd `queue-operation` rows in the 570
 * newest sessions here (2026-10-08):
 *
 *   `enqueue`  `content` — the message. Every row carried one until 2026-11-14: a message queued
 *              while a compaction runs is an `enqueue` with NO `content` (2.1.323, two of 209 rows in
 *              one session). It takes its place like any other, with no words; {@link
 *              QueueTracker.unnamed} counts it so the window can name it from Collie's receipt.
 *   `dequeue`  NO `content` at all. It says one came off, never which.
 *   `remove`   `content` and a `reason`: `absorbed_mid_turn`, `delivered_to_agent` or, once,
 *              `agent_stopped`. All mean it left the queue. 560 rows from older Claude Code carry
 *              neither content nor reason.
 *   `popAll`   the whole queue is gone (back into the input box).
 *
 * The queue is ONE FIFO of the operator's words and Claude Code's own plumbing, so EVERY enqueue takes
 * a place, plumbing too: a contentless `dequeue` takes whatever is at the front. A background task
 * finishing enqueues a `<task-notification>` and dequeues it a few milliseconds later; if only the
 * operator's own words held places, that dequeue would pop THEIR message off the list while Claude
 * Code still shows it waiting. Plumbing holds its place and is never drawn.
 *
 * ONE DEQUEUE IS NOT THE FRONT. In Code Mode, Claude Code enqueues each REPL result as an `<event …>`
 * and the Poll tool takes it the moment it is queued, wherever it stands, with the same contentless
 * `dequeue` (measured 2026-11-30 on 2.1.332, 1,406 of them over 48 sessions). So a `dequeue` on the
 * queue row right after an `<event>`'s `enqueue` takes that event, not the front: taking the front left the
 * event drawn as the operator's words for good and cleared a message still waiting.
 *
 * A PLACE THAT IS NEVER CLEARED IS THE WORST FAULT HERE, because it sits at the front and every later
 * `dequeue` pops it instead of the message that really left, so a delivered message reads "waiting"
 * for the rest of the session. So a place is cleared by whichever of these finds it first:
 *
 *  1. A `remove`, matched in three steps: the exact content; then the same {@link readQueueEntry} `id`,
 *     which survives Claude Code rewriting an envelope's attributes; then, for plumbing only, the
 *     OLDEST place of the same kind. The operator's words that match nothing take the oldest place
 *     with no words, when there is one (an `enqueue` with no content cannot be matched any other way). The last step never takes the operator's words, and a `remove`
 *     of the operator's words that matches nothing leaves the queue alone (the window opened after
 *     its enqueue, which is ordinary).
 *  2. THE DELIVERY ITSELF. Every message that leaves the queue shows up again as a row: a
 *     `queued_command` attachment after a `remove`, a `user` turn after a `dequeue`. That row clears
 *     the place with the same `id` when the queue rows missed it — a contentless `remove`, or a
 *     `dequeue` that took a stale front instead. A message that left through a queue row is noted for
 *     {@link DEPARTED_TTL} operations, so its own delivery row is not mistaken for a second copy of it
 *     still waiting.
 *
 * WHAT THIS GETS WRONG, AND IN WHICH DIRECTION. A window that opened between an enqueue and its
 * dequeue pops the wrong front, and the plumbing fallback can take a different notice than the one
 * named, so the answer can be short. It is long only by one row: if that `dequeue` after an
 * `<event>` took the operator's words instead (never seen), they stay until their own `user` turn
 * clears them (step 2). Otherwise every item on it came off an `enqueue` row this reducer actually
 * read and has not been seen delivered. See `RowReducer.queued` for why short is the side to be wrong on.
 */
interface QueueTracker {
  /** Fold one `queue-operation` row in. Anything unrecognised leaves the queue alone. */
  readonly apply: (row: JsonObject) => void;
  /** Fold in the text of a row that shows a queued message REACHED the agent (see step 2 above). */
  readonly delivered: (content: string) => void;
  /** A SNAPSHOT, so a later `push` cannot change what a caller is holding. */
  readonly queued: () => readonly string[];
  /** How many places came from an `enqueue` with no content: a message waits, its words are not in the log. */
  readonly unnamed: () => number;
  /** The queue for a take-back: the person's words whole, and the numbered moves (RowReducer.queueMark). */
  readonly mark: () => QueueMark;
}

/** One place in the queue: a {@link QueueEntry} and the raw key an exact `remove` names it by. */
interface QueueSlot extends QueueEntry {
  /** The raw `content`, bounded so a huge envelope costs little. */
  readonly raw: string;
  /** The `enqueue` carried no content: a place with no words (a message queued during a compaction). */
  readonly blind: boolean;
  /** The person's words whole, for a take-back ({@link wholeQueued}); null for plumbing and for words it cannot give whole. */
  readonly whole: string | null;
}

/**
 * The longest text a take-back gives back. The box is emptied with the profile's clear key, at most
 * twelve batches of 256 keys (bridge/surface/clear.ts), so a longer text could not be cleared whole.
 */
const TAKE_MAX_CHARS = 3000;

/** A picture's marker, as Claude Code writes it into a queued message (`liftedSpelling`'s grammar). */
const IMAGE_MARKER = /\[Image #\d+\]/u;

/**
 * A queued message's words whole, as the person would edit them, or null when the log cannot give them
 * whole: plumbing, a place with no words, a recorded paste (the box holds a marker for it, not its text),
 * a picture (its marker is no text the composer could send back), or a text past {@link TAKE_MAX_CHARS}.
 */
function wholeQueued(content: JsonValue | undefined): string | null {
  if (typeof content !== "string") return null;
  if (readQueueEntry(content).kind !== null) return null;
  const text = stripAnsi(content).trim();
  if (text === "" || text.length > TAKE_MAX_CHARS) return null;
  if (text.includes(PASTE_OPEN) || IMAGE_MARKER.test(text)) return null;
  return text;
}

/**
 * How many places the tracker holds, plumbing included.
 *
 * Past {@link QUEUE_MAX} on purpose: the answer is bounded to the newest QUEUE_MAX of the operator's
 * own words, but a place that fell off early would make a later `dequeue` pop a message that is still
 * waiting. The bound is only there because the file is written by a process we do not control.
 */
const QUEUE_SLOTS_MAX = QUEUE_MAX * 4;

/**
 * How many queue operations a message that left stays noted, waiting for its own delivery row.
 *
 * Measured 2026-10-08: that row follows within a few rows (a `remove` row per absorbed message, then
 * one attachment each), so this is far past real and only stops a note outliving its meaning. A note
 * that outlives it can only make one later delivery row clear nothing, the short direction.
 */
const DEPARTED_TTL = QUEUE_MAX * 2;

function slotKey(content: string): string {
  return `${content.length}:${content.slice(0, QUEUE_ID_CHARS)}`;
}

/** A queue move that took or added `slot`: the person's words moved when the slot was theirs (a place with no words is theirs too). */
function slotMove(slot: QueueSlot | undefined): QueueMove["kind"] {
  return slot === undefined || slot.kind !== null ? "plumbing" : "words";
}

function createQueueTracker(): QueueTracker {
  let queue: QueueSlot[] = [];
  // Messages that left through a queue row, with the operation count they left at (step 2 above).
  let departed: { id: string; at: number }[] = [];
  let clock = 0;
  // The moves a take-back ties its proof to (RowReducer.queueMark): numbered, the newest kept.
  let moves = 0;
  let recent: QueueMove[] = [];
  // The place the queue row just before added, when that row was an `enqueue`; null after any other one.
  let justQueued: QueueSlot | null = null;
  const moved = (kind: QueueMove["kind"], words: string | null = null): void => {
    moves += 1;
    recent.push({ n: moves, kind, words });
    if (recent.length > QUEUE_MOVES_KEPT) recent = recent.slice(-QUEUE_MOVES_KEPT);
  };

  const depart = (slot: QueueSlot | undefined): void => {
    if (slot === undefined) return;
    departed.push({ id: slot.id, at: clock });
    if (departed.length > QUEUE_SLOTS_MAX) departed.shift();
  };

  const removeAt = (content: string): number => {
    // 1. Exact. `findIndex`, so a message queued twice loses ONE copy (a filter would drop both).
    const raw = slotKey(content);
    const exact = queue.findIndex((slot) => slot.raw === raw);
    if (exact !== -1) return exact;
    // 2. Same identity, which survives an envelope's attributes being rewritten.
    const entry = readQueueEntry(content);
    const same = queue.findIndex((slot) => slot.id === entry.id);
    if (same !== -1 || entry.kind === null) return same;
    // 3. Plumbing only: the oldest place of the same kind. Never the operator's words.
    return queue.findIndex((slot) => slot.kind === entry.kind);
  };

  return {
    apply(row) {
      clock += 1;
      const fresh = justQueued;
      justQueued = null;
      departed = departed.filter((note) => clock - note.at <= DEPARTED_TTL);
      const op = row.operation;
      const content = row.content;
      if (op === "enqueue") {
        const text = typeof content === "string" ? content : "";
        const slot: QueueSlot = { ...readQueueEntry(text), raw: slotKey(text), blind: typeof content !== "string", whole: wholeQueued(content) };
        queue.push(slot);
        justQueued = slot;
        moved(slotMove(slot));
        if (queue.length > QUEUE_SLOTS_MAX) queue.shift();
      } else if (op === "dequeue") {
        // Code Mode's Poll takes the `<event>` the row before queued, wherever it stands (header above).
        const at = fresh?.kind === "event" ? queue.lastIndexOf(fresh) : -1;
        const slot = at !== -1 ? queue.splice(at, 1)[0] : queue.shift();
        moved(slotMove(slot));
        depart(slot);
      } else if (op === "remove") {
        // A `remove` with no content (older Claude Code) names nothing; its delivery row settles it. Whose
        // message left is not known, so a take-back reads it as the person's.
        if (typeof content !== "string") {
          moved("words");
          return;
        }
        const at = removeAt(content);
        if (at !== -1) {
          const slot = queue.splice(at, 1)[0];
          moved(slotMove(slot));
          depart(slot);
          return;
        }
        // The operator's words that match no place: when a place with no words waits, it is that one
        // (its enqueue named nothing to match), so it goes and never sits at the head for the next
        // `dequeue` to take instead of the message really at the front. Plumbing never takes it.
        if (readQueueEntry(content).kind !== null) {
          moved("plumbing");
          return;
        }
        moved("words");
        const blind = queue.findIndex((slot) => slot.blind);
        if (blind !== -1) depart(queue.splice(blind, 1)[0]);
      } else if (op === "popAll") {
        // The row names what went back when it carries `content` (measured 2026-11-22: 14 of 22 rows did,
        // each one the message that was waiting); the take-back compares it with the queue it read.
        moved("back", typeof content === "string" ? stripAnsi(content).trim() : null);
        queue = [];
        departed = [];
      } else {
        // An operation this reducer does not know leaves the queue alone, and a take-back cannot tie its proof across it.
        moved("words");
      }
    },
    delivered(content) {
      // Every `user` turn comes through here, so the common case, no queue at all, costs nothing.
      if (queue.length === 0 && departed.length === 0) return;
      const { id } = readQueueEntry(content);
      if (id === "") return;
      const noted = departed.findIndex((note) => note.id === id);
      if (noted !== -1) {
        departed.splice(noted, 1);
        return;
      }
      const at = queue.findIndex((slot) => slot.id === id);
      if (at === -1) return;
      moved(slotMove(queue[at]));
      queue.splice(at, 1);
    },
    queued: () => queue.flatMap((slot) => (slot.text === null ? [] : [slot.text])).slice(-QUEUE_MAX),
    unnamed: () => queue.filter((slot) => slot.blind).length,
    mark: () => {
      const mine = queue.filter((slot) => slot.kind === null);
      const texts = mine.every((slot) => slot.whole !== null) ? mine.map((slot) => slot.whole!) : null;
      return { moves, texts, recent: [...recent] };
    },
  };
}

/**
 * Every row type and content-block type this adapter has MET, rendered or dropped (`reduce.ts` §
 * "what a reducer reports about what it could not read"). Anything else is counted and named.
 *
 * Measured on 2026-09-30 over the 500 newest session files in `~/.claude/projects`, which is the
 * whole inventory those files carry; `continued-in` and `summary` are added from the grammar above,
 * which reads both and which older logs carry.
 *
 * `image` is READ, into the same `TranscriptPart` place pi's adapter fills, so a pasted picture now
 * reaches the phone. It was listed here while it was dropped, which is why the tally never counted it.
 *
 * There is no role list: Claude decides a row's kind with the row's own `type`, and `message.role`
 * merely repeats it (measured: `user` and `assistant`, nothing else, in 84,525 rows). Nothing here
 * dispatches on it, so there is nothing it could fail to recognise.
 */
const CLAUDE_KNOWN: KnownTypes = {
  rows: [
    // Speech, and the two rows the grammar above reads for something other than speech.
    "user",
    "assistant",
    "continued-in",
    "summary",
    // Bookkeeping, in the order the 2026-09-30 sweep counted it.
    "attachment",
    "queue-operation",
    "last-prompt",
    "atis-latch",
    "system",
    "mode",
    "permission-mode",
    "custom-title",
    "agent-name",
    "ai-title",
    "file-history-snapshot",
    "file-history-delta",
    "cost-state",
    "fork-context-ref",
    "started",
    "result",
    "launched",
  ],
  roles: [],
  parts: ["text", "thinking", "tool_use", "tool_result", "image"],
};

/**
 * The same reading, one row at a time (see `reduce.ts`).
 *
 * The loop this replaces was already a reducer wearing a `for`: `pendingTools` was carried across
 * rows, and a `tool_result` MUTATED a part inside a turn the loop had already pushed. So the state a
 * reducer needs is the state the loop always kept, and the only genuinely new thing here is that the
 * mutation gets REPORTED — under a tail that turn is on somebody's screen.
 */
export function createClaudeReducer(opts: { includeSidechains?: boolean } = {}): RowReducer {
  // tool_use id → the part awaiting its result and the turn it went out in, so a `tool_result` row
  // lands on the call that made it and can name where that call is drawn.
  const pendingTools = new Map<string, PendingTool>();
  // `async_launched` Agent calls awaiting their `<task-notification>`, keyed by both `tool_use_id`
  // and `agentId` so a completion or a resumed notification folds its report back onto the card.
  const asyncTasks = new Map<string, PendingTool>();
  // Where a card's result came from, held beside it because the wire has no field for it. A hand-back and
  // its pointer arrive in either order, and the pointer is read up to three times (enqueue, remove,
  // delivery), so each gives the card one thing: the hand-back its text, the newest pointer its status.
  const handbackResults = new WeakSet<ToolResult>(); // the text is a hand-back's report
  const pointerFailures = new WeakSet<ToolResult>(); // the failure is a pointer's
  // What this reducer met and had no branch for, asked for once per session by the canary.
  const unknown = createUnknownCounter(CLAUDE_KNOWN);
  // The message queue, which is state and not a turn — one per generation, thrown away with the
  // reducer when a window resets (`journal/live.ts` § rebuild).
  const queue = createQueueTracker();
  // The deliveries already drawn as a message, newest last. A `queued_command` attachment draws once,
  // however often the same row is read (a tail that overlaps, a log copied into a fork).
  const absorbedDrawn = new Set<string>();
  // Whether a delivery with this identity draws now: false when it already drew. No identity draws
  // every time, as before.
  const firstDraw = (key: string | null): boolean => {
    if (key === null) return true;
    if (absorbedDrawn.has(key)) return false;
    absorbedDrawn.add(key);
    if (absorbedDrawn.size > QUEUE_SLOTS_MAX) {
      const oldest = absorbedDrawn.values().next();
      if (!oldest.done) absorbedDrawn.delete(oldest.value);
    }
    return true;
  };

  // A nested `function` rather than a method on the returned object: the body below is the old loop
  // body at the indentation it always had, so this refactor is readable as the move it is.
  function push(line: string): Reduction {
    const entries: TranscriptEntry[] = [];
    const changed = new Set<string>();
    if (line.trim() === "") return NO_CHANGE;
    let parsed: JsonValue;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue by construction — string/number/boolean/null or
      // an array/object of those. Naming it here is what keeps every field read below checked.
      parsed = JSON.parse(line) as JsonValue;
    } catch {
      return NO_CHANGE; // partial trailing write, or the clipped first line of a tail read
    }
    // A line that parses to a scalar (or a bare `null`, which used to reach `.type` and THROW) has
    // no row shape at all — skip it exactly as an unparseable line is skipped.
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return NO_CHANGE;
    const row: RawRow = parsed;
    // `isMeta`: the operator did not write this row. Measured on Claude Code 2.1.146 to 2.1.283, a
    // meta row that also carries `promptSource: "system"` is a prompt Claude sent on its own: another
    // session's message, a scheduled or /loop wake-up, the continuation after a usage limit. The
    // turn after it answers it, so it stays, as a note and never as "You". Every other meta row is
    // addressed to the model (a skill body, an image's source path, a caveat) and is dropped.
    if (row.isMeta === true && row.promptSource !== "system") return NO_CHANGE;
    const type = row.type;
    // At the READ, not in the branch that declined: `CLAUDE_KNOWN.rows` holds every name below and
    // the counter drops those, so a type nobody has listed is the one thing that lands in the tally.
    unknown.row(type);
    // Put a result on a card, and name the turn it is in when that changed what the card shows. Returns
    // the result the card holds, which is the old one when the new one says the same.
    const settle = (target: PendingTool, next: ToolResult): ToolResult => {
      const prev = target.part.result;
      if (prev !== undefined && prev.text === next.text && prev.isError === next.isError) return prev;
      target.part.result = next;
      changed.add(target.uuid);
      return next;
    };
    const foldTaskNotification = (raw: string, returned: SubagentReturn | null): Reduction | null => {
      const clean = stripAnsi(raw);
      if (!isEnvelope("task-notification", clean)) return null;
      const toolUseId = inner("tool-use-id", clean);
      const taskId = inner("task-id", clean);
      const taskTarget =
        (toolUseId !== null ? asyncTasks.get(toolUseId) : undefined) ??
        (taskId !== null ? asyncTasks.get(taskId) : undefined);
      if (taskTarget === undefined) return null;
      const status = inner("status", clean);
      const summary = inner("summary", clean);
      const waiting = returned?.kind === "waiting";
      // Still at work: no result, so the card stays running until the hand-back.
      if (waiting && (status === null || !FAILED_STATUSES.has(status))) return NO_CHANGE;
      // A subagent that ended while waiting has no report to point at, so its summary says what happened.
      const report = (waiting ? null : inner("result", clean)) ?? summary ?? "";
      const isError = status !== null && status !== "completed";
      if (returned?.kind !== "pointer" && !waiting) {
        settle(taskTarget, toolResult(report, isError));
        return reduction(entries, changed);
      }
      // A pointer never replaces a report the hand-back put here, only its status. With no hand-back on
      // the card, the pointer's own words stand in until one comes (`foldHandback`), or for good.
      const prev = taskTarget.part.result;
      const handedBack = prev !== undefined && handbackResults.has(prev);
      const held = settle(taskTarget, handedBack ? withError(prev, isError) : toolResult(report, isError));
      if (handedBack) handbackResults.add(held);
      if (isError) pointerFailures.add(held);
      return reduction(entries, changed);
    };
    // A subagent's hand-back carries its report: the card of the call that started it shows it, matched by
    // the agent id (`origin.from`), as a notification is by its `<task-id>`. The newest return wins. A
    // failure a pointer reported stays: that pointer may have come first, and only the next one clears it.
    const foldHandback = (origin: JsonObject): void => {
      const target = typeof origin.from === "string" ? asyncTasks.get(origin.from) : undefined;
      const report = handbackText(origin);
      if (target === undefined || report === null) return;
      const prev = target.part.result;
      const failed = prev !== undefined && pointerFailures.has(prev);
      const held = settle(target, withError(toolResult(stripAnsi(report), false), failed));
      handbackResults.add(held);
      if (failed) pointerFailures.add(held);
    };
    // A note on a row Claude Code wrote to the model, not to the person: a subagent's return.
    const drawNote = (from: RawRow, ts: string, text: string): Reduction => {
      entries.push({ uuid: typeof from.uuid === "string" ? from.uuid : "", ts, role: "note", parts: [{ kind: "text", ...clamp(text, MAX_TEXT_CHARS) }] });
      return reduction(entries, changed);
    };
    // The one bookkeeping row that is READ rather than merely counted, and it makes no turn: what the
    // operator has typed and the agent has not started on. See {@link createQueueTracker}.
    if (type === "queue-operation") {
      queue.apply(row);
      if (typeof row.content === "string") {
        const folded = foldTaskNotification(row.content, subagentReturn(row.content, undefined));
        if (folded !== null) return folded;
      }
      return NO_CHANGE;
    }
    // A message absorbed into a running turn leaves this attachment right after its `remove`: proof
    // it reached the agent, which clears its place if the `remove` missed it (createQueueTracker § 2).
    //
    // And it is the ONLY record of what the operator said. Claude Code 2.1.291 writes no `user` turn
    // for a message taken mid-turn (`absorbed_mid_turn`, always after "Send now"), so the operator's
    // own, `commandMode: "prompt"` from a human, is read below as the user turn it stands for. The
    // other origins (`task-notification`, `peer`) stay off screen, as before.
    let absorbed: QueuedCommand | null = null;
    if (type === "attachment") {
      const command = queuedCommand(row);
      if (command === null) return NO_CHANGE;
      queue.delivered(command.text);
      if (!command.drawn) {
        const at = command.timestamp ?? (typeof row.timestamp === "string" ? row.timestamp : "");
        const hidden = row.isSidechain === true && !opts.includeSidechains;
        // A subagent's hand-back taken mid-turn: the report the next reply answers, drawn as the note the
        // same hand-back draws when it arrives as a `user` row. Other sessions' messages stay off screen.
        const handback = handbackOrigin(attachmentField(row, "origin"));
        if (handback !== null) {
          foldHandback(handback);
          if (hidden || !firstDraw(command.key)) return reduction(entries, changed);
          return drawNote(row, at, stripAnsi(command.text));
        }
        // A subagent's return taken mid-turn is still the input the reply answers: a note, once.
        const returned = subagentReturn(command.text, attachmentField(row, "reportPointer"));
        const folded = foldTaskNotification(command.text, returned);
        if (returned?.kind !== "report" || hidden || !firstDraw(command.key)) return folded ?? NO_CHANGE;
        return drawNote(row, at, returned.text);
      }
      // ONE message, ONE row. The identity is Claude Code's own `delivery_id`, then `source_uuid`; the
      // row's `uuid` also keys the turn on the wire, so a replay would only replace it in place.
      if (!firstDraw(command.key)) return NO_CHANGE;
      absorbed = command;
    }
    // EVERYTHING ELSE IS BOOKKEEPING, and it is a long list. Measured over 462 real session files on
    // 2026-09-30: `attachment`, `last-prompt`, `atis-latch`, `file-history-snapshot`, `mode`,
    // `permission-mode`, `ai-title`, `cost-state`, and `system` with subtypes
    // `turn_duration` and `stop_hook_summary`. None of it is conversation and all of it would be
    // noise on a phone. That list is a sample of the kinds; the COMPLETE inventory, including the
    // rows the 2026-09-30 sweep found and this sentence predates, is `CLAUDE_KNOWN` above.
    //
    // The one row anybody has argued for is `system` / `subtype: "compact_boundary"`, 281 of them
    // across those files, which is where Claude's own UI draws its compaction divider. It stays
    // dropped, and the reason is the pairing: those 281 boundaries come with exactly 281 `user` rows
    // carrying `isCompactSummary`, which this reducer keeps and gives `role: "summary"`. So a
    // compaction is already visible and already set apart from speech; the boundary row would add a
    // second mark for the same event, and widening this gate to admit it means admitting a subtype
    // test into the one line that keeps 1,060 `attachment` rows off the screen.
    //
    // One `system` row is the exception, and it is not bookkeeping: `local_command`. Claude Code writes
    // a slash command run as a `user` row (`/compact`) or, for others, as a `system` row
    // (`/subtask`, `/rename`, `/model`, `/color`, `/resume`, `/cd`, `/memory`, `/context`: 282 command
    // rows and 319 stdout rows across the local logs on 2026-10-08). Same envelope, other carrier, and
    // never both for one run (the two `/model` pairs found were separate runs minutes apart), so it is
    // read through the `user` path below and cannot show twice.
    //
    // A second `system` row is speech too: `away_summary`, the recap Claude Code writes to the person when they come
    // back to an idle session. It is the agent's text, so it is an `assistant` turn, and its part is marked `recap`
    // so Chat can set it apart from a reply.
    const recap = type === "system" ? awaySummary(row) : null;
    if (recap !== null) {
      if (row.isSidechain === true && !opts.includeSidechains) return NO_CHANGE;
      const at = typeof row.timestamp === "string" ? row.timestamp : "";
      const id = typeof row.uuid === "string" ? row.uuid : "";
      entries.push({ uuid: id, ts: at, role: "assistant", parts: [{ kind: "text", ...clamp(recap, MAX_TEXT_CHARS), recap: true }] });
      return reduction(entries, changed);
    }
    const systemCommand = type === "system" ? localCommandContent(row) : null;
    if (type !== "user" && type !== "assistant" && systemCommand === null && absorbed === null) return NO_CHANGE;
    if (row.isSidechain === true && !opts.includeSidechains) return NO_CHANGE;

    let content: JsonValue | undefined;
    if (absorbed !== null) {
      content = absorbed.prompt;
    } else if (systemCommand !== null) {
      content = systemCommand;
    } else {
      const message = row.message;
      if (message === null || message === undefined || typeof message !== "object" || Array.isArray(message)) return NO_CHANGE;
      content = message.content;
    }
    // A `user` turn is how a dequeued message reaches the agent, so it clears that message's place if
    // the `dequeue` took another (createQueueTracker § 2). Not one the operator typed straight into an
    // idle prompt (`promptSource: "typed"`): that one never sat in the queue.
    if (absorbed === null && type === "user" && row.isSidechain !== true && row.promptSource !== "typed") {
      const said = firstText(content);
      if (said !== null) queue.delivered(deliveredAs(said));
    }
    // The block walk below is an `else if` chain over four types; this is where a fifth is counted.
    noteBlockTypes(unknown, content);
    const uuid = typeof row.uuid === "string" ? row.uuid : "";
    // An absorbed message keeps the time it was SENT at, which is the attachment's own; its row is
    // written later, once the running tool has returned.
    const ts = absorbed?.timestamp ?? (typeof row.timestamp === "string" ? row.timestamp : "");
    const parts: TranscriptPart[] = [];
    // Set by a `user` row that is not the operator's speech: a prompt Claude sent on its own (the
    // only meta row left here), or string content that turns out to be injected plumbing.
    const handback = type === "user" ? handbackOrigin(row.origin) : null;
    if (handback !== null) foldHandback(handback);
    let roleOverride: "note" | undefined = row.isMeta === true ? "note" : undefined;

    if (typeof content === "string") {
      // A subagent's return draws as a note on the row that delivered it, beside the fold onto its card;
      // one that only points at a hand-back draws nothing, since the hand-back is the note.
      const returned = subagentReturn(content, row.reportPointer);
      const folded = foldTaskNotification(content, returned);
      if (returned?.kind === "report") {
        roleOverride = "note";
        parts.push({ kind: "text", ...clamp(returned.text, MAX_TEXT_CHARS) });
      } else if (returned !== null) {
        return folded ?? NO_CHANGE;
      } else {
        if (folded !== null) return folded;
        // A string content is the HUMAN-turn carrier — but Claude Code also routes injected plumbing
        // through it, so classify before believing it (see classifyUserText).
        const classified = classifyUserText(content);
        if (classified === null) return NO_CHANGE;
        if (classified.role === "note") roleOverride = "note";
        // Pre-fenced bash output was already clamped inside classifyUserText so its closing fence stays intact.
        parts.push(
          classified.truncated
            ? { kind: "text", text: classified.text, truncated: true }
            : classified.role === "note" && classified.text.startsWith("```\n") && classified.text.endsWith("\n```")
              ? { kind: "text", text: classified.text }
              : { kind: "text", ...clamp(classified.text, MAX_TEXT_CHARS) },
        );
      }
    } else if (Array.isArray(content)) {
      for (const b of content) {
        // A `continue` over the BLOCK, not the row: the other blocks of this turn still count.
        if (b === null || typeof b !== "object" || Array.isArray(b)) continue;
        if (b.type === "text" && typeof b.text === "string") {
          if (b.text.trim() !== "") {
            const text = type === "user" || absorbed !== null ? unwrapPastes(stripAnsi(b.text)) : stripAnsi(b.text);
            if (text.trim() !== "") parts.push({ kind: "text", ...clamp(text, MAX_TEXT_CHARS) });
          }
        } else if (b.type === "thinking" && typeof b.thinking === "string") {
          if (b.thinking.trim() !== "") {
            const thinking = clamp(stripAnsi(b.thinking), MAX_TEXT_CHARS);
            // A row with `thinkingDisplay: "updates"` holds a progress line Claude Code prints to the person
            // as its own row (`● … · summary`), not reasoning (TranscriptPart § thinking).
            parts.push(row.thinkingDisplay === "updates" ? { kind: "thinking", ...thinking, update: true } : { kind: "thinking", ...thinking });
          }
        } else if (b.type === "image") {
          const image = imageBlock(b);
          if (image === null) continue;
          // A picture over the cap becomes a text line, so the person sees it was left out.
          if ("note" in image) parts.push({ kind: "text", text: image.note });
          else parts.push({ kind: "image", ...image });
        } else if (b.type === "tool_use") {
          const name = typeof b.name === "string" ? b.name : "tool";
          const summary = summarizeToolInput(b.input);
          const part: Extract<TranscriptPart, { kind: "tool" }> = {
            kind: "tool",
            name,
            summary,
            call: classifyToolCall(name, b.input, summary),
          };
          if (typeof b.id === "string") {
            part.id = b.id;
            // The turn is named here, before it exists, because `uuid` is read off the row above and
            // the part is already the object the turn will carry. `rememberPending` is what keeps an
            // orphan call from growing this map for the life of a session.
            rememberPending(pendingTools, b.id, { part, uuid });
          }
          parts.push(part);
        } else if (b.type === "tool_result") {
          // Fold onto the call that produced it. The awaited part is MUTATED in place — it already
          // sits in an emitted entry, which is exactly why results attach without reordering anything.
          const id = typeof b.tool_use_id === "string" ? b.tool_use_id : "";
          const target = pendingTools.get(id);
          // Tool output routinely carries colour codes (any command run through a shell) — strip
          // them, since this view renders text nodes rather than interpreting escapes.
          const resultText = stripAnsi(toolResultText(b.content));
          const image = toolResultImage(b.content);
          if (target) {
            pendingTools.delete(id);
            // `toolUseResult` rides on the ROW, not on the content block: it is Claude's own record of
            // what the call did, and it is the only place a diff, an exit code or an agentId appears.
            if (target.part.call) enrichCall(target.part.call, row.toolUseResult);
            const tur = row.toolUseResult;
            const asyncLaunch =
              target.part.call?.kind === "task" &&
              tur !== null &&
              tur !== undefined &&
              typeof tur === "object" &&
              !Array.isArray(tur) &&
              (tur.status === "async_launched" || tur.isAsync === true);
            if (asyncLaunch) {
              // An `async_launched` subagent is still running: its `tool_result` is internal launch
              // metadata, and the real report arrives in `<task-notification>`. Keep `result` absent
              // so the card shows `running` until the notification folds in.
              if (id !== "") rememberPending(asyncTasks, id, target);
              const aid = target.part.call?.kind === "task" ? target.part.call.agentId : undefined;
              if (aid !== undefined) rememberPending(asyncTasks, aid, target);
            } else {
              target.part.result = toolResult(resultText, b.is_error === true, image);
            }
            // The mutation above landed in a turn that went out rows ago. Name it.
            changed.add(target.uuid);
          } else if (resultText.trim() !== "" || image.url !== undefined || image.notes.length > 0) {
            // Orphan result (its call fell outside a tail-read window) — keep it, unattached, so the
            // window never silently drops output.
            parts.push({
              kind: "tool",
              name: "result",
              summary: "",
              result: toolResult(resultText, b.is_error === true, image),
            });
          }
        }
      }
    }

    // A row with nothing to SHOW, which is not the same as a row that did nothing: the common case
    // here is a `tool_result` row whose result folded onto a call in an earlier turn, so it adds no
    // turn of its own and has still changed one. `NO_CHANGE` here would drop that report on the floor
    // and leave the folded result invisible to a tail, which is the one fault this spec exists to fix.
    if (parts.length === 0) return reduction(entries, changed);
    if (type === "user" && isStopMark(content)) roleOverride = "note";
    const role: TranscriptEntry["role"] =
      row.isCompactSummary === true
        ? "summary"
        : type === "assistant"
          ? "assistant"
          : (roleOverride ?? "user");
    entries.push({ uuid, ts, role, parts });
    return reduction(entries, changed);
  }

  return { push, unknowns: unknown.tally, queued: queue.queued, unnamedQueued: queue.unnamed, queueMark: queue.mark };
}

/**
 * The uuid of a log's first entry — its conversation ROOT.
 *
 * Claude Code does not keep one file per conversation. Resuming a session (and `/fork`, and
 * promotion to a background job) COPIES the whole thread into a fresh `<new-uuid>.jsonl` and
 * continues there, while Herdr keeps reporting whichever id the agent last announced. Observed live:
 * Herdr named a log frozen at 18:12 while the conversation had been continuing in a different file
 * until 20:59 — nearly three hours of history simply invisible.
 *
 * Every copy preserves the original first entry, so the root uuid identifies the lineage: three logs
 * of one conversation all began `bcb07539-…`, while unrelated sessions in the same directory each had
 * their own. Exported for the tests.
 */
export function conversationRoot(text: string): string | null {
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      // SAFETY: JSON.parse output is a JsonValue by construction (see parseClaudeTranscript).
      const row = JSON.parse(line) as JsonValue;
      if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
      if (typeof row.uuid === "string" && row.uuid !== "") return row.uuid;
    } catch {
      continue; // a clipped/partial line — keep looking
    }
  }
  return null;
}

/** Enough hops for any real chain of hand-overs; a bound so a cycle, or a planted chain, cannot spin a poll. */
const MAX_HAND_OVERS = 8;

/**
 * How much of a log's END is read to find a hand-over. The record is the old log's last word, followed
 * at most by a few bookkeeping rows (one `cost-state` of about 1 KB in the case on record).
 */
const HAND_OVER_TAIL_BYTES = 64 * 1024;

/**
 * The session a log was HANDED OVER to, if its end says so, or null. PURE.
 *
 * Claude Code can move a live conversation into a new session file and leave
 * `{"type":"continued-in","continuedInSessionId":…}` as the last word of the old one, while Herdr keeps
 * reporting the OLD id. Walked newest-first, and an assistant turn met before the record means the old
 * log is live again (a resumed session writes turns after it), so there is no hand-over to follow.
 * Only a canonical session uuid is returned, because the id becomes a file name.
 *
 * Unlike {@link conversationRoot}'s heuristic this is Claude Code's own statement, so it needs no
 * guard on size or mtime: the old log goes on being written after the hand-over (its `cost-state`),
 * and a fresh continuation can be both smaller and older than it.
 */
export function handedOverTo(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]?.trim();
    if (raw === undefined || raw === "") continue;
    // Cheap first: most rows are neither, and this runs on the poll loop.
    if (!raw.includes('"assistant"') && !raw.includes('"continued-in"')) continue;
    let row: JsonValue;
    try {
      // SAFETY: JSON.parse output is a JsonValue by construction (see parseClaudeTranscript).
      row = JSON.parse(raw) as JsonValue;
    } catch {
      continue; // a clipped first line, or a partial write at the end
    }
    if (row === null || typeof row !== "object" || Array.isArray(row)) continue;
    if (row.type === "assistant" && row.isSidechain !== true) return null;
    if (row.type !== "continued-in") continue;
    const id = row.continuedInSessionId;
    return typeof id === "string" && isSessionId(id) ? id : null;
  }
  return null;
}

/** Bounds on the shared per-directory sibling metadata snapshot for continuation following. */
const DIR_SCAN_MAX = 64;
/** Matches CacheTracker's 5 s floor so N panes in one project folder share a single directory scan. */
export const DIR_SCAN_TTL_MS = 5_000;

interface DirFileMeta {
  readonly size: number;
  readonly mtimeMs: number;
}

interface DirScan {
  readonly dirMtimeMs: number;
  readonly scannedAt: number;
  readonly files: ReadonlyMap<string, DirFileMeta>;
}

/** Optional seams for testing continuation directory caching without stubbing node:fs globally. */
export interface ClaudeTranscriptSourceDeps {
  readonly now?: () => number;
  readonly stat?: (path: string) => Promise<DirFileMeta>;
  readonly readdir?: (path: string) => Promise<readonly string[]>;
}

/**
 * Real filesystem source rooted at Claude's projects directory.
 *
 * Resolution is by UUID SCAN, not by reconstructing the mangled project-directory name from the
 * pane's cwd. The mangling is lossy (every non-alphanumeric becomes "-") and, worse, a pane's
 * reported cwd drifts as the agent works — a subdirectory cwd would derive a directory that doesn't
 * exist. Session uuids are globally unique, so scanning the project dirs for `<uuid>.jsonl` is both
 * correct and cheap (measured: ~14 ms across 306 logs, and the hit is then cached).
 *
 * MORE THAN ONE ROOT is normal here: `CLAUDE_CONFIG_DIR` gives each Claude profile its own projects
 * tree, and a herd can hold panes from several (issue #92). The roots are searched IN ORDER and the
 * first one holding the uuid wins — and that is not a heuristic, it is the same global uniqueness the
 * scan already relies on: two roots cannot disagree about who a uuid belongs to. No profile detection
 * exists or is needed. The root that produced a hit is remembered with it, because everything after
 * resolution (continuation-following, and the containment check that guards it) must stay inside THAT
 * root rather than whichever root happened to be configured first.
 */
export class ClaudeTranscriptSource implements TranscriptSource {
  private readonly pathCache = new Map<string, { path: string; root: string }>();

  /**
   * What each log's end said about a hand-over, stamped with the size and mtime it was read at. The
   * tracker resolves every floor tick, and a log that has not moved cannot have said anything new.
   */
  private readonly handOvers = new Map<string, { size: number; mtimeMs: number; next: string | null }>();

  /**
   * Shared short-TTL per-directory `.jsonl` stat snapshots for {@link followContinuation}, plus
   * in-flight coalescing, so N panes in a large project folder share one scan per tick instead of
   * executing N full `readdir` + `stat` sweeps.
   */
  private readonly dirScans = new Map<string, DirScan>();
  private readonly inFlightDirScans = new Map<string, Promise<ReadonlyMap<string, DirFileMeta> | null>>();

  private readonly rootsNow: () => string[];
  private readonly now: () => number;
  private readonly statFs: (path: string) => Promise<DirFileMeta>;
  private readonly readdirFs: (path: string) => Promise<readonly string[]>;

  /** The roots now: fixed, or the live list an added account joins (M101). */
  private get roots(): string[] {
    return this.rootsNow();
  }

  constructor(roots: RootSource, deps: ClaudeTranscriptSourceDeps = {}) {
    this.rootsNow = rootReader(roots);
    this.now = deps.now ?? Date.now;
    this.statFs = deps.stat ?? stat;
    this.readdirFs = deps.readdir ?? readdir;
  }

  async resolve(ref: AgentSessionRef): Promise<string | null> {
    // Claude always reports an id. A path-kind ref for this agent is not something we've ever seen,
    // and inventing a meaning for it would widen the fs surface for no gain.
    if (ref.kind !== "id" || !isSessionId(ref.value)) return null;
    const sessionId = ref.value;
    const cached = this.pathCache.get(sessionId);
    if (cached !== undefined) {
      // Re-verify per-root containment on every hit: exists() follows symlinks, so a file replaced
      // by an outward link after the first resolve would otherwise be served.
      //
      // The cache memoises only the EXPENSIVE part — the global scan that maps a uuid to its file,
      // which never changes. Continuation-following must still run on every call, because the
      // conversation rotates into a new file WHILE the bridge is up: caching its result would pin the
      // answer to whatever was true at the first request and go stale minutes later.
      // A root that left the config (an account removed) serves nothing more, cache or not.
      const real = this.roots.includes(cached.root) ? await containedRealpath(cached.path, cached.root) : null;
      if (real !== null) return this.follow(real, cached.root);
      this.pathCache.delete(sessionId);
    }

    for (const root of this.roots) {
      const real = await this.scanRoot(sessionId, root);
      if (real === null) continue;
      this.pathCache.set(sessionId, { path: real, root });
      return this.follow(real, root);
    }
    return null;
  }

  /**
   * Resolve a subagent's own JSONL log (`<session-uuid>/subagents/agent-<agentId>.jsonl`) beside
   * the parent session's log. `agentId` is checked against {@link isAgentId} before touching fs,
   * and the candidate goes through {@link containedRealpath} against the parent log's directory.
   */
  async resolveSubagent(ref: AgentSessionRef, agentId: string): Promise<string | null> {
    if (!isAgentId(agentId)) return null;
    const found = await this.sessionStems(ref);
    if (found === null) return null;
    for (const stem of found.stems) {
      const candidate = join(stem, "subagents", `agent-${agentId}.jsonl`);
      if (!(await exists(candidate))) continue;
      const real = await containedRealpath(candidate, stem);
      if (real !== null && (await containedRealpath(real, found.root)) !== null) return real;
    }
    return null;
  }

  /**
   * The real `<session-uuid>/subagents/` folders beside the session `ref` names, the same places
   * {@link resolveSubagent} looks in, each contained in its session folder and in the root that
   * built the parent log's path. Empty when the session has none. The subagent tracker
   * (bridge/subagents.ts) lists these; it never builds a folder path of its own.
   */
  async subagentDirs(ref: AgentSessionRef): Promise<string[]> {
    const found = await this.sessionStems(ref);
    if (found === null) return [];
    const dirs: string[] = [];
    for (const stem of found.stems) {
      const candidate = join(stem, "subagents");
      if (!(await exists(candidate))) continue;
      const real = await containedRealpath(candidate, stem);
      if (real !== null && !dirs.includes(real) && (await containedRealpath(real, found.root)) !== null) dirs.push(real);
    }
    return dirs;
  }

  /**
   * The session folders a subagent of `ref` can sit in: beside the log `resolve` lands on, then beside
   * `<projectDir>/<sessionId>.jsonl` when a hand-over moved the log. Null for an unsafe ref or no log.
   */
  private async sessionStems(ref: AgentSessionRef): Promise<{ stems: string[]; root: string } | null> {
    if (ref.kind !== "id" || !isSessionId(ref.value)) return null;
    const mainPath = await this.resolve(ref);
    if (mainPath === null) return null;
    // The root that built the parent log's path is the outer bound (files.ts header): the session's
    // own folder is the inner one, but a session folder that is itself a symlink moves that inner
    // bound wherever it points, so the real path must also stay inside the building root.
    const root = this.pathCache.get(ref.value)?.root;
    if (root === undefined) return null;
    const projectDir = dirname(mainPath);
    const mainStem = mainPath.endsWith(".jsonl") ? mainPath.slice(0, -".jsonl".length) : null;
    const fallbackStem = join(projectDir, ref.value);
    const stems = mainStem !== null && mainStem !== fallbackStem ? [mainStem, fallbackStem] : [fallbackStem];
    return { stems, root };
  }

  /**
   * One root's projects directories, searched for `<sessionId>.jsonl`. The contained real path, or null.
   *
   * Null covers both "not here" and "here, but pointing out of this root": the caller moves on to the
   * next root either way. A log by this name that points out of this root is not this root's to serve,
   * and it is never accepted under a sibling root either (files.ts header); the next project folder
   * of the SAME root that holds the name is asked instead (#839, see {@link firstContained}), so a
   * planted or dangling symlink in one project folder cannot blank the log that sits in another.
   * The logs are tried newest modified first ({@link existingNewestFirst}): the folder names carry no time.
   */
  private async scanRoot(sessionId: string, root: string): Promise<string | null> {
    const file = `${sessionId}.jsonl`;
    let dirs: readonly string[];
    try {
      dirs = await this.readdirFs(root);
    } catch {
      return null; // this projects dir doesn't exist — a profile that isn't on this machine
    }
    return firstContained(await existingNewestFirst(root, dirs, file), root);
  }

  /**
   * Everything that runs after a uuid has been mapped to its file, on EVERY call: first Claude Code's
   * own hand-over record, then the conversation-root heuristic from wherever that landed.
   */
  private async follow(path: string, root: string): Promise<string> {
    return this.followContinuation(await this.followHandOver(path, root), root);
  }

  /**
   * Follow `continued-in` records to the log the conversation moved to, at most {@link MAX_HAND_OVERS}
   * hops, and never outside the root the chain started in.
   *
   * This is the resolve seam, so the cache probe, the tracker's stat and the history route all read the
   * log that is still being written, not the one Herdr keeps naming.
   */
  private async followHandOver(path: string, root: string): Promise<string> {
    const visited = new Set([path]);
    let current = path;
    for (let hop = 0; hop < MAX_HAND_OVERS; hop++) {
      const next = await this.handOverOf(current);
      if (next === null) break;
      const found = await this.locate(next, root, dirname(current));
      // A cycle, or a hand-over to a file that is not there (yet): stay on the last log that exists.
      if (found === null || visited.has(found)) break;
      visited.add(found);
      this.pathCache.set(next, { path: found, root });
      current = found;
    }
    return current;
  }

  /** What `path`'s end says about a hand-over, read once per size and mtime. Null on any failure. */
  private async handOverOf(path: string): Promise<string | null> {
    const st = await statFile(path);
    if (st === null) return null;
    const known = this.handOvers.get(path);
    if (known !== undefined && known.size === st.size && known.mtimeMs === st.mtimeMs) return known.next;
    let next: string | null = null;
    try {
      const read = await tailBytes(path, HAND_OVER_TAIL_BYTES);
      const lines = read.text.split("\n");
      next = handedOverTo(read.complete ? lines : lines.slice(1));
    } catch {
      next = null;
    }
    this.handOvers.set(path, { size: st.size, mtimeMs: st.mtimeMs, next });
    return next;
  }

  /**
   * Where a handed-over session's log lives: beside the log that named it first, since a hand-over
   * stays in one project, then the rest of the SAME root. Containment is checked on the real path
   * either way, so a sibling symlinked out of the root is never read.
   */
  private async locate(sessionId: string, root: string, beside: string): Promise<string | null> {
    const sibling = join(beside, `${sessionId}.jsonl`);
    if (await exists(sibling)) {
      const real = await containedRealpath(sibling, root);
      if (real !== null) return real;
    }
    return this.scanRoot(sessionId, root);
  }

  /**
   * Return a shared short-TTL `(size, mtimeMs)` snapshot for `.jsonl` siblings in `dir`.
   * Re-scans immediately when `stat(dir).mtimeMs` changes (a new rotation file created or deleted)
   * or after {@link DIR_SCAN_TTL_MS} (so in-place writes to existing siblings and transient `stat`
   * failures are picked up on the next tick). Concurrent callers for the same directory share one
   * in-flight scan.
   */
  private async dirEntries(dir: string): Promise<ReadonlyMap<string, DirFileMeta> | null> {
    const pending = this.inFlightDirScans.get(dir);
    if (pending !== undefined) return pending;

    const at = this.now();
    let dirMtimeMs: number;
    try {
      dirMtimeMs = (await this.statFs(dir)).mtimeMs;
    } catch {
      return null;
    }

    // Re-check after the async stat so callers that raced into statFs(dir) still coalesce.
    const inFlight = this.inFlightDirScans.get(dir);
    if (inFlight !== undefined) return inFlight;

    const cached = this.dirScans.get(dir);
    if (cached !== undefined && at - cached.scannedAt < DIR_SCAN_TTL_MS && dirMtimeMs === cached.dirMtimeMs) {
      return cached.files;
    }

    const scan = (async (): Promise<ReadonlyMap<string, DirFileMeta> | null> => {
      let names: readonly string[];
      try {
        names = await this.readdirFs(dir);
      } catch {
        return null;
      }
      const files = new Map<string, DirFileMeta>();
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue;
        try {
          const st = await this.statFs(join(dir, name));
          files.set(name, { size: st.size, mtimeMs: st.mtimeMs });
        } catch {
          continue;
        }
      }
      if (!this.dirScans.has(dir) && this.dirScans.size >= DIR_SCAN_MAX) {
        const oldest = this.dirScans.keys().next().value;
        if (oldest !== undefined) this.dirScans.delete(oldest);
      }
      this.dirScans.set(dir, { dirMtimeMs, scannedAt: this.now(), files });
      return files;
    })();

    this.inFlightDirScans.set(dir, scan);
    try {
      return await scan;
    } finally {
      this.inFlightDirScans.delete(dir);
    }
  }

  /**
   * Follow a rotated conversation to the log it actually continues in.
   *
   * The id Herdr reports can name a FROZEN PREFIX (see {@link conversationRoot}), so serving it
   * verbatim silently drops everything since the rotation. We look for siblings sharing this log's
   * root uuid and prefer the most recently written one.
   *
   * Two guards keep this from making things worse:
   *  - a candidate must be at least as large as the log we already have, so following can never show
   *    LESS history than not following;
   *  - only the first line of each sibling is read, and the sibling sizes and times now come from the
   *    shared snapshot of {@link dirEntries}, at most {@link DIR_SCAN_TTL_MS} old (the pane's own file is
   *    still read fresh), so the scan is a few milliseconds over a directory of ~40 logs. That matters, because `resolve` runs on the cache tracker's
   *    floor tick as well as on a History tap.
   *
   * A sibling whose own end records a hand-over is never picked: {@link handedOverTo} is Claude
   * Code's statement that the conversation left it, and that outranks a guess from size and mtime.
   *
   * Known limit: a `/fork` of the same conversation shares the root too, so a fork being written more
   * recently than the pane's own session would win. That needs a per-pane session id Herdr doesn't
   * expose; showing the freshest branch of the right conversation beats showing a stale one.
   */
  private async followContinuation(path: string, root: string): Promise<string> {
    const dir = dirname(path);
    const selfName = basename(path);
    let self: LogStamp;
    try {
      const st = await this.statFs(path);
      self = { root: conversationRoot(await head(path)), size: st.size, mtimeMs: st.mtimeMs };
    } catch {
      return path;
    }
    if (self.root === null) return path;

    const entries = await this.dirEntries(dir);
    if (entries === null) return path;

    let best = { path, size: self.size, mtimeMs: self.mtimeMs };
    for (const [name, st] of entries) {
      if (name === selfName) continue;
      if (st.mtimeMs <= best.mtimeMs || st.size < self.size) continue;
      const candidate = join(dir, name);
      try {
        // Containment AGAIN, before a byte of the candidate is read. The directory got here from a
        // path `resolve` already validated, but a sibling INSIDE it can still be a symlink out of the
        // root — and anything that writes into the projects tree can plant one. Following it would
        // read a file the journal never owned, which is exactly what files.ts promises it can't.
        const real = await containedRealpath(candidate, root);
        if (real === null) continue;
        if (conversationRoot(await head(real)) !== self.root) continue;
        // A log that ends in a hand-over is dead by its own account, however new and big it looks: the
        // old process goes on appending to it after the move, which is exactly what made this
        // heuristic walk back into it from the live log.
        if ((await this.handOverOf(real)) !== null) continue;
        best = { path: real, size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        continue; // unreadable sibling — ignore it rather than fail the whole read
      }
    }
    return best.path;
  }

  stat = statFile;

  load = loadTail;

  /**
   * The live read, and the hand-over comes free with it.
   *
   * `resolve` already follows `continued-in` to the log the conversation moved to, so a hand-over
   * shows up here as the KEY changing under a cursor taken on the old one. The cursor carries a hash
   * of the key it was taken on, so it stops matching, and the read resets — which is the truth: the
   * new log is a new file with its own byte offsets, and the turns in it are not an append to the
   * turns in the old one. No hand-over code lives in this method, and none should.
   */
  readSince = readSinceFile;
}

/**
 * Claude's journal adapter. `agent` matches the Herdr snapshot's `agent` string.
 *
 * `roots` is one projects directory or several (one per `CLAUDE_CONFIG_DIR` profile), searched in
 * order.
 */
export function claudeJournal(roots: RootSource): JournalAdapter {
  const source = new ClaudeTranscriptSource(roots);
  return {
    agent: "claude",
    source,
    parse: (text) => parseClaudeTranscript(text),
    reducer: () => createClaudeReducer(),
    cacheProbe: (ref) => claudeCacheProbe(source, ref),
    choiceProbe: (ref) => claudeChoiceProbe(source, ref),
    nameProbe: (ref) => claudeNameProbe(source, ref),
    // Proven 2026-10-07 on a throwaway pane under Herdr 0.9.3: with two messages queued behind a
    // running tool, `ctrl+Enter` through `POST /api/pane/:id/keys` made Claude Code write a `remove`
    // row for BOTH (`absorbed_mid_turn`) and the "ctrl+enter to send now" hint went away. NOT on tmux
    // 3.6b or zellij 0.44.2, which deliver it as a plain Enter (mux/keys.ts `EXTENDED_ONLY_CHORDS`);
    // the chat route drops this list there (server.ts `chatBodyForMux`).
    sendQueuedNow: ["ctrl+Enter"],
    // "Press up to edit queued messages": Up with an empty box puts the whole queue back into it, and the
    // log writes a `popAll` row (createQueueTracker). The take-back route presses it (bridge/surface/dequeue.ts).
    dequeue: { keys: ["Up"], proof: "back" },
    // The `queue-operation` rows are the queue (createQueueTracker): the cards come from them (ADR 0122).
    recordsQueue: true,
    // A picture's path is written `[Image #N]` in the queue row and the prompt (the paste grammar's own rule).
    spellsSend: liftedSpelling,
  };
}

/**
 * Read and parse one Claude subagent's JSONL log (`<session-uuid>/subagents/agent-<agentId>.jsonl`)
 * for the session `ref` names. Returns `null` when the adapter's source is not a
 * {@link ClaudeTranscriptSource}, the id is invalid, or the subagent file does not exist.
 */
export async function readClaudeSubagent(
  adapter: JournalAdapter,
  ref: AgentSessionRef,
  agentId: string,
): Promise<{ entries: TranscriptEntry[]; fileTruncated: boolean } | null> {
  if (!(adapter.source instanceof ClaudeTranscriptSource)) return null;
  const subPath = await adapter.source.resolveSubagent(ref, agentId);
  if (subPath === null) return null;
  const loaded = await adapter.source.load(subPath);
  return {
    entries: parseClaudeTranscript(loaded.text, { includeSidechains: true }),
    fileTruncated: !loaded.complete,
  };
}

// ── The prompt-cache probe ───────────────────────────────────────────────────
//
// Claude is the best-served harness here for the same reason it is the best-served journal: every
// assistant entry carries `message.usage`, and that one object answers BOTH questions the cache chip
// exists for.
//
//   cache_read_input_tokens = 0 with a real write behind it  → the turn MISSED
//   cache_creation.ephemeral_1h_input_tokens > 0             → this session is on the ONE-HOUR TTL
//
// The second is why no pane ever shows a guessed number for Claude. The same entry that gives
// `lastRequestAt` says which window was written, so the FIRST reading is already measured — there is
// no one-turn-wrong answer to live through (ADR 0041, Decision 1). Ported from herdr-cache-alert
// `src/harness/claude.ts:269-291`.

/** Claude's `usage.cache_creation` split, as far as the probe cares. */
function ttlFromUsage(usage: JsonObject, path: string): Sourced<number> | undefined {
  const split = asRecord(usage.cache_creation);
  if (split === null) return undefined;
  const hour = tokenCount(split.ephemeral_1h_input_tokens) ?? 0;
  const fiveMin = tokenCount(split.ephemeral_5m_input_tokens) ?? 0;
  if (hour > 0) return observedClaim(3600, `${String(hour)} tokens written to the 1h cache in ${path}`);
  if (fiveMin > 0) return observedClaim(300, `${String(fiveMin)} tokens written to the 5m cache in ${path}`);
  return undefined;
}

/**
 * The `/model` and `/effort` choices in a log whose window holds no turn, or null. A session that has
 * only just started names its model this way: Claude Code writes the `/model` record before the first
 * message exists. The window holding a turn answers null, because {@link claudeCacheProbe} reads the
 * choices after that turn itself. Nothing about the cache comes from it.
 */
async function claudeChoiceProbe(source: ClaudeTranscriptSource, ref: AgentSessionRef): Promise<ChoiceOnly | null> {
  const tail = await probeTail(source, ref);
  if (tail === null || lastTwoTurns(tail.lines) !== null) return null;
  const { model, effort } = choicesBeforeFirstTurn(tail.lines);
  if (model === undefined && effort === undefined) return null;
  const choices: ChoiceOnly = {};
  if (model !== undefined) {
    choices.selectedModel = model.name;
    choices.selectedModelAt = model.at;
  }
  if (effort !== undefined) choices.effort = effort;
  return choices;
}

/**
 * What Claude Code's log calls the session (JournalAdapter.nameProbe), off the cache probe's 128 KB tail.
 *
 * Three bookkeeping rows carry a name, and Claude Code writes them again every few turns, so the tail
 * holds the newest of each (measured 2026-11-13 on 2.1.3xx: one set per turn in a 1,050-row log).
 * `custom-title` (`customTitle`) is the `/rename` name and `agent-name` (`agentName`) repeats it: both are
 * the person's. `ai-title` (`aiTitle`) is the title Claude Code wrote itself. An empty string clears
 * one. A tail with neither row says nothing, and the tracker keeps the last name it knew. A `/branch`
 * writes its own name into the person's rows (claude-branch.ts): it is skipped, so an older `/rename` in
 * the tail still names the session, and with none the tail proves the person named nothing.
 */
async function claudeNameProbe(source: ClaudeTranscriptSource, ref: AgentSessionRef): Promise<NameReading | null> {
  const tail = await probeTail(source, ref);
  if (tail === null) return null;
  return claudeNamesOf(tail.lines);
}

/** The name a `custom-title` or `agent-name` row carries, or undefined for any other row. */
function personRowName(row: JsonObject): string | undefined {
  if (row.type === "custom-title") return stringField(row, "customTitle");
  if (row.type === "agent-name") return stringField(row, "agentName");
  return undefined;
}

/** The names in a window of Claude Code rows, newest wins (see {@link claudeNameProbe}). Pure. */
export function claudeNamesOf(lines: readonly string[]): NameReading {
  const reading: NameReading = {};
  let branched = false;
  const person = newestOf(lines, (row) => {
    const name = personRowName(row);
    if (name === undefined || !isClaudeBranchName(name)) return name;
    branched = true;
    return undefined;
  });
  if (person !== undefined) reading.person = person.trim() === "" ? null : person;
  else if (branched) reading.person = null;
  const agent = newestOf(lines, (row) => (row.type === "ai-title" ? stringField(row, "aiTitle") : undefined));
  if (agent !== undefined) reading.agent = agent.trim() === "" ? null : agent;
  return reading;
}

/**
 * The newest turn's reading, plus every reset event around it.
 *
 * One walk of the same 128 KB tail finds the newest turn and the turn before it
 * (`claude-resets.ts` § lastTwoTurns). The newest answers the clock and the telemetry, as it always
 * has; the two stretches around it answer "did an action drop the cache" (issue #236). A subagent's
 * record and a `<synthetic>` notice are not turns, because neither is a request on this cache.
 */
async function claudeCacheProbe(
  source: ClaudeTranscriptSource,
  ref: AgentSessionRef,
): Promise<CacheProbe | null> {
  const tail = await probeTail(source, ref);
  if (tail === null) return null;
  const turns = lastTwoTurns(tail.lines);
  // The tail held no assistant turn at all — a session that has only just started, or one turn larger
  // than the window. The tracker keeps whatever the last successful probe left behind, and asks
  // {@link claudeChoiceProbe} for a `/model` chosen before the first message.
  if (turns === null) return null;
  const { entry, message, at, stamp } = turns.newest;
  const usage = asRecord(message.usage) ?? {};
  const probe: CacheProbe = {
    lastRequestAt: at,
    turnId: asText(message.id) ?? asText(entry.uuid) ?? String(at),
    cacheReadTokens: tokenCount(usage.cache_read_input_tokens) ?? 0,
    cacheCreationTokens: tokenCount(usage.cache_creation_input_tokens) ?? 0,
    measuredAt: tail.mtimeMs,
    evidence: `${tail.path} (${stamp})`,
  };
  const observed = ttlFromUsage(usage, tail.path);
  if (observed !== undefined) probe.observedTtlSeconds = observed;
  const model = asText(message.model);
  if (model !== undefined) probe.model = model;
  const chosen = modelChoiceAfter(turns);
  if (chosen !== undefined) {
    probe.selectedModel = chosen.name;
    probe.selectedModelAt = chosen.at;
  }
  // Claude Code stamps `effort` on each assistant record; an `/effort` since then wins (#463).
  const effort = effortChosenAfter(turns) ?? asText(entry.effort);
  if (effort !== undefined) probe.effort = effort;
  const resets = claudeResets(turns, tail.path);
  if (resets.length > 0) probe.resets = resets;
  return probe;
}
