// pi's journal adapter.
//
// SHAPE OF THE SOURCE (verified against on-disk sessions, 2026-07-29):
//   ~/.pi/agent/sessions/--<mangled-cwd>--/<ISO-ts>_<session-uuid>.jsonl
//   {"type":"session","version":3,"id":"<uuid>","timestamp":"…","cwd":"…"}      ← header, first row
//   {"type":"message","id":"…","parentId":"…","timestamp":"…","message":{ … }}
//   {"type":"model_change" | "thinking_level_change", …}                         ← bookkeeping
// Every row carries its OWN `id`, so unlike Codex there is nothing to synthesise for paging.
//
// `message.role` is one of `user` | `assistant` | `toolResult` (plus the harness's own, such as Oh
// My Pi's `developer`, which draws nothing). The first two carry a `content` list
// of `text` / `thinking` / `toolCall` blocks; a `toolResult` row is its own row (not a block inside a
// user turn, the way Claude does it) and links back by `toolCallId`. pi's `thinking` blocks carry
// REAL text — usually a short bolded title — so the thinking branch renders here.
//
// HOW HERDR NAMES THE SESSION — the one that's different. pi's integration reports
// `agent_session_path` in preference to `agent_session_id` (herdr integration `pi`, version 6:
// `withSessionRef` returns the path whenever `sessionManager.getSessionFile()` gave one). So a pi
// pane arrives as a kind-`path` ref: an ABSOLUTE PATH chosen by a process we don't control. It is
// treated as hostile input and confined to pi's own sessions root like everything else — see
// journal/files.ts. The id fallback is supported too, since the hook uses it when no file is open yet.

import { lstat, readdir, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";

import type { CacheProbe } from "../cache/engine.ts";
import type { JsonObject, JsonValue } from "../json.ts";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { asRecord, asText, FileSum, probeTail, tokenCount, walkBack } from "./cache-probe.ts";
import type { HarnessProcess } from "../launch-window.ts";
import { paneHarnessOf, profileBinaries } from "../pane-binary.ts";
import { newestOf, probeHeadLine, rowOf, stringField } from "./name-probe.ts";
import type { NameReading } from "../session-title.ts";
import { processStartMs } from "./process-start.ts";
import { type MeasuredContext, piAgentDirLookups, WindowCatalog } from "./model-window.ts";
import { dropExtendedPrefix, HOST, isInside } from "../host.ts";
import {
  containedRealpath,
  containedRealpathIn,
  exists,
  firstContained,
  head as fileHead,
  loadTail,
  readSinceFile,
  realpathOf,
  rootReader,
  type RootSource,
  statFile,
} from "./files.ts";
import {
  parseWith,
  createUnknownCounter,
  type KnownTypes,
  NO_CHANGE,
  noQueue,
  noteBlockTypes,
  PENDING_MAX,
  type PendingTool,
  reduction,
  type Reduction,
  rememberPending,
  type RowReducer,
  type UnknownCounter,
} from "./reduce.ts";
import { clamp, type Clamped, MAX_RESULT_CHARS, MAX_TEXT_CHARS, oneLine, stripAnsi, summarizeToolInput } from "./text.ts";
import { parseNumberedDiff, parseUnifiedDiff } from "./diff.ts";
import { formQuestions, markupText } from "./html-form.ts";
import { ompNotice } from "./omp-notices.ts";
import { answerLabels, classifyToolCall, type Hunk, type PlanTask, planTasks, questionKey, readQuestions, type ToolCall, type ToolQuestion } from "./tool-call.ts";
import type {
  AgentSessionRef,
  JournalAdapter,
  TranscriptEntry,
  TranscriptPart,
  TranscriptSource,
  DiscoverHints,
  ForegroundProcess,
} from "./types.ts";

/** pi's session ids are uuids (v4 and v7 both observed) — validated before any path work. */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPiSessionId(value: string): boolean {
  return SESSION_ID_RE.test(value);
}

/** pi / omp content-addressed blob hash: 64-hex SHA-256 digest. */
const BLOB_HASH_RE = /^[0-9a-f]{64}$/i;

export function isBlobHash(value: string): boolean {
  return BLOB_HASH_RE.test(value);
}

/** How pi names a blob inside its own log — `blob:sha256:<64 hex>`. Spelled once. */
const BLOB_REF_PREFIX = "blob:sha256:";

/** The route that serves those bytes back (`bridge/server.ts` § BLOB_ROUTE). Spelled once. */
const BLOB_ROUTE_PREFIX = "/api/blobs/";

/** Base64, with the whitespace a wrapped payload carries. A closed charset, never an escaper. */
const BASE64_PAYLOAD_RE = /^[A-Za-z0-9+/=\s]+$/;

/**
 * The most characters of ONE inline picture (`data:` URL or bare base64) a journal part may carry.
 *
 * This measures the base64 TEXT, not decoded bytes: base64 spends four characters on three bytes, so
 * 4 MiB of text is about 3 MB of picture. That covers a phone screenshot saved as PNG, and is well
 * under the 10 MB upload limit (`DEFAULT_MAX_UPLOAD_MB`, uploads.ts).
 *
 * An inline picture rides in every journal page and live frame the phone loads, so a huge one would
 * bloat each of them. Text is clamped for the same reason (`MAX_RESULT_CHARS`); a picture cannot be
 * cut mid-payload, so one over this cap is LEFT OUT and its tool card or message keeps everything
 * else, plus one line saying a picture was left out ({@link imageTooLargeNote}). A
 * `/api/blobs/<hash>` reference is a short URL and is not counted: the bytes stay on disk and the
 * phone fetches them on demand.
 */
export const MAX_INLINE_IMAGE_CHARS = 4 * 1024 * 1024;

/**
 * The line that stands in for an inline picture over {@link MAX_INLINE_IMAGE_CHARS}, so the person
 * sees that something was left out. English only: it is a journal note written by the bridge, not a
 * string of the web catalogs. The size is the picture's decoded size, from the base64 text length.
 */
export function imageTooLargeNote(chars: number): string {
  const megabytes = ((chars * 3) / 4 / (1024 * 1024)).toFixed(1);
  return `Picture too large to show here (${megabytes} MB)`;
}

/** What an image value comes to: a URL the phone may load, or the note that stands in for one it may not. */
export type InlineImage = { readonly url: string } | { readonly note: string };

/** Flatten a pi content list into text, keeping only `text` blocks. */
function textBlocks(content: JsonValue | undefined): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      b !== null && typeof b === "object" && !Array.isArray(b) && b.type === "text" &&
      typeof b.text === "string"
        ? b.text
        : "",
    )
    .filter(Boolean)
    .join("\n");
}

/**
 * An image block's `data` as a URL the phone may load, or `null` when it is not one.
 *
 * TWO SHAPES ARE ALLOWED AND NOTHING ELSE: this collie's own `/api/blobs/<64 hex>` route, and a
 * `data:image/*` payload the log carried inline. A journal is an AGENT's output, so `data` is
 * untrusted content: an `http://`/`https://` value would make the phone fetch an arbitrary host on
 * the agent's word — a request the operator never made, from a page inside the tailnet — so it is
 * DROPPED rather than passed through. `resolveImageUrl` returning null is how a block with nothing
 * renderable simply produces no part. An inline picture over {@link MAX_INLINE_IMAGE_CHARS} gives no
 * URL either; {@link resolveImage} is the form that also says so.
 */
export function resolveImageUrl(data: string, mimeType?: string): string | null {
  const image = resolveImage(data, mimeType);
  return image !== null && "url" in image ? image.url : null;
}

/**
 * {@link resolveImageUrl}, but an inline picture over {@link MAX_INLINE_IMAGE_CHARS} that looks like
 * a picture (a `data:image/` value, or bare base64 beside an `image/` mime type) comes back as the
 * {@link imageTooLargeNote} instead of `null`. A huge value that is no picture is still `null`.
 */
export function resolveImage(data: string, mimeType?: string): InlineImage | null {
  if (data.startsWith(BLOB_REF_PREFIX)) {
    const hash = data.slice(BLOB_REF_PREFIX.length);
    return isBlobHash(hash) ? { url: `${BLOB_ROUTE_PREFIX}${hash}` } : null;
  }
  if (data.length > MAX_INLINE_IMAGE_CHARS) {
    // Only the head is looked at: a value this size is not scanned.
    const head = data.slice(0, 256);
    const pictureLike = data.startsWith("data:")
      ? data.startsWith("data:image/")
      : mimeType !== undefined && mimeType.startsWith("image/") && BASE64_PAYLOAD_RE.test(head);
    return pictureLike ? { note: imageTooLargeNote(data.length) } : null;
  }
  // A `data:` value is taken as written, so only an image one is taken at all — `data:text/html`
  // would be a document, not a picture.
  if (data.startsWith("data:")) return data.startsWith("data:image/") ? { url: data } : null;
  // Anything left is bare base64, which the block's own `mimeType` names. An absent or non-image
  // mime type is not guessed at: png was a guess, and a guess here is a data URL nobody declared.
  if (mimeType === undefined || !mimeType.startsWith("image/")) return null;
  // And it must actually BE base64. Without this a `mimeType: "image/png"` beside a `data` of
  // `http://evil.example/x.png` came back out as a data URL wrapping a remote address, which is the
  // http case sneaking through the branch that was meant to have dropped it.
  if (!BASE64_PAYLOAD_RE.test(data)) return null;
  return { url: `data:${mimeType};base64,${data}` };
}

/** What a tool result's picture blocks come to: the first renderable URL, and a note for each one left out for size. */
interface ResultImage {
  readonly url?: string;
  readonly notes: readonly string[];
}

/** The first renderable image URL in a content block list, and a note for every picture over the cap. */
function extractImage(content: JsonValue | undefined): ResultImage {
  const notes: string[] = [];
  let url: string | undefined;
  if (!Array.isArray(content)) return { notes };
  for (const b of content) {
    if (b === null || typeof b !== "object" || Array.isArray(b)) continue;
    if (b.type !== "image" || typeof b.data !== "string") continue;
    const mimeType = typeof b.mimeType === "string" ? b.mimeType : undefined;
    const image = resolveImage(b.data, mimeType);
    if (image === null) continue;
    if ("note" in image) notes.push(image.note);
    else if (url === undefined) url = image.url;
  }
  return url === undefined ? { notes } : { url, notes };
}

/** A session-log line, once JSON.parse has admitted it is an object at all. */
type PiRow = JsonObject;

/** A `tool` part's answered result — {@link Clamped} plus the error flag and optional image URL. */
type ToolResult = Clamped & { isError?: boolean; imageUrl?: string; denied?: boolean };

/**
 * An error result that is a REFUSAL, not a failure — pi's OWN wording, and only pi's.
 *
 * pi core has no permission dialog of its own: a gate is an extension returning `{block, reason}`
 * from `onBeforeToolCall`, and pi then writes `reason || "Tool execution was blocked"` as the error
 * result (read out of pi-coding-agent's own bundle, 2026-09-29). The fallback is therefore the one
 * phrasing pi itself is on the hook for, so it is the only one matched here. An extension's own
 * `reason` is arbitrary prose — including the `Denied at the desk` / `Blocked by …` lines the
 * session-stream prototype's extension writes, which are that extension's words and not pi's — so it
 * degrades to plain `isError`, which is the behaviour this adapter had before.
 *
 * Oh My Pi (19.9.0) words its own `Tool call denied by user: <tool>`, or `by extension`.
 *
 * NOT treated as a refusal: `Operation aborted`, `Command aborted` and `Command timed out after N
 * seconds`, pi's three interrupt/timeout results. An interrupt is the operator stopping a call in
 * flight, not the operator saying no to it, and a view that draws the two alike misreports the
 * session — the same reason `denied` is separate from `isError` at all.
 */
const PI_BLOCKED = /^(?:Tool execution was blocked|Tool call denied by (?:user|extension): )/;

/** One row's `toolResult` payload, folded onto the call it answers. */
function toolResult(text: string, isError: boolean, image: ResultImage = { notes: [] }): ToolResult {
  const result: ToolResult = clamp(text, MAX_RESULT_CHARS);
  // The note rides after the clamp, so a long result never cuts it off.
  if (image.notes.length > 0) result.text = [result.text, ...image.notes].filter((line) => line !== "").join("\n");
  // Assigned, never conditionally spread: `isError` is ABSENT when false, not `false`.
  if (isError) result.isError = true;
  if (image.url !== undefined) result.imageUrl = image.url;
  if (isError && PI_BLOCKED.test(text)) result.denied = true;
  return result;
}

/**
 * How pi ends a failed `bash` result — the status line it appends after the output.
 *
 * Verified in pi's own bundle: a non-zero exit throws `<output>\n\nCommand exited with code <n>`,
 * or that line alone when the command printed nothing, and a zero exit returns the output with no
 * status line at all. So the ABSENCE of this line on a non-error result is what says "exited 0";
 * `Command aborted` and `Command timed out after N seconds` take the same slot and carry no code,
 * which is why the number is required to match.
 */
const PI_EXIT_STATUS = /(?:^|\n)Command exited with code (\d+)\s*$/;

/** A line inside a hunk body carries its own marker — context, added, removed, or the no-eol note. */

/**
 * Enrich a classified call from the result row that answered it — what the call DID, rather than
 * what it was asked to do. MUTATES `call`, the same in-place fold the result text uses.
 *
 * pi splits that knowledge across two places, unlike Claude's single `toolUseResult`, so both are
 * passed: `raw` is the row's `details` object, `text` its flattened result text.
 *
 * WHAT IS VERIFIED against real on-disk sessions (44 logs, 973 result rows, 2026-09-29):
 *  - `details.patch` on an `edit` is a real unified diff string (33 rows). It is OPTIONAL — 157
 *    `edit` results carried `details.diff` and no `patch`, and that `diff` is a LINE-NUMBERED display
 *    string (`+172   text`), not a unified diff, so it is deliberately not read here: parsing it
 *    would invent hunk headers pi never wrote. Oh My Pi (19.9.0) writes no `patch` at all; its
 *    `diff` carries both files' line numbers (`+172|text`) beside the `path` it changed, or one of
 *    each per file in `perFileResults`, and that one IS read ({@link enrichOmpEdit}).
 *  - `details.answer` on the collie extension's `ask_user` (6 rows), beside `question`, `options`
 *    and `by`.
 *  - the `Command exited with code N` tail on a failed `bash` (18 distinct occurrences), confirmed
 *    against pi's own bundle as well.
 * WHAT IS TAKEN ON THE PROTOTYPE'S WORD (experiments/session-stream/adapters/pi.ts): nothing that
 * reaches an output field. The prototype named `details.patch` and `details.answer` first, and both
 * were then read off real rows before being used here.
 *
 * NOT filled, on purpose: `created` on pi's edit. pi's `write` results carry no details at all and say
 * only `Successfully wrote N bytes to <path>`, so "the file was new" is not knowable here, and
 * guessing it would claim a creation that may have been an overwrite. An Oh My Pi `write` is the same
 * in that: its details name the resolved file and do not say whether it was there before, so its
 * content shows as added lines ({@link enrichOmpWrite}) and `created` stays unset.
 */
function enrichCall(
  call: ToolCall,
  raw: JsonValue | undefined,
  text: string,
  isError: boolean,
  questionIds?: ReadonlyMap<string, string>,
  written?: Written,
): void {
  const details: JsonObject | undefined =
    raw !== null && raw !== undefined && typeof raw === "object" && !Array.isArray(raw) ? raw : undefined;
  if (call.kind === "edit") {
    const patch = details?.patch;
    if (typeof patch === "string" && patch !== "") {
      const parsed = parseUnifiedDiff(patch);
      if (parsed.hunks.length > 0) {
        call.diff = parsed.hunks;
        call.added = parsed.added;
        call.removed = parsed.removed;
      }
    } else if (written !== undefined) {
      if (!isError && details !== undefined) enrichOmpWrite(call, details, written, text);
    } else if (details !== undefined) enrichOmpEdit(call, details);
    return;
  }
  if (call.kind === "plan") {
    // Gentle Shell's and Oh My Pi's `todo` results hold the WHOLE list whatever the action was
    // (Gentle Shell: 277 of 277 local results, 2026-10-16); the input of an update holds one task
    // or none. An absent list leaves what the input said; an explicit empty list (a `clear`)
    // empties the card (#715).
    const tasks = resultTasks(details);
    if (tasks !== undefined) call.tasks = tasks;
    return;
  }
  if (call.kind === "execute") {
    // A background start answers before the command ran: no status line is no exit code YET, and the
    // end notice gives the real one (see `endNotice`).
    if (call.background) return;
    const status = PI_EXIT_STATUS.exec(text);
    if (status !== null) call.exitCode = Number(status[1]);
    else if (!isError) call.exitCode = 0;
    return;
  }
  if (call.kind === "question") {
    // Gentle Shell's `ask_user_choice` writes the pick as `details.selection.label` and collie's own
    // `ask_user` as `details.answer`, both for a one-question call. A dismissal
    // (`details.cancelled`) carries neither and fills nothing.
    const selection = details?.selection;
    const chosen =
      selection !== null && typeof selection === "object" && !Array.isArray(selection) ? selection.label : details?.answer;
    // The free-text "Other" of `ask_user_choice` is written to `details.customResponse` and carries
    // no selection; the words typed are the answer (#714).
    const custom = details?.customResponse;
    const picked = typeof custom === "string" && custom.trim() !== "" ? custom : chosen;
    if (call.questions.length === 1 && typeof picked === "string" && picked.trim() !== "") {
      const labels = answerLabels(picked);
      if (labels.length > 0) {
        call.answers = [labels];
        return;
      }
    }
    // One list of chosen labels per question, in question order (`[["Blue"]]`), the shape the
    // question card reads. pi's own log does not write it; OpenClaw's `ask_user` answers do, once
    // its normaliser has put them in order (journal/openclaw.ts). Anything of another shape is left
    // unread rather than guessed at.
    const answers = details?.answers;
    if (
      Array.isArray(answers) &&
      answers.length === call.questions.length &&
      answers.every((a) => Array.isArray(a) && a.every((l) => typeof l === "string"))
    ) {
      // SAFETY: every element was just checked to be an array of strings.
      call.answers = answers as string[][];
      return;
    }
    // gentle-pi's `ask_user_question` writes `details.answers` as a LIST OF OBJECTS, one per question:
    // `[{ questionIndex, question, kind, answer }]` (gentle-pi 4.6.0, from the issue #714 report; not
    // read off a local log). An entry lands on the question at its `questionIndex`, else the one
    // whose text it names, else its own place in the list. `answer` is a label or a list of labels.
    const entries = Array.isArray(answers) ? answers.map(asRecord) : [];
    if (entries.length > 0 && entries.every((entry) => entry !== null)) {
      const lists: string[][] = call.questions.map(() => []);
      const taken = new Set<number>();
      entries.forEach((entry, at) => {
        const index = entry?.questionIndex;
        const named = questionKey(entry?.question);
        // Two questions may share a text (Oh My Pi: two fields under one legend); each takes one answer.
        const byText = named === undefined ? -1 : call.questions.findIndex((q, i) => q.question === named && !taken.has(i));
        const slot = typeof index === "number" && Number.isInteger(index) && index >= 0 ? index : byText >= 0 ? byText : taken.has(at) ? -1 : at;
        taken.add(slot);
        const question = call.questions[slot];
        if (question !== undefined) {
          const rawAnswer = entry?.answer;
          lists[slot] = typeof rawAnswer === "string" ? answerLabels(splitPicks(question, rawAnswer)) : answerLabels(rawAnswer);
        }
      });
      if (lists.some((list) => list.length > 0)) call.answers = lists;
      return;
    }
    // OmO records `details.answers` beside `status: "answered"`, in two shapes (OmO 5.1.30, read off
    // real rows 2026-10-12): `ask_user_question` keys it by the question's TEXT,
    // `{ "<question>": "Green" }`, and `request_user_input` by the question's `id` from the call,
    // `{ "color": { "answers": ["Blue"] } }`. A dismissed call is `status: "cancelled"` with
    // `answers: {}`, so it fills nothing. Mapped onto question order, the shape opencode's
    // `metadata.answers` already has.
    const keyed = details?.answers;
    if (keyed === null || keyed === undefined || typeof keyed !== "object" || Array.isArray(keyed)) return;
    // Keys go through the card's own clamp, so a long or padded question still finds its answer.
    const byText = new Map<string, JsonValue>();
    for (const [key, value] of Object.entries(keyed)) {
      const question = questionKey(key);
      if (question !== undefined && value !== undefined) byText.set(question, value);
    }
    const lists = call.questions.map((q) => {
      const id = questionIds?.get(q.question);
      return answerLabels(byText.get(q.question) ?? (id === undefined ? undefined : keyed[id]));
    });
    if (lists.some((list) => list.length > 0)) call.answers = lists;
    return;
  }
  if (call.kind === "other") {
    // An unrecognised pi tool that records an answer (one with a `question` but no options, so not a
    // question card). It joins the STRUCTURED summary only — the part's own `summary` is the call's
    // one-line form and stays exactly what `summarizeToolInput` made of the input.
    const answer = details?.answer;
    if (typeof answer === "string" && answer.trim() !== "") call.summary = `${call.summary} → ${answer}`;
  }
}

/** A pi call waiting for its result, plus each question's `id` by its text when the call asked any. */
type PiPending = PendingTool & {
  questionIds?: ReadonlyMap<string, string>;
  /** Set when the call draws no part of its own: its result lands on this card instead (ADR 0119). */
  foldInto?: PendingTool;
  /** A `write` call's `content`, which only the call carries (see {@link enrichOmpWrite}). */
  written?: Written;
  /** A `subagent_cancel` call: the `task_id` it names, which its result ends unless it is an error (#784). */
  cancels?: string;
};

/** The object under `details[key]`, or `undefined`. */
function detailsOf(details: JsonValue | undefined, key: string): JsonObject | undefined {
  if (details === null || details === undefined || typeof details !== "object" || Array.isArray(details)) return undefined;
  const inner = details[key];
  return inner !== null && typeof inner === "object" && !Array.isArray(inner) ? inner : undefined;
}

/** A string field, or `undefined` when absent, blank or another type. */
function field(o: JsonObject | undefined, key: string): string | undefined {
  const v = o?.[key];
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

/**
 * The task list a `todo` result holds: Gentle Shell's `details.gentleTodo.tasks`, or Oh My Pi's
 * `details.phases[].tasks` (19.9.0), all phases in order. UNDEFINED when the result carries no list
 * at all (the input's list stays); an explicit empty list is `[]`, which is a
 * `clear` and must empty the card (issue #715). A non-empty list whose rows all fail to read stays
 * undefined rather than wiping the card on a shape this build cannot read.
 */
function resultTasks(details: JsonValue | undefined): PlanTask[] | undefined {
  let list = detailsOf(details, "gentleTodo")?.tasks;
  if (list === undefined) {
    const phases = asRecord(details)?.phases;
    const lists = detailRows(details, "phases").flatMap((phase) => (Array.isArray(phase.tasks) ? [phase.tasks] : []));
    // Phases none of which holds a list are a shape this build cannot read, not an empty list.
    if (Array.isArray(phases) && (phases.length === 0 || lists.length > 0)) list = lists.flat();
  }
  if (!Array.isArray(list)) return undefined;
  const tasks = planTasks(list);
  return list.length === 0 || tasks.length > 0 ? tasks : undefined;
}

/** The info `endNotice` hands `settle`: a status, and an exit code only when it is a number. */
function endInfo(status: string, exitCode: JsonValue | undefined): JsonObject {
  const info: JsonObject = { status };
  if (typeof exitCode === "number") info.exitCode = exitCode;
  return info;
}

/**
 * Fill an Oh My Pi `edit` from its result: the lines moved, and the file when the call's own input did
 * not name one. Only a result that names its file is omp's; pi's own `diff` has another format. A
 * failed edit has no diff, and a batch that failed in part counts what landed. As for opencode, the
 * first hunk of each file of a batch of several carries the file's name, short when the call's own path is.
 */
function enrichOmpEdit(call: Extract<ToolCall, { kind: "edit" }>, details: JsonObject): void {
  const batch = detailRows(details, "perFileResults");
  const files = batch.length > 0 ? batch : [details];
  const hunks: Hunk[] = [];
  // The result names its files from the disk's root, the call from the working directory.
  const own = `/${call.path}`;
  const long = own === "/" ? undefined : files.map((file) => field(file, "path")).find((path) => path?.endsWith(own));
  const root = long?.slice(0, 1 - own.length) ?? "";
  let room = MAX_TEXT_CHARS;
  for (const file of files) {
    const path = field(file, "path");
    if (path === undefined) continue;
    if (call.path === "") call.path = path;
    const parsed = parseNumberedDiff(field(file, "diff") ?? "");
    call.added += parsed.added;
    call.removed += parsed.removed;
    if (files.length === 1 && file.op === "create") call.created = true;
    const first = parsed.hunks[0];
    if (files.length > 1 && first !== undefined) first.header = `${root !== "" && path.startsWith(root) ? path.slice(root.length) : path} ${first.header}`;
    for (const hunk of parsed.hunks) {
      if (room <= 0) break;
      const lines: string[] = [];
      for (const line of hunk.lines) {
        if (room <= 0) break;
        lines.push(line.length > room ? line.slice(0, room) : line);
        room -= line.length;
      }
      if (lines.length > 0) hunks.push({ header: hunk.header, lines });
    }
  }
  if (hunks.length > 0) call.diff = hunks;
}

/** What omp adds to a `write` result when the bytes on disk are not the content the call carried. */
const OMP_WRITE_STRIPPED = "Note: auto-stripped hashline display prefixes from content";

/** A path's file name, whichever separator the host that wrote it uses. */
const lastSegment = (path: string): string | undefined => path.split(/[\\/]/).at(-1);

/**
 * Fill an Oh My Pi `write` from its own content, once the result says a FILE took it. omp's `write`
 * also targets archive members, SQLite rows and internal URLs: only a `resolvedPath` with the same
 * file name as the call's path is that file, so anything else keeps its empty card. A diff past
 * {@link MAX_TEXT_CHARS} is cut and its header says so; `added` counts every line.
 */
function enrichOmpWrite(call: Extract<ToolCall, { kind: "edit" }>, details: JsonObject, written: Written, text: string): void {
  const resolved = field(details, "resolvedPath");
  if (resolved === undefined || lastSegment(resolved) !== lastSegment(call.path) || text.includes(OMP_WRITE_STRIPPED)) return;
  if (written.added === 0) return;
  call.added = written.added;
  call.diff = [written.hunk];
}

/** A `write`'s content as added lines, cut to size: all a waiting call keeps of it. */
interface Written {
  added: number;
  hunk: Hunk;
}

function writtenLines(content: string): Written {
  const all = content === "" ? [] : content.replace(/\r?\n$/, "").split(/\r?\n/);
  const lines: string[] = [];
  let room = MAX_TEXT_CHARS;
  let cut = false;
  for (const line of all) {
    if (room <= 0) break;
    const added = `+${line}`;
    cut ||= added.length > room;
    lines.push(added.slice(0, room));
    room -= added.length;
  }
  const note = cut || lines.length < all.length ? `shortened: ${lines.length} of ${all.length} lines shown ` : "";
  return { added: all.length, hunk: { header: `${note}@@ -0,0 +1,${lines.length} @@`, lines } };
}

/** The files an Oh My Pi `edit` names inside its one `input` string: `[path#TAG]`, a patch's own header, or `@@:open path`. */
const OMP_EDIT_FILE = /^(?:\[(.+)#[^#\]]*\]|\*\*\* (?:Update|Add|Delete) File: (.+)|@@:open (.+))$/gm;

/** Most questions and options one Oh My Pi form may carry: a swiped deck runs past the shared limits. */
const MAX_FORM_ITEMS = 60;

/**
 * An Oh My Pi call whose input the shared rules cannot read, or `undefined` for every other call:
 * `ask` holds its questions as an HTML form, `eval` names its language before its title and code, and
 * `edit` may name its files only inside the edit text.
 */
function ompCall(name: string, args: JsonValue | undefined): { summary: string; call: ToolCall } | undefined {
  const input = asRecord(args ?? null) ?? undefined;
  const html = name === "ask" ? field(input, "html") : undefined;
  if (html !== undefined) {
    const questions = readQuestions({ questions: formQuestions(html) }, MAX_FORM_ITEMS, MAX_FORM_ITEMS);
    const summary = oneLine(questions?.[0]?.question ?? field(input, "i") ?? markupText(html));
    return { summary, call: questions === undefined ? { kind: "other", name, summary } : { kind: "question", name, summary, questions } };
  }
  const code = name === "eval" ? field(input, "code") : undefined;
  if (code !== undefined) {
    const title = field(input, "title");
    const summary = oneLine(title ?? code);
    // A command like a shell's, so the card shows the code and its output.
    return { summary, call: classifyToolCall("bash", { command: code, description: title === undefined ? null : oneLine(title) }, summary) };
  }
  const edits = name === "edit" ? field(input, "input") : undefined;
  const paths = [...new Set([...(edits ?? "").matchAll(OMP_EDIT_FILE)].map((m) => (m[1] ?? m[2] ?? m[3] ?? "").trim()).filter((p) => p !== ""))];
  if (paths[0] === undefined) return undefined;
  return { summary: oneLine(paths.join(", ")), call: { kind: "edit", path: paths[0], added: 0, removed: 0 } };
}

/** Oh My Pi joins the picks of a multiple choice with `, `: the labels again, and what is left as typed. */
function splitPicks(question: ToolQuestion, answer: string): string[] {
  if (!question.multiple) return [answer];
  const labels = question.options.map((o) => o.label).toSorted((a, b) => b.length - a.length);
  const picks: string[] = [];
  let rest = answer;
  while (rest !== "") {
    const label = labels.find((l) => rest === l || rest.startsWith(`${l}, `));
    picks.push(label ?? rest);
    rest = label === undefined ? "" : rest.slice(label.length + 2);
  }
  return picks;
}

/** The `id` of each question a call's input names, keyed by the question's text. */
function questionIdsOf(input: JsonValue | undefined): Map<string, string> {
  const ids = new Map<string, string>();
  if (input === null || input === undefined || typeof input !== "object" || Array.isArray(input)) return ids;
  if (!Array.isArray(input.questions)) return ids;
  for (const q of input.questions) {
    if (q === null || typeof q !== "object" || Array.isArray(q)) continue;
    const question = questionKey(q.question);
    if (question !== undefined && typeof q.id === "string") ids.set(question, q.id);
  }
  return ids;
}

/**
 * Parse a pi session log into oldest-first turns. PURE — no fs, no clock.
 *
 * Unparseable lines are skipped: the log is appended to live, so the last line can be a partial
 * write, and a tail-read window starts mid-line by construction.
 */
export function parsePiTranscript(text: string): TranscriptEntry[] {
  return parseWith(createPiReducer(), text);
}

/**
 * The same reading, one row at a time (see `reduce.ts`).
 *
 * The loop this replaces was already a reducer wearing a `for`: `pendingTools` was the ONLY state it
 * carried across rows, and a `toolResult` row MUTATED a part inside a turn the loop had already
 * pushed. So the state a reducer needs is the state the loop always kept, and the only genuinely new
 * thing here is that the mutation gets REPORTED — under a tail that turn is on somebody's screen.
 *
 * pi folds a result from a row of its OWN (`role: "toolResult"`), never from a block inside a user
 * turn the way Claude does, so one row never both adds a turn and changes it: here `added` and
 * `changed` are disjoint by the shape of the format, not by a rule this function applies.
 */
/**
 * A turn that ENDED BADLY, as a note of its own.
 *
 * MEASURED over 44 real sessions (1,989 rows, pi-tui 0.87.1) on 2026-09-30, because this row was
 * being dropped in silence and its shape decides the fix:
 *  - `stopReason: "error"` — 37 rows, EVERY ONE with zero content blocks. So the turn had nothing to
 *    render, `parts` came out empty, and the whole failure was invisible. That is the fault.
 *  - `stopReason: "aborted"` — 15 rows, 10 of them with zero blocks and 5 carrying text, thinking or
 *    a call the model got out before the operator stopped it.
 *  - every one of the 52 carries `errorMessage`, from 17 to 4,031 characters.
 *
 * `note` and not a text part on the turn itself: the harness wrote this, the model did not say it, and
 * a view that draws the two alike tells the reader the agent announced its own failure. `note` is the
 * role that already means machine-injected content which still belongs on screen.
 *
 * The message is passed through as pi wrote it, with no "Error:" prefix added. pi's own wording is
 * already a sentence ("Operation aborted", a provider's error line), the `note` role is what marks it
 * as not-speech, and a prefix would be this reader editorialising over a harness's own words.
 *
 * One `aborted` row says nothing: Oh My Pi (19.9.0) cancels its own turn once a plan is proposed and
 * marks it `__omp.silent_abort__`, a marker its terminal never shows.
 *
 * The OTHER stop reasons are deliberately silent: `toolUse` (794 rows) and `stop` (53) are how a
 * normal turn ends, and a note on either would put a line under almost every turn in the session.
 */
const PI_STOPPED_BADLY = new Set(["error", "aborted"]);
const OMP_SILENT_ABORT = "__omp.silent_abort__";

function stopNote(m: JsonObject): TranscriptPart | null {
  const reason = m.stopReason;
  if (typeof reason !== "string" || !PI_STOPPED_BADLY.has(reason)) return null;
  const message = m.errorMessage;
  if (typeof message !== "string" || message.trim() === "" || message === OMP_SILENT_ABORT) return null;
  return { kind: "text", ...clamp(stripAnsi(message), MAX_TEXT_CHARS) };
}

/**
 * How many rows of the branch chain a reducer remembers.
 *
 * The SECOND bounded map in a reducer, beside {@link PENDING_MAX}, and it needs a bound for the same
 * reason: without one it is the thing that grows for the life of a session. 8192 links against a live
 * window of 2000 entries means the chain outlives everything the window can still show.
 *
 * Eviction is oldest-first, and it is sound because the log is append-only: every ancestor of a row
 * is older than that row, so the ids that fall off are the ones whose turns the window has already
 * trimmed. The cost of an evicted link is that its turn can no longer be marked or unmarked, which is
 * the same bound the window's own trim already puts on a late tool result.
 */
const BRANCH_MAX = 8192;

/** One row of the chain: what it hangs off, and the turns it put on screen. */
interface BranchLink {
  parentId: string | null;
  entries: TranscriptEntry[];
}

/** The text of a `custom_message`, whose `content` pi writes as a string or as blocks. */
function customText(content: JsonValue | undefined): string {
  if (typeof content === "string") return stripAnsi(content);
  return stripAnsi(textBlocks(content));
}

/**
 * A desk `!command`, which pi records as a message role rather than as a tool call.
 *
 * `note` and not `assistant`: nobody said this, the operator ran it, and `types.ts` names "a local
 * command's output" as the example of a note. The fields sit on the MESSAGE and not in content
 * blocks (`command`, `output`, `exitCode`, `cancelled`, `truncated`), verified against pi 0.87.1's
 * own `SessionManager` writing one. Oh My Pi writes a desk `$ python` the same way, its words under
 * `code` (19.9.0).
 */
function bashExecutionParts(m: JsonObject, name = "bash", ran = m.command): TranscriptPart[] {
  const command = typeof ran === "string" ? ran : "";
  if (command.trim() === "") return [];
  const summary = summarizeToolInput({ command });
  const call = classifyToolCall("bash", { command }, summary);
  const exitCode = typeof m.exitCode === "number" && Number.isFinite(m.exitCode) ? m.exitCode : undefined;
  if (call.kind === "execute" && exitCode !== undefined) call.exitCode = exitCode;
  const part: Extract<TranscriptPart, { kind: "tool" }> = { kind: "tool", name, summary, call };
  const output = typeof m.output === "string" ? m.output : "";
  // Cancelled OR a non-zero exit is a failure to read; a cancelled command is not a REFUSAL, so
  // `denied` stays off (the same line `PI_BLOCKED` draws for a tool result).
  const failed = m.cancelled === true || (exitCode !== undefined && exitCode !== 0);
  if (output.trim() !== "" || failed) part.result = toolResult(stripAnsi(output), failed);
  return [part];
}

/**
 * Every type, role and content-block type this adapter has MET, rendered or dropped (`reduce.ts` §
 * "what a reducer reports about what it could not read"). Anything else is counted and named.
 *
 * Measured on 2026-09-30 over 44 local sessions across both roots (`~/.pi/agent/sessions` and Oh My
 * Pi's `~/.omp/agent/sessions`), which is the whole inventory they carry; `compaction`,
 * `branch_summary`, `usage` and `label` are added from the grammar below, which names all four.
 *
 * `custom` and `custom_message` are two different rows and both are here. `custom_message` is an
 * extension putting something on the operator's screen (`display: true`) and is rendered; `custom`
 * carries `customType` and `data`, names no `display` at all, and is an extension's own bookkeeping
 * (4 rows in those 44 sessions).
 *
 * `image` is in `parts` and IS rendered — pi is the one harness whose pictures reach the phone
 * (#292) — even though those 44 sessions carry none.
 *
 * `session_info` (pi 1.1.0, the session's `name`) and Oh My Pi 18.10's `title` and `title_change`
 * were met by the harness canary on 2026-10-12. All three name the session and draw nothing; the
 * pane's label comes from the multiplexer, not from here.
 *
 * Oh My Pi 18.10's `service_tier_change` (written at session start when a tier is set) and
 * `model_usage` (the cost of a call outside the transcript, such as a composer prediction) were
 * met in a real session on 2026-10-13. Both are bookkeeping and draw nothing.
 *
 * Oh My Pi 19.9.0's `reset_boundary` (from its source) marks where `/clear` started again.
 */
const PI_KNOWN: KnownTypes = {
  rows: [
    "message",
    "compaction",
    "branch_summary",
    "custom_message",
    "reset_boundary",
    "session",
    "model_change",
    "thinking_level_change",
    "usage",
    "label",
    "custom",
    "session_info",
    "title",
    "title_change",
    "service_tier_change",
    "model_usage",
  ],
  roles: ["user", "assistant", "toolResult", "bashExecution", "system", "developer"],
  parts: ["text", "thinking", "image", "toolCall"],
};

/** The statuses Gentle Shell and Oh My Pi write when a subagent or a background job has ended. */
const FINAL_WORK_STATUS: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "exited", "stopped"]);

/** A `job_list` line for a job that has ended: `job-2 · monitor stopped · label · …`, or `exited 1`. */
const JOB_LIST_LINE = /^(job-[A-Za-z0-9_-]+) · (?:monitor )?(stopped|failed|exited(?: \S+)?) · /;

/**
 * A `subagent_list_tasks` line for a task that has ended:
 * `<task> · <agent> · failed · background · … · last: interrupted` (gentle-pi, from the issue #784
 * report). Only a final status reads; a running line leaves its card as it is.
 */
const TASK_LIST_LINE = /^(\S+) · [^·\n]+ · (completed|failed|cancelled|stopped) · /;

/** The statuses an Oh My Pi `task` start writes for a subagent that has not ended yet. */
const OMP_RUNNING_STATUS: ReadonlySet<string> = new Set(["pending", "running"]);

/**
 * The two counters Gentle Shell numbers its work by, one per pi runtime: a job is `job-<n>`, and a
 * subagent task is `<start time, base 36>-<n, base 36>-<random>` (`mwj843xv-7-h1nu`). Both restart at
 * 1 when a new pi runtime takes the session over (a restart, a crash and a resume; issues #783 and
 * #784), which pi itself never writes down. So a counter that goes back is the journal's proof of a
 * new runtime. An id of another shape counts nothing.
 */
const WORK_COUNTERS = {
  job: (id: string): number | undefined => {
    const n = /^job-(\d{1,9})$/.exec(id)?.[1];
    return n === undefined ? undefined : Number(n);
  },
  task: (id: string): number | undefined => {
    const n = /^[0-9a-z]{6,}-([0-9a-z]{1,6})-[0-9a-z]{2,}$/.exec(id)?.[1];
    return n === undefined ? undefined : parseInt(n, 36);
  },
} as const;

/** A counter no start has touched yet. */
function freshTrack(): CounterTrack {
  return { earlierMax: 0, batchMax: 0 };
}

/** Where a start row stands in the reducer's own order: its row number and the turn its call went out in. */
interface RowMark {
  seq: number;
  batch: string;
}

/**
 * One Gentle Shell counter as the reducer has met it since the last time it went back. Starts are
 * read per BATCH (the tool calls of one assistant turn): pi writes a batch's results in call order but
 * runs the calls side by side, so two jobs of one batch may hold their numbers in either order. A
 * runtime cannot change inside a batch, so only a number at or below the highest of an EARLIER batch
 * proves one.
 */
interface CounterTrack {
  /** The highest number of the batches before the current one. */
  earlierMax: number;
  /** The newest start of those batches. */
  earlierLast?: RowMark;
  batch?: string;
  batchMax: number;
  batchLast?: RowMark;
}

/** A task or command card that has not ended. */
function isOngoing(card: PendingTool): boolean {
  const call = card.part.call;
  return (call?.kind === "task" || call?.kind === "execute") && call.ongoing === true;
}

/** The objects of `details[key]` when it is a list, else none. */
function detailRows(details: JsonValue | undefined, key: string): JsonObject[] {
  if (details === null || details === undefined || typeof details !== "object" || Array.isArray(details)) return [];
  const list = details[key];
  if (!Array.isArray(list)) return [];
  return list.filter((row): row is JsonObject => row !== null && typeof row === "object" && !Array.isArray(row));
}

/**
 * The attribute text of each `<task-result …>` tag in order, as `/<task-result\b([^>]*)>/g` read it:
 * a tag runs to the next `>`, and the next tag is looked for after that. Walked by hand, because that
 * regex read the rest of the text again from each `<task-result` that had no `>` after it (quadratic,
 * 2.6 s at 256 KB), and the text is whatever a job printed.
 */
function* taskResultAttrs(content: string): Generator<string> {
  const TAG = "<task-result";
  let at = content.indexOf(TAG);
  while (at !== -1) {
    const after = at + TAG.length;
    // `\b`: `<task-results` is not this tag.
    if (/\w/.test(content[after] ?? "")) {
      at = content.indexOf(TAG, at + 1);
      continue;
    }
    const end = content.indexOf(">", after);
    // No `>` after this tag means none after any later one either.
    if (end === -1) return;
    yield content.slice(after, end);
    at = content.indexOf(TAG, end + 1);
  }
}

/**
 * The status an Oh My Pi `async-result` notice gives one job. The row's `details.jobs[]` carries no
 * status (OMP 18.6.1); the notice's own text does, as `<task-result id="<job>" … status="<s>">`. A
 * notice that names none is a delivered result, so `completed`.
 */
export function asyncResultStatus(content: string, jobId: string): string {
  for (const attrs of taskResultAttrs(content)) {
    if (/\bid="([^"]*)"/.exec(attrs)?.[1] !== jobId) continue;
    const status = /\bstatus="([^"]*)"/.exec(attrs)?.[1];
    if (status !== undefined && status !== "") return status;
  }
  return "completed";
}

export function createPiReducer(): RowReducer {
  // toolCall id → the part awaiting its result and the turn it went out in, so a later `toolResult`
  // row lands on its own call and can name where that call is drawn.
  const pendingTools = new Map<string, PiPending>();
  // What this reducer met and had no branch for, asked for once per session by the canary.
  const unknown = createUnknownCounter(PI_KNOWN);
  // The newest plan card, which a later non-`write` `todo` call folds into (ADR 0119, retired into this
  // comment and the header of tool-call.ts). On pi a list's updates fold into the card its `write` drew:
  // a later `todo` call that is not a `write` draws nothing of its own, and its result rewrites the held
  // card's tasks and names that turn in `changed` (ADR 0073). A new `write` opens a new card, a `clear`
  // ends the held one, and a rewind past it releases it. Other harnesses draw one plan card per call,
  // because their lists have no `write` to say where one list ends and the next begins. A held card can
  // sit far above the bottom of a long session, and once it has left the live window its updates draw
  // nothing until the next `write` or a fresh read; revisit if that is reported.
  let heldPlan: PendingTool | undefined;
  // Subagent task id / background job id → the card that started it, so the end notice (or a
  // `subagent_result`) can find it. Kept after the work ends: a result can be asked for later. Bounded
  // by `rememberPending`; what falls off is the oldest id, whose notice the window has long passed.
  // A Gentle Shell job is held under `jobKey`, its runtime and its id, never its id alone.
  const workCards = new Map<string, PendingTool>();
  // An Oh My Pi job card → its progress names, the `label` an end row may name it by. Weak, so a card
  // the window and `workCards` both let go of costs nothing here.
  const jobLabels = new WeakMap<PendingTool, readonly string[]>();
  // A Gentle Shell `subagent_run` that is not `mode: "background"` writes no start result: its next
  // row is the final one. Its card is ongoing from the call until that result (#711), so these parts
  // are remembered to be released when any result lands.
  const foregroundRuns = new WeakSet<object>();
  // The number of the row being read, so a card knows where it started (see `endOldRuntime`).
  let seq = 0;
  // Every card marked ongoing, with the row that marked it, so a new runtime can end the old one's.
  // Keyed by part; bounded by `markRunning`.
  const ongoingCards = new Map<object, { card: PendingTool; at: RowMark }>();
  // Gentle Shell's two counters (see `WORK_COUNTERS`).
  const counters = { job: freshTrack(), task: freshTrack() };
  // How many times the job counter went back. A job's identity is this plus its id (#783): job ids
  // restart in every runtime, so `job-1` alone would let a new job settle an old card.
  let jobRuntime = 0;
  const jobKey = (id: string): string => `job@${jobRuntime}:${id}`;
  // Background subagents a script started inside one call (pi's `nestedCalls`, #795) that no task id
  // names yet: their start row records none. Matched to an end row by agent and label.
  const openNested = new Map<object, { card: PendingTool; agent: string; label: string }>();

  /** Remember an ongoing card and the row that started it. Drops ended cards first when full. */
  function markRunning(card: PendingTool, batch: string): void {
    ongoingCards.set(card.part, { card, at: { seq, batch } });
    if (ongoingCards.size <= PENDING_MAX) return;
    for (const [part, held] of ongoingCards) if (!isOngoing(held.card)) ongoingCards.delete(part);
    while (ongoingCards.size > PENDING_MAX) {
      const oldest = ongoingCards.keys().next().value;
      if (oldest === undefined) break;
      ongoingCards.delete(oldest);
    }
  }

  /**
   * Read the number of a Gentle Shell start. When it proves a new runtime, end what the old runtimes
   * left running (decision of 2026-11-16, issues #783 and #784).
   */
  function countStart(kind: keyof typeof WORK_COUNTERS, id: string, batch: string, ts: string, changed: Set<string>): void {
    const n = WORK_COUNTERS[kind](id);
    if (n === undefined) return;
    const t = counters[kind];
    if (t.batch !== batch) {
      if (t.batchLast !== undefined) {
        t.earlierMax = Math.max(t.earlierMax, t.batchMax);
        t.earlierLast = t.batchLast;
      }
      t.batch = batch;
      t.batchMax = 0;
      t.batchLast = undefined;
    }
    if (t.earlierLast !== undefined && n <= t.earlierMax) {
      endOldRuntime(t.earlierLast, ts, changed);
      t.earlierMax = 0;
      t.earlierLast = undefined;
      if (kind === "job") jobRuntime += 1;
    }
    t.batchMax = Math.max(t.batchMax, n);
    t.batchLast = { seq, batch };
  }

  /**
   * A counter went back: `last` is the newest start of an EARLIER runtime. Every start the counter
   * met since it last went back is one: a start of the runtime now running would have a lower number
   * than the one that went back, and would itself have gone back first. Runtimes follow each other,
   * so every card that started at or before `last` (or in its batch) belongs to a runtime that is
   * gone, and nothing will ever end it. It ends as `stopped`, the state a lost end already has (a
   * stale notice): no failure, no exit code, the end time of this row. A card that started after
   * `last` may belong to the new runtime and keeps running.
   */
  function endOldRuntime(last: RowMark, ts: string, changed: Set<string>): void {
    for (const [part, held] of ongoingCards) {
      if (!isOngoing(held.card)) {
        ongoingCards.delete(part);
        continue;
      }
      if (held.at.seq > last.seq && held.at.batch !== last.batch) continue;
      settle(held.card, { status: "stopped" }, ts, changed);
      ongoingCards.delete(part);
    }
  }

  /** The held card a `gentleAgents` record names: by its task id, else the one open nested run it matches. */
  function taskCard(info: JsonObject | undefined): PendingTool | undefined {
    const id = field(info, "taskId");
    if (id === undefined) return undefined;
    const held = workCards.get(id);
    if (held !== undefined) return held;
    const agent = field(info, "agent");
    const label = field(info, "label");
    if (agent === undefined || label === undefined) return undefined;
    let found: PendingTool | undefined;
    for (const [part, open] of openNested) {
      if (!isOngoing(open.card)) {
        openNested.delete(part);
        continue;
      }
      if (open.agent !== agent || open.label !== label) continue;
      // Two open runs of one agent and label: either could be this one, so neither is taken.
      if (found !== undefined) return undefined;
      found = open.card;
    }
    if (found === undefined) return undefined;
    openNested.delete(found.part);
    rememberPending(workCards, id, found);
    return found;
  }

  /**
   * The background subagents a call started through a script (pi's `nestedCalls` on its result, #795,
   * pi docs "Nested calls"). pi keeps each nested call's name, arguments and status, never its result,
   * so the task id is not there: a `subagent_run` with `mode: "background"` that returned (`ok`) is
   * ongoing from this row, under the calling card, and ends by the rules every card ends by. A record
   * whose arguments pi left out (over its size limit) shows no mode and starts nothing.
   */
  function startNested(target: PendingTool, nested: JsonValue | undefined, changed: Set<string>): void {
    const calls = detailRows(nested, "calls");
    const parts: Extract<TranscriptPart, { kind: "tool" }>[] = [];
    for (const nestedCall of calls) {
      const name = field(nestedCall, "name");
      if (name?.toLowerCase() !== "subagent_run" || field(nestedCall, "status") !== "ok") continue;
      const args = asRecord(nestedCall.arguments) ?? undefined;
      if (args === undefined || field(args, "mode") !== "background") continue;
      const summary = summarizeToolInput(args);
      const call = classifyToolCall(name, args, summary);
      if (call?.kind !== "task") continue;
      call.ongoing = true;
      const part: Extract<TranscriptPart, { kind: "tool" }> = { kind: "tool", name, summary, call };
      const id = field(nestedCall, "id");
      if (id !== undefined) part.id = id;
      parts.push(part);
      const card = { part, uuid: target.uuid };
      markRunning(card, target.uuid);
      const agent = field(args, "agent");
      const label = field(args, "label");
      if (agent !== undefined && label !== undefined) openNested.set(part, { card, agent, label });
    }
    if (parts.length === 0) return;
    target.part.nested = parts;
    changed.add(target.uuid);
    while (openNested.size > PENDING_MAX) {
      const oldest = openNested.keys().next().value;
      if (oldest === undefined) break;
      openNested.delete(oldest);
    }
  }

  /**
   * Oh My Pi's `task` start (OMP 18.6.1, read off a real session on 2026-10-25). The result answers at
   * once with `details.async: {state: "running", jobId}` and one `details.progress[]` row per subagent
   * (`id`, `agent`, `status: "pending"`). The card is ongoing while the job runs, remembered under the
   * job id and under each progress id, and carries the job id as `jobId`. A failed spawn (`isError`,
   * no `async`) never reaches here. True when the details had this shape at all.
   */
  function startOmpJob(target: PendingTool, raw: JsonValue | undefined): boolean {
    const call = target.part.call;
    if (call?.kind !== "task") return false;
    const job = detailsOf(raw, "async");
    const progress = detailRows(raw, "progress");
    if (job === undefined && progress.length === 0) return false;
    const agent = progress.map((row) => field(row, "agent")).find((a) => a !== undefined);
    if (call.agent === undefined && agent !== undefined) call.agent = agent;
    const running =
      field(job, "state") === "running" || progress.some((row) => OMP_RUNNING_STATUS.has(field(row, "status") ?? ""));
    if (!running) return true;
    // A second job of one name gets `<name>-2` as its job id while its progress id stays `<name>`, so
    // a progress id an ongoing card already holds is left to that card. The job id is taken last and
    // always: it is the name the end notice uses.
    jobLabels.set(target, progress.flatMap((row) => field(row, "id") ?? []));
    for (const row of progress) {
      const id = field(row, "id");
      const held = id === undefined ? undefined : workCards.get(id);
      if (id !== undefined && (held === undefined || held.part.call?.kind !== "task" || held.part.call.ongoing !== true))
        rememberPending(workCards, id, target);
    }
    const jobId = field(job, "jobId") ?? field(progress[0], "id");
    if (jobId !== undefined) {
      rememberPending(workCards, jobId, target);
      call.jobId = jobId;
    }
    call.ongoing = true;
    markRunning(target, target.uuid);
    return true;
  }

  /**
   * The one ongoing job card whose progress names include `label`, or undefined when none or several
   * do. Two same-named jobs and a notice for an id neither holds: ending either could end the wrong
   * one, so neither ends, and the quiet bound clears a count left too high.
   */
  function onlyOngoingByLabel(label: string): PendingTool | undefined {
    const found = new Set<PendingTool>();
    for (const card of workCards.values()) {
      const call = card.part.call;
      if (call?.kind === "task" && call.ongoing === true && jobLabels.get(card)?.includes(label) === true) found.add(card);
    }
    return found.size === 1 ? found.values().next().value : undefined;
  }

  /**
   * Oh My Pi's end of a job: an `async-result` notice (`details.jobs[]`: `jobId`, `label`) or any tool
   * result whose `details.jobs[]` rows carry a `status` (`wait`: `id`, `label`, `status`). A job is
   * found by its id; an id no card holds falls back to its label only when exactly one ongoing card
   * carries that label. Only a final status ends the card, the same set Gentle Shell's notices use.
   */
  function settleOmpJobs(
    rows: readonly JsonObject[],
    statusOf: (row: JsonObject, id: string) => string | undefined,
    ts: string,
    changed: Set<string>,
  ): void {
    for (const row of rows) {
      const id = field(row, "jobId") ?? field(row, "id");
      const label = field(row, "label");
      const key = id ?? label;
      const held = id === undefined ? undefined : workCards.get(id);
      const card = held ?? (label === undefined ? undefined : onlyOngoingByLabel(label));
      if (card === undefined || key === undefined) continue;
      const status = statusOf(row, key);
      if (status !== undefined) settle(card, { status }, ts, changed);
    }
  }

  /**
   * Mark a card ongoing and remember it by id, when its start result says the work is still running.
   * A Gentle Shell job also keeps its job id and `ts`, the start result's time, as when it started
   * (bridge/jobs-journal.ts reads both).
   */
  function startWork(target: PendingTool, raw: JsonValue | undefined, ts: string, changed: Set<string>): void {
    const call = target.part.call;
    if (call?.kind !== "task" && call?.kind !== "execute") return;
    if (detailsOf(raw, "gentleAgents") === undefined && startOmpJob(target, raw)) return;
    const agents = call.kind === "task" ? detailsOf(raw, "gentleAgents") : undefined;
    const jobs = call.kind === "execute" ? detailsOf(raw, "gentleJobs") : undefined;
    const info = agents ?? jobs;
    if (info === undefined) return;
    const agent = field(agents, "agent");
    if (call.kind === "task" && call.agent === undefined && agent !== undefined) call.agent = agent;
    // `subagent_result` asks about work another card started; it never starts any of its own.
    if (target.part.name.toLowerCase() === "subagent_result") return;
    const id = field(info, agents ? "taskId" : "jobId");
    // Before the card is remembered: a number that went back ends the old runtime's cards first.
    if (id !== undefined) countStart(agents ? "task" : "job", id, target.uuid, ts, changed);
    if (id !== undefined) rememberPending(workCards, agents ? id : jobKey(id), target);
    if (call.kind === "execute") {
      if (id !== undefined) call.jobId = id;
      const started = Date.parse(ts);
      if (Number.isFinite(started)) call.startedAt = started;
    }
    const status = field(info, "status");
    if (status === "queued" || status === "running") {
      call.ongoing = true;
      markRunning(target, target.uuid);
    }
    // A foreground run answers once, with its final status. The settle path of a later result skips
    // the card the result belongs to (`other !== target`), so the card settles itself here, which is
    // what marks a failed run failed (#716).
    if (call.kind === "task" && agents !== undefined) settle(target, agents, ts, changed);
  }

  /** A `gentle-agents.result` / `gentle-jobs.notice` row: the work it names has ended. */
  function endNotice(row: PiRow, ts: string, changed: Set<string>): void {
    const type = row.customType;
    if (type === "async-result") {
      const content = customText(row.content);
      settleOmpJobs(detailRows(row.details, "jobs"), (job, id) => field(job, "status") ?? asyncResultStatus(content, id), ts, changed);
      return;
    }
    // A stale notice or stale result is Gentle Shell saying a subagent's end reached the session late
    // or without its result (issue #716; the row shape is a guess, see `staleInfo`).
    if (type === "gentle-agents.stale-notice" || type === "gentle-agents.stale-result") {
      const info = staleInfo(row.details);
      if (info !== undefined) settle(taskCard(info), info, ts, changed);
      return;
    }
    if (type === "gentle-agents.result") {
      const info = detailsOf(row.details, "gentleAgents");
      if (info !== undefined) settle(taskCard(info), info, ts, changed);
      return;
    }
    if (type !== "gentle-jobs.notice") return;
    const info = detailsOf(row.details, "gentleJobs");
    const id = field(info, "jobId");
    if (info !== undefined && id !== undefined) settle(workCards.get(jobKey(id)), info, ts, changed);
  }

  /**
   * The record a stale notice names its subagent by: `details.gentleAgents`, else `details` itself
   * when it carries a `taskId`. It always ends the card, so a status that is not a final one (or is
   * missing) reads as `stopped`, which marks no failure: stale says the end is lost, not that it failed.
   */
  function staleInfo(details: JsonValue | undefined): JsonObject | undefined {
    const inner = detailsOf(details, "gentleAgents") ?? asRecord(details) ?? undefined;
    if (inner === undefined || field(inner, "taskId") === undefined) return undefined;
    const status = field(inner, "status");
    return { ...inner, status: status !== undefined && FINAL_WORK_STATUS.has(status) ? status : "stopped" };
  }

  /**
   * End a held card when `info` (a `gentleAgents` / `gentleJobs` record) reports a final status.
   * The end notice is the usual source; a cancelled subagent has none, and only the status a later
   * `subagent_status` result reports (a real session, 2026-10-15) or the `subagent_cancel` call
   * itself (#784) says it is over. A status still running or queued leaves the card as it is. An
   * ended command keeps `ts`, the time of the row that ended it, as `endedAt`.
   */
  function settle(card: PendingTool | undefined, info: JsonObject, ts: string, changed: Set<string>): void {
    const status = field(info, "status");
    if (status === undefined || !FINAL_WORK_STATUS.has(status)) return;
    const call = card?.part.call;
    if (card === undefined || (call?.kind !== "task" && call?.kind !== "execute")) return;
    delete call.ongoing;
    const ended = Date.parse(ts);
    if (call.kind === "execute" && Number.isFinite(ended)) call.endedAt = ended;
    const exitCode = info.exitCode;
    let failed = status === "failed";
    if (call.kind === "execute" && typeof exitCode === "number" && Number.isFinite(exitCode)) {
      call.exitCode = exitCode;
      failed ||= exitCode !== 0;
    }
    if (failed) {
      if (card.part.result) card.part.result.isError = true;
      else card.part.result = toolResult("", true);
    }
    changed.add(card.uuid);
  }

  /**
   * Gentle Shell sends no notice for a job the agent stopped with `job_stop`, so the stop result is
   * the only record: its `details.gentleJobs` names the job and its final status. Any gentle tool
   * result that carries a final `gentleJobs` status ends the card it names. A card that has already
   * ended keeps its real end time: `settle` would overwrite `endedAt`, so only an ongoing card moves.
   */
  function settleGentleJob(details: JsonValue | undefined, ts: string, changed: Set<string>): void {
    const info = detailsOf(details, "gentleJobs");
    const status = field(info, "status");
    const id = field(info, "jobId");
    if (info === undefined || id === undefined || status === undefined || !FINAL_WORK_STATUS.has(status)) return;
    settleOngoing(workCards.get(jobKey(id)), endInfo(status, info.exitCode), ts, changed);
  }

  /** `settle`, but only for a card still ongoing, so a later look never moves a real end time. */
  function settleOngoing(card: PendingTool | undefined, info: JsonObject, ts: string, changed: Set<string>): void {
    const call = card?.part.call;
    if ((call?.kind !== "execute" && call?.kind !== "task") || call.ongoing !== true) return;
    settle(card, info, ts, changed);
  }

  /**
   * A `job_list` result has one line per job, `id · status · label · duration · path`, and its
   * details hold only a count, so the lines are read as text. Each job it lists as ended settles its
   * card, which covers a job whose exit notice was lost. The end time is the list's `ts`, later than
   * the real end; that is acceptable for a job that has no other record.
   */
  function settleJobList(text: string, ts: string, changed: Set<string>): void {
    for (const line of text.split("\n")) {
      const m = JOB_LIST_LINE.exec(line);
      if (m === null) continue;
      const [, id = "", word = ""] = m;
      const [status = "", code] = word.split(" ");
      const exitCode = code !== undefined && /^-?\d+$/.test(code) ? Number(code) : undefined;
      settleOngoing(workCards.get(jobKey(id)), endInfo(status, exitCode), ts, changed);
    }
  }

  /**
   * A `subagent_list_tasks` result, read as text like `job_list`: its details hold nothing (issue
   * #784). Each task it lists with a final status ends its card, which covers a subagent whose parent
   * runtime went away (`failed`, `last: interrupted`). The end time is the list's.
   */
  function settleTaskList(text: string, ts: string, changed: Set<string>): void {
    for (const line of text.split("\n")) {
      const m = TASK_LIST_LINE.exec(line);
      if (m === null) continue;
      const [, id = "", status = ""] = m;
      settleOngoing(workCards.get(id), { status }, ts, changed);
    }
  }

  // ── THE BRANCH CHAIN ────────────────────────────────────────────────────────
  // pi keeps every branch in ONE append-only log. Every row names its parent, and the session's
  // CURRENT branch is the path from the newest row back to a root. A row whose parent is not the row
  // before it is a rewind, and everything that hung off the old leaf has left the conversation.
  //
  // Measured over 44 real sessions on 2026-09-30: 8 of them fork. This is not an edge case.
  //
  // A rewind is ANNOUNCED by the row that arrives, which is what makes it expressible in a
  // forward-only reducer at all: the turns that left are marked `abandoned` in place and named in
  // `changed`, exactly like a tool result folding onto an earlier call. `Reduction` grows no
  // `removed` (ADR 0073 and its addendum). A rewind BACK onto a marked turn clears the mark the same
  // way, which a remove verb could never have done.
  const chain = new Map<string, BranchLink>();
  let leaf: string | null = null;

  /** A card on a turn the branch left can no longer be folded into: the new branch draws its own. */
  function forget(uuid: string): void {
    if (heldPlan?.uuid === uuid) heldPlan = undefined;
    for (const [id, card] of workCards) if (card.uuid === uuid) workCards.delete(id);
    for (const [part, open] of openNested) if (open.card.uuid === uuid) openNested.delete(part);
  }

  /**
   * Remember this row, and if it rewound, flip the flags the rewind changed. A `beside` row (Oh My
   * Pi 19.9's `model_usage`, a call made next to the turn, such as the title) may hang off an older
   * row without rewinding: it is remembered, and the leaf stays where it was.
   */
  function link(rowId: string, parentId: string | null, entries: TranscriptEntry[], changed: Set<string>, beside: boolean): void {
    if (rowId === "") return; // no identity, so nothing can hang off it and nothing can be walked
    const aside = beside && parentId !== leaf;
    if (parentId !== leaf && !aside) {
      // The path from the new parent back to a root. A parent the chain does not hold (including
      // `null`, pi's own new-root case) yields an empty path, so everything held has left.
      const keep = new Set<string>();
      for (let at = parentId; at !== null && !keep.has(at); at = chain.get(at)?.parentId ?? null) {
        if (!chain.has(at)) break;
        keep.add(at);
      }
      for (const [id, held] of chain) {
        const off = !keep.has(id);
        for (const entry of held.entries) {
          if (off && entry.abandoned !== true) {
            entry.abandoned = true;
            changed.add(entry.uuid);
            forget(entry.uuid);
          } else if (!off && entry.abandoned === true) {
            delete entry.abandoned;
            changed.add(entry.uuid);
          }
        }
      }
    }
    chain.set(rowId, { parentId, entries });
    if (!aside) leaf = rowId;
    if (chain.size > BRANCH_MAX) {
      const oldest = chain.keys().next().value;
      if (oldest !== undefined) chain.delete(oldest);
    }
  }

  /**
   * What one row puts on screen. Pushes into `entries` and names in `changed` any EARLIER turn it
   * edited; the branch bookkeeping is {@link link}'s and runs after this, so every row is a link
   * whether or not it draws anything.
   */
  function draw(row: PiRow, uuid: string, ts: string, entries: TranscriptEntry[], changed: Set<string>, note: UnknownCounter): void {
    const type = row.type;
    // At the READ, not in the branch that declined (`reduce.ts` § `createUnknownCounter`). Every
    // row-kind test below is against a name in `PI_KNOWN.rows`, so a name nobody listed lands here.
    note.row(type);

    // pi's own history rows. Both carry a `summary` the MODEL wrote about the conversation, which is
    // what `role: "summary"` means here and in claude.ts and opencode.ts. A compaction deliberately
    // does NOT mark the turns before `firstKeptEntryId` abandoned: they are still on the branch, and
    // the other two harnesses keep them on screen too.
    if (type === "compaction" || type === "branch_summary") {
      const summary = typeof row.summary === "string" ? stripAnsi(row.summary) : "";
      if (summary.trim() !== "")
        entries.push({ uuid, ts, role: "summary", parts: [{ kind: "text", ...clamp(summary, MAX_TEXT_CHARS) }] });
      return;
    }

    // An extension put this on the operator's screen. `display: false` is the extension talking to
    // the model, which is the same distinction Claude's `isMeta` draws, so it is dropped.
    if (type === "custom_message") {
      if (row.display !== true) return;
      // The notice is still drawn below; it also ends the card that started the work.
      endNotice(row, ts, changed);
      const text = customText(row.content);
      const rows = typeof row.customType === "string" ? ompNotice(row.customType, row.details, text, asyncResultStatus) : undefined;
      if (rows !== undefined) {
        const parts = rows.map((r): TranscriptPart => {
          const name = stripAnsi(r.name);
          const summary = oneLine(stripAnsi(r.summary));
          return { kind: "tool", name, summary, call: { kind: "other", name, summary }, result: toolResult(stripAnsi(r.text), r.failed) };
        });
        entries.push({ uuid, ts, role: "note", parts });
        return;
      }
      if (text.trim() !== "")
        entries.push({ uuid, ts, role: "note", parts: [{ kind: "text", ...clamp(text, MAX_TEXT_CHARS) }] });
      return;
    }

    // `model_change`, `thinking_level_change`, `usage`, `label` and anything later: bookkeeping that
    // draws nothing and is still a LINK in the chain, which is why this returns rather than bailing
    // out of `push`.
    if (type !== "message") return;
    const message = row.message;
    if (message === null || message === undefined || typeof message !== "object" || Array.isArray(message)) return;
    const m: JsonObject = message;
    // Oh My Pi's desk `$ python`: the bash branch below, for its other interpreter.
    if (m.role === "pythonExecution") {
      const parts = bashExecutionParts(m, "python", m.code);
      if (parts.length > 0) entries.push({ uuid, ts, role: "note", parts });
      return;
    }
    // The second discriminator: five roles are read below, and the `user` fallback at the bottom
    // would otherwise swallow a sixth silently.
    note.role(m.role);
    noteBlockTypes(note, m.content);

    if (m.role === "toolResult") {
      // Oh My Pi's `wait` (and any result that lists jobs with a status) settles the jobs it names,
      // whether or not its own call is still held.
      settleOmpJobs(detailRows(m.details, "jobs"), (job) => field(job, "status"), ts, changed);
      const id = typeof m.toolCallId === "string" ? m.toolCallId : "";
      const target = pendingTools.get(id);
      const resultText = stripAnsi(textBlocks(m.content));
      const isError = m.isError === true;
      // Gentle Shell's `job_stop` (and any gentle result with a final job status) ends the job it names.
      settleGentleJob(m.details, ts, changed);
      if (m.toolName === "job_list" && detailsOf(m.details, "gentleJobs")?.jobId === undefined) settleJobList(resultText, ts, changed);
      if (m.toolName === "subagent_list_tasks") settleTaskList(resultText, ts, changed);
      const image = extractImage(m.content);
      if (target?.foldInto) {
        // A call that drew no part of its own: its result lands on the card it folds into.
        const card = target.foldInto;
        pendingTools.delete(id);
        if (card.part.call?.kind === "plan") {
          const tasks = resultTasks(m.details);
          if (tasks !== undefined) card.part.call.tasks = tasks;
        } else {
          // `subagent_result`: the answer replaces the start notice's text. The work is over only
          // when the status it reports says so: one asked for too early answers "running".
          card.part.result = toolResult(resultText, isError, image);
          const info = detailsOf(m.details, "gentleAgents");
          if (info !== undefined) settle(card, info, ts, changed);
        }
        changed.add(card.uuid);
      } else if (target) {
        // Mutated in place — the part already sits in an emitted entry, which is why results attach
        // without reordering anything.
        pendingTools.delete(id);
        target.part.result = toolResult(resultText, isError, image);
        // `details` rides on the RESULT ROW, not on a content block — it is pi's own record of what
        // the call did, and the only place a patch or an answer ever appears.
        if (target.part.call) enrichCall(target.part.call, m.details, resultText, isError, target.questionIds, target.written);
        // A foreground run was ongoing from its call (see `toolCall` below); any result ends that,
        // a failed or interrupted one too. A start result that says the work runs on sets it again.
        if (foregroundRuns.has(target.part) && target.part.call?.kind === "task") delete target.part.call.ongoing;
        if (!isError) startWork(target, m.details, ts, changed);
        // Subagents a script inside this call started (#795).
        startNested(target, m.nestedCalls, changed);
        // Both mutations above landed in a turn that went out rows ago. Name it.
        changed.add(target.uuid);
        // A status call about ANOTHER card's task (`subagent_status`, `subagent_cancel`).
        const info = detailsOf(m.details, "gentleAgents");
        const other = taskCard(info);
        if (info !== undefined && other !== undefined && other !== target) settle(other, info, ts, changed);
        // gentle-pi's `subagent_cancel` answers `Cancelled task <id>.` with empty details and writes no
        // end row (#784), so the call's own `task_id` names the card. An error (`Error: task <id> is
        // not running.`) ends nothing.
        if (target.cancels !== undefined && !isError && !/^\s*error\b/i.test(resultText))
          settleOngoing(workCards.get(target.cancels), { status: "cancelled" }, ts, changed);
      } else if (resultText.trim() !== "" || image.url !== undefined || image.notes.length > 0) {
        // Orphan result (its call fell outside a tail-read window) — kept unattached so the window
        // never silently drops output.
        entries.push({
          uuid,
          ts,
          role: "assistant",
          parts: [
            {
              kind: "tool",
              name: typeof m.toolName === "string" ? m.toolName : "result",
              summary: "",
              result: toolResult(resultText, isError, image),
            },
          ],
        });
      }
      return;
    }

    // A desk `!command`. Its own role, its own shape, and a note rather than speech.
    if (m.role === "bashExecution") {
      const parts = bashExecutionParts(m);
      if (parts.length > 0) entries.push({ uuid, ts, role: "note", parts });
      return;
    }

    // pi's context injection: `content` is a STRING here, plus `sections` and `toolsAdded`, so the
    // block walk below would find nothing anyway. Refused by name rather than by accident, and NOT
    // collapsed into `user`, which is what it used to fall through to.
    // Oh My Pi's `developer` rows are the harness talking to the model (its system reminders), which
    // its own terminal does not print: dropped, as a `display: false` custom message is.
    if (m.role === "system" || m.role === "developer") return;

    const role: TranscriptEntry["role"] = m.role === "assistant" ? "assistant" : "user";
    const parts: TranscriptPart[] = [];
    // `content` is a block list in pi's own log, and a plain STRING in the same format as OpenClaw
    // writes it (journal/openclaw.ts), where every user turn is one. A string is one text block:
    // walking arrays alone dropped every OpenClaw user turn without a trace (issue #401).
    const content: JsonValue[] =
      typeof m.content === "string" ? [{ type: "text", text: m.content }] : Array.isArray(m.content) ? m.content : [];
    for (const b of content) {
      // A `continue` over the BLOCK, not the row: the other blocks of this turn still count.
      if (b === null || typeof b !== "object" || Array.isArray(b)) continue;
      if (b.type === "text" && typeof b.text === "string") {
        if (b.text.trim() !== "")
          parts.push({ kind: "text", ...clamp(stripAnsi(b.text), MAX_TEXT_CHARS) });
      } else if (b.type === "thinking" && typeof b.thinking === "string") {
        if (b.thinking.trim() !== "")
          parts.push({ kind: "thinking", ...clamp(stripAnsi(b.thinking), MAX_TEXT_CHARS) });
      } else if (b.type === "image" && typeof b.data === "string") {
        const mimeType = typeof b.mimeType === "string" ? b.mimeType : undefined;
        const image = resolveImage(b.data, mimeType);
        // A reference this build refuses to load contributes NO part, rather than a broken <img>.
        // A picture over the cap becomes a text line, so the person sees it was left out.
        // Assigned, never conditionally spread: an unnamed mime type leaves the key OFF.
        if (image !== null && "note" in image) {
          parts.push({ kind: "text", text: image.note });
        } else if (image !== null) {
          const part: Extract<TranscriptPart, { kind: "image" }> = { kind: "image", url: image.url };
          if (mimeType !== undefined) part.mimeType = mimeType;
          parts.push(part);
        }
      } else if (b.type === "toolCall") {
        const name = typeof b.name === "string" ? b.name : "tool";
        // pi passes `arguments` as a real object (Codex passes a JSON string) — no parse needed.
        const omp = ompCall(name, b.arguments);
        const summary = omp?.summary ?? summarizeToolInput(b.arguments);
        const part: Extract<TranscriptPart, { kind: "tool" }> = {
          kind: "tool",
          name,
          summary,
          call: omp?.call ?? classifyToolCall(name, b.arguments, summary),
        };
        // A call that folds into an earlier card draws nothing: a `todo` update into the held plan,
        // a `subagent_result` into the card of its `task_id` (ADR 0119).
        const input = b.arguments !== null && typeof b.arguments === "object" && !Array.isArray(b.arguments) ? b.arguments : {};
        const lower = name.toLowerCase();
        let foldInto: PendingTool | undefined;
        // `write` (Gentle Shell) and `init` (Oh My Pi) start a list, so each draws its own card.
        if (lower === "todo" && input.action !== "write" && input.op !== "init") {
          foldInto = heldPlan;
          // A `clear` ends the list: its result is empty, so the card keeps the list as it last
          // stood, and the next `add` starts a card of its own.
          if (input.action === "clear") heldPlan = undefined;
        }
        else if (lower === "subagent_result") foldInto = workCards.get(field(input, "task_id") ?? "");
        if (foldInto !== undefined) {
          if (typeof b.id === "string") rememberPending(pendingTools, b.id, { part, uuid, foldInto });
          continue;
        }
        if (lower === "todo") heldPlan = { part, uuid };
        // A foreground subagent counts as running from its call until its result (#711).
        if (lower === "subagent_run" && part.call?.kind === "task" && input.mode !== "background") {
          part.call.ongoing = true;
          foregroundRuns.add(part);
          markRunning({ part, uuid }, uuid);
        }
        if (typeof b.id === "string") {
          part.id = b.id;
          // The turn is named here, before it exists, because `uuid` is read off the row above and
          // the part is already the object the turn will carry. `rememberPending` is what keeps an
          // orphan call from growing this map for the life of a session.
          const pending: PiPending = { part, uuid };
          if (part.call?.kind === "question") {
            const ids = questionIdsOf(b.arguments);
            if (ids.size > 0) pending.questionIds = ids;
          }
          const written = name === "write" ? asRecord(b.arguments ?? null)?.content : undefined;
          if (typeof written === "string") pending.written = writtenLines(written);
          const cancels = lower === "subagent_cancel" ? field(input, "task_id") : undefined;
          if (cancels !== undefined) pending.cancels = cancels;
          rememberPending(pendingTools, b.id, pending);
        }
        parts.push(part);
      }
    }

    // A row with nothing renderable contributes no turn, which is not the same as contributing
    // nothing: the stop note below may still be owed.
    if (parts.length > 0) entries.push({ uuid, ts, role, parts });
    // AFTER the turn it belongs to, and under a uuid of its own so both can be held at once. A
    // derived uuid is safe: a uuid is only ever an identity here, matched by `?before=` against turns
    // already parsed and by the live window's own index, and `<row>:stop` collides with nothing pi
    // writes. 47 of the 52 measured rows carry no turn at all, so usually this IS the row's only
    // entry; the five that carry both are why it is not simply the row's own id.
    const stopped = stopNote(m);
    // omp writes no row for an attempt it retries, so an `error` row of its own is how the turn ended. `errorId`
    // is a field only omp writes; pi logs every attempt, so its note claims nothing.
    const failed = m.stopReason === "error" && typeof m.errorId === "number" ? ({ failed: true } as const) : {};
    if (stopped !== null) entries.push({ uuid: `${uuid}:stop`, ts, role: "note", parts: [stopped], ...failed });
  }

  function push(line: string): Reduction {
    const entries: TranscriptEntry[] = [];
    const changed = new Set<string>();
    if (line.trim() === "") return NO_CHANGE;
    let parsed: JsonValue;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue by construction — naming it keeps every field
      // read below a checked property access.
      parsed = JSON.parse(line) as JsonValue;
    } catch {
      return NO_CHANGE; // partial trailing write, or the clipped first line of a tail read
    }
    // A line that parses to a scalar (or a bare `null`, which used to reach `.type` and THROW) has
    // no row shape — skip it exactly as an unparseable line is skipped.
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return NO_CHANGE;
    const row: PiRow = parsed;
    seq += 1;
    // THE HEADER IS NOT A LINK. Its `id` is the SESSION's uuid, and the first message's `parentId` is
    // `null` rather than that id, so feeding it to the chain would make every first row look like a
    // rewind.
    if (row.type === "session") return NO_CHANGE;
    // Oh My Pi's `/clear` starts the conversation again in the SAME file, and marks the place with a
    // `reset_boundary` row. The row is a new root, so every turn before it leaves the branch, the way a
    // cleared conversation leaves the screen where a clear opens a new file; a jump back to one of those
    // turns brings them back.
    if (row.type === "reset_boundary") row.parentId = null;

    const uuid = typeof row.id === "string" ? row.id : "";
    const ts = typeof row.timestamp === "string" ? row.timestamp : "";
    draw(row, uuid, ts, entries, changed, unknown);
    // Unconditional, and after `draw`: a row that renders nothing is still somebody's parent, so the
    // chain has to hold it or the next rewind would walk past a hole and abandon the live branch.
    link(uuid, typeof row.parentId === "string" ? row.parentId : null, entries, changed, row.type === "model_usage");
    // `reduction` rather than `NO_CHANGE` at the exit, because the mutating branches above may have
    // named a turn without adding one, and spelling it this way means a later mutation cannot
    // silently lose its report.
    return reduction(entries, changed);
  }

  // No queue in this format's log: see `RowReducer.queued`.
  return { push, unknowns: unknown.tally, queued: noQueue };
}

/** The resume flags of each harness, by the harness's binary (`omp --help`, `pi --help`). */
const RESUME_FLAGS: ReadonlyMap<string, readonly string[]> = new Map([
  // Oh My Pi: `-r, --resume=<value>`, "by ID prefix, path, or picker if omitted".
  ["omp", ["--resume", "-r"]],
  // pi: `--resume` only opens a picker and takes no value; `--session <path|id>` names the session,
  // and `--session-id <id>` names it too, creating it when this folder has none by that id (#780).
  ["pi", ["--session", "--session-id"]],
]);

/**
 * The pi or omp process among the pane's foreground, or null. The send path's own answer
 * ({@link paneHarnessOf}, the profiles' binary table), so the journal and a send never name the pane's
 * harness differently (#793). Argv alone, with no pid check: the journal types nothing, and what it
 * reads by the answer (a resume flag, a label) passes its own checks after.
 */
export function piProcessOf(processes: readonly ForegroundProcess[]): HarnessProcess | null {
  const found = paneHarnessOf(processes, profileBinaries(), null);
  return found !== null && RESUME_FLAGS.has(found.harness) ? found : null;
}

/**
 * The value of the pane's resume flag (`omp --resume <v>`, `omp -r <v>`, `--resume=<v>`, `pi --session
 * <v>`, `pi --session-id <v>`), or null: no pi or omp process, no such flag, or the flag with no value (the picker; a next
 * word that is itself a flag is no value). The first process that runs the harness answers.
 */
export function resumeValueOf(processes: readonly ForegroundProcess[] | undefined): string | null {
  if (processes === undefined) return null;
  const found = piProcessOf(processes);
  if (found === null) return null;
  const flags = RESUME_FLAGS.get(found.harness) ?? [];
  const argv = found.process.argv;
  const from = found.script === undefined ? 1 : argv.indexOf(found.script) + 1;
  for (let i = from; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--") return null;
    for (const flag of flags) {
      if (word === flag) {
        const next = argv[i + 1];
        return next === undefined || next === "" || next.startsWith("-") ? null : next;
      }
      if (word.startsWith(`${flag}=`)) {
        const inline = word.slice(flag.length + 1);
        return inline === "" ? null : inline;
      }
    }
  }
  return null;
}

/**
 * Real filesystem source rooted at pi's `sessions` directory.
 *
 * Two ref kinds, because pi's hook reports whichever it has:
 *  - `path` — the common case. Confined to the root after symlink resolution, so a path pointing
 *    anywhere else resolves to null and reads to the client as an ordinary "no log". A path whose
 *    file pi has not written yet is a new empty session instead (`pending`, #526).
 *  - `id`   — the fallback. The uuid is the filename SUFFIX (`<ISO-ts>_<uuid>.jsonl`) inside a
 *    per-cwd directory, so this is a scan of the project dirs, cached after the first hit.
 */
export class PiTranscriptSource implements TranscriptSource {
  // The root must travel with the cached path so cache hits re-check per-root symlink containment.
  private readonly pathCache = new Map<string, { path: string; root: string }>();

  private readonly rootsNow: () => string[];

  /** The roots now: fixed, or the live list an added account joins (M101). */
  private get roots(): string[] {
    return this.rootsNow();
  }

  private readonly places: PiPlaces;

  private readonly processStart: (pid: number) => Promise<number | null>;

  /**
   * One sessions directory or several (a second `PI_CODING_AGENT_DIR`), searched in order. `places`
   * is the home and temp folder the harness names its folders from; the bridge's own by default,
   * since the harness runs on the bridge's machine. Tests hand in their own. `options.processStartMs`
   * answers when a process started (default: the real one); tests inject a fake so nothing forks.
   */
  constructor(
    roots: RootSource,
    places: PiPlaces = { home: homedir(), tmp: tmpdir() },
    options: PiSourceOptions = {},
  ) {
    this.rootsNow = rootReader(roots);
    this.places = places;
    this.processStart = options.processStartMs ?? processStartMs;
  }

  /**
   * The session a pane in `cwd` runs, for a pane that names none (M79 spec 02): a multiplexer with no
   * pi integration (herdr-core, tmux, zellij) reports no session, only the pane's folder.
   *
   * pi and Oh My Pi file a session under a folder named from the cwd, and write the cwd into the
   * session row near the top of the log. The folder name is lossy (`/` and `-` both become `-`), so
   * it only narrows the search: the session row must match the cwd lexically, or resolve to this pane's
   * cwd. An exact lexical match still works when that path no longer exists; a lossy folder name alone
   * never identifies a session. The newest matching log (by mtime, so a resumed session being written
   * wins) is the pane's.
   * Bounded: a few folders read, {@link MAX_DISCOVER_CANDIDATES} files stat'd, and at most
   * {@link MAX_DISCOVER_READS} heads read, newest first.
   *
   * A log that started before the pane's harness process is never the pane's session (M79 spec 06):
   * pi writes no log before its first reply, so a fresh pane in a folder with an older log would
   * show that older conversation. When `hints.processes` names a pid whose start time is known, the
   * logs that started more than {@link START_SLACK_MS} before it are skipped; with no pid or no
   * readable start the folder walk stands as it was.
   *
   * The pane's terminal label comes first (#675): `<harness>.session_file=<absolute path>`, set from
   * inside the terminal by the harness itself, names the live log, which `/new` or `/resume` can move
   * past the command line ({@link PiTranscriptSource.labelledSession}). Then the command line, as it does for Muse: `omp --resume <log or id>`
   * and `pi --session <log or id>` name the session exactly, so two panes in one folder each read
   * their own ({@link PiTranscriptSource.namedSession}). A log named that way is the pane's whatever its
   * age, so the start-time floor below does not apply to it.
   *
   * With a pi or omp neighbour in the same folder (`hints.shared`) and a command line that names no
   * session, the answer is no session, because the newest log could be the neighbour's (#508). The
   * answer is an `id` ref, so it goes through the same `resolve` and containment as a reported one.
   */
  async discoverSession(cwd: string, hints?: DiscoverHints): Promise<AgentSessionRef | null> {
    if (!isAbsolute(cwd)) return null;
    const discovery = await piDiscoveryContext(cwd, this.roots, this.places);
    const labelled = await this.labelledSession(discovery, hints);
    if (labelled !== null) return labelled;
    const named = await this.namedSession(discovery, hints?.processes);
    if (named !== null) return named;
    if (hints?.shared === true) return null;
    const candidates: { id: string; path: string; root: string; mtimeMs: number }[] = [];
    for (const root of discovery.roots) {
      if (root.realPath === null) continue;
      for (const folder of discovery.folders) {
        let names: string[];
        try {
          names = await readdir(join(root.path, folder));
        } catch {
          continue;
        }
        // The name starts with the ISO start time, so name order is start order: the newest starts
        // are stat'd first when a folder holds more than the cap.
        for (const name of names.toSorted().toReversed()) {
          if (candidates.length >= MAX_DISCOVER_CANDIDATES) break;
          const id = /_([^_/]+)\.jsonl$/u.exec(name)?.[1];
          if (id === undefined || !isPiSessionId(id)) continue;
          const path = join(root.path, folder, name);
          const meta = await statFile(path);
          if (meta === null) continue;
          candidates.push({ id: id.toLowerCase(), path, root: root.path, mtimeMs: meta.mtimeMs });
        }
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const harnessStartMs = candidates.length === 0 ? null : await this.harnessStart(hints);
    const eligible: typeof candidates = [];
    for (const candidate of candidates) {
      if (eligible.length >= MAX_DISCOVER_READS) break;
      if (harnessStartMs !== null && (await predatesHarness(candidate, harnessStartMs))) continue;
      eligible.push(candidate);
    }
    for (const candidate of eligible) {
      const contained = await containedRealpath(candidate.path, candidate.root);
      if (contained === null) continue;
      if (!(await sessionCwdMatches(await sessionCwdOf(contained), discovery))) continue;
      this.pathCache.set(candidate.id, { path: contained, root: candidate.root });
      return { kind: "id", value: candidate.id };
    }
    return null;
  }

  /**
   * Which harness's `<harness>.session_file` label this pane may read, or undefined.
   *
   * Foreground argv wins when it names a known harness binary, so an omp process never reads a pi
   * label and a pane whose foreground moved to another harness (claude, codex) never reads a stale
   * pi/omp label. When argv names no known harness binary (for example npm's Windows shim running
   * `node.exe ...\pi-coding-agent\dist\cli.js`, a multiplexer that omits argv, or a tool child
   * running under pi), fall back to the pane's own harness identity (`hints.agent`) when that is pi
   * or omp (#942).
   */
  private labelHarnessOf(hints: DiscoverHints): string | undefined {
    if (hints.processes !== undefined) {
      const running = paneHarnessOf(hints.processes, profileBinaries(), null)?.harness;
      if (running !== undefined) return RESUME_FLAGS.has(running) ? running : undefined;
    }
    const agent = hints.agent?.trim().toLowerCase();
    return agent !== undefined && RESUME_FLAGS.has(agent) ? agent : undefined;
  }

  /**
   * The session the pane's terminal label names (#675, #942), or null. The key is `<harness>.session_file`,
   * built from the harness the pane runs ({@link labelHarnessOf}), so an omp pane never reads the pi label
   * and the reverse. The value is a hint under ADR 0024 and passes {@link namedByPath}, the check the
   * command line's path passes: inside a root after symlink resolution, directly in a folder this cwd
   * is filed under, a session id for a name. A relative path, or any failure, is null and falls to the
   * next step. Never throws.
   */
  private async labelledSession(discovery: PiDiscoveryContext, hints: DiscoverHints | undefined): Promise<AgentSessionRef | null> {
    if (hints?.labels === undefined) return null;
    const harness = this.labelHarnessOf(hints);
    if (harness === undefined) return null;
    const value = hints.labels[`${harness}.session_file`];
    if (value === undefined || !isAbsolute(value)) return null;
    try {
      return await this.namedByPath(value, discovery);
    } catch {
      return null;
    }
  }

  /**
   * The session the pane's foreground command line names (#675), or null when it names none that this
   * pane may read. The value is attacker-shaped, so it is only ever a lookup key:
   *  - a path must be a `<ISO-ts>_<uuid>.jsonl` file that really lies (symlinks resolved) inside one of
   *    the sessions roots, in a folder this cwd is filed under ({@link piSessionFolderNames});
   *  - an id must be a uuid that is the exact suffix of a log in one of those folders.
   * Anything else is null, which reads as "the command line names nothing" and falls to the folder walk
   * (or the shared-folder refusal). Never throws.
   */
  private async namedSession(discovery: PiDiscoveryContext, processes: readonly ForegroundProcess[] | undefined): Promise<AgentSessionRef | null> {
    const value = resumeValueOf(processes);
    if (value === null) return null;
    try {
      if (isPiSessionId(value)) return await this.namedById(value.toLowerCase(), discovery);
      return await this.namedByPath(isAbsolute(value) ? value : join(discovery.cwd, value), discovery);
    } catch {
      return null;
    }
  }

  private async namedById(id: string, discovery: PiDiscoveryContext): Promise<AgentSessionRef | null> {
    const suffix = `_${id}.jsonl`;
    for (const root of discovery.roots) {
      if (root.realPath === null) continue;
      // Only the folders this cwd is filed under: a command line names a session of THIS pane's
      // folder, so an id must not reach a log another folder holds. Inside them, the same order as
      // `resolve` uses, so both lookups land on the same log for one id.
      const contained = await newestNamed(root.path, discovery.folders, suffix);
      if (contained === null) continue;
      this.pathCache.set(id, { path: contained, root: root.path });
      return { kind: "id", value: id };
    }
    return null;
  }

  private async namedByPath(path: string, discovery: PiDiscoveryContext): Promise<AgentSessionRef | null> {
    const id = /_([^_/\\]+)\.jsonl$/u.exec(basename(path))?.[1];
    if (id === undefined || !isPiSessionId(id)) return null;
    for (const root of discovery.roots) {
      if (root.realPath === null) continue;
      const contained = await containedRealpath(path, root.path);
      if (contained === null) continue;
      // Directly under a folder this cwd is filed under, not merely somewhere in the root.
      let matchesFolder = false;
      for (const folder of discovery.folders) {
        if (await discovery.samePath(dirname(contained), join(root.realPath, folder))) {
          matchesFolder = true;
          break;
        }
      }
      if (!matchesFolder) continue;
      this.pathCache.set(id.toLowerCase(), { path: contained, root: root.path });
      return { kind: "id", value: id.toLowerCase() };
    }
    return null;
  }

  /** When the pane's harness process started: the first foreground process with a pid, or null. */
  private async harnessStart(hints: DiscoverHints | undefined): Promise<number | null> {
    const pid = hints?.processes?.find((p) => p.pid !== undefined)?.pid;
    if (pid === undefined) return null;
    return this.processStart(pid);
  }

  async resolve(ref: AgentSessionRef): Promise<string | null> {
    if (ref.kind === "path") {
      // No shape validation is possible on a free-form path — containment IS the validation. No root
      // built this name, so every configured root is asked whether the file is its own; the first
      // that really contains it answers (files.ts header).
      if (!ref.value.endsWith(".jsonl")) return null;
      if (!(await exists(ref.value))) return null;
      return containedRealpathIn(ref.value, this.roots);
    }

    if (!isPiSessionId(ref.value)) return null;
    const sessionId = ref.value;
    const cached = this.pathCache.get(sessionId);
    if (cached !== undefined) {
      // A root that left the config (an account removed) serves nothing more, cache or not.
      const real = this.roots.includes(cached.root) ? await containedRealpath(cached.path, cached.root) : null;
      if (real !== null) return real;
      this.pathCache.delete(sessionId);
    }

    const suffix = `_${sessionId.toLowerCase()}.jsonl`;
    for (const root of this.roots) {
      const hit = await this.findUnder(root, suffix);
      if (hit === null) continue; // absent here, or present but not this root's to serve
      this.pathCache.set(sessionId, { path: hit, root });
      return hit;
    }
    return null;
  }

  /**
   * Where a `path` ref's log will be, while pi has not written it yet (#526).
   *
   * pi names a new session the moment it starts one, on launch and after `/new`, and writes the file
   * only when the first reply is saved (`SessionManager._persist`, pi 0.87.1). Herdr reports the path
   * at once, so for that gap the ref names a file that does not exist. `resolve` answers null for it,
   * which reads as "no log"; this answers the key the file WILL have, so the live window can show a
   * new, empty session and start reading when the file appears.
   *
   * The same confinement as `resolve`, moved one level up because there is no file to resolve yet:
   *  - the name must be pi's own (`<ISO-ts>_<session-uuid>.jsonl`), so a free-form path is refused;
   *  - NOTHING may exist at the path, not even a dangling symlink: a file that exists goes through
   *    `resolve` and its containment, and a refused one must never come back here as "empty";
   *  - the FOLDER must exist and lie inside a sessions root after symlink resolution, and the key is
   *    built from that real folder, which is the spelling `resolve` answers once the file exists, so
   *    both name one live window.
   */
  async pending(ref: AgentSessionRef): Promise<string | null> {
    if (ref.kind !== "path") return null;
    const name = basename(ref.value);
    const id = /_([^_]+)\.jsonl$/.exec(name)?.[1];
    if (id === undefined || !isPiSessionId(id)) return null;
    if (await lstat(ref.value).then(() => true, () => false)) return null;
    const folder = await containedRealpathIn(dirname(ref.value), this.roots);
    return folder === null ? null : join(folder, name);
  }

  /**
   * The log whose name ends in `suffix` under one sessions root, contained by that root: every
   * project folder is read, in the order {@link newestNamed} keeps.
   */
  private async findUnder(root: string, suffix: string): Promise<string | null> {
    let dirs: string[];
    try {
      dirs = await readdir(root);
    } catch {
      return null; // no sessions root at all — nothing to serve
    }
    return newestNamed(root, dirs, suffix);
  }

  stat = statFile;

  load = loadTail;

  /**
   * The live read. A `path`-kind ref changes nothing about it: `resolve` confines the path to a
   * configured root and returns the REAL path, and the cursor is taken on whatever `resolve`
   * answered — so a ref that starts naming a different log resets rather than resuming at a byte
   * offset that means nothing in it.
   */
  readSince = readSinceFile;
}

/**
 * What a pi or Oh My Pi log calls the session (JournalAdapter.nameProbe): the head row and the cache
 * probe's tail.
 *
 * Oh My Pi 18.10 keeps the session's CURRENT title in a padded `title` row at the top of the file and
 * rewrites it in place (measured 2026-11-13: line 1 of every session that has one), and logs each
 * change as a `title_change` row. Both carry `source`, typed `"auto" | "user"` in Oh My Pi
 * (`TitleChangeEntry` in pi-agent-core `compaction/entries.ts`, `SessionTitleSource` in pi-coding-agent
 * `session/agent-session.ts`, read 2026-11-13 on 18.6.1): `user` is a title the person set, `auto` the
 * one Oh My Pi gave the session. Only `user` counts as the person's: a missing or unknown source is the
 * agent's, so `COLLIE_REDACT` masks it. pi 1.1.0 appends a `session_info` row with the `name` the
 * person gave (`/name`). An empty title or name clears it.
 */
async function piNameProbe(source: PiTranscriptSource, ref: AgentSessionRef): Promise<NameReading | null> {
  const head = rowOf(await probeHeadLine(source, ref));
  const tail = await probeTail(source, ref);
  if (head === null && tail === null) return null;
  return piNamesOf(head, tail?.lines ?? []);
}

/** The `source` values that mark a title the person set (see {@link piNameProbe}). */
const PERSON_TITLE_SOURCES: ReadonlySet<string> = new Set(["user"]);

/** Which of the two names a pi title row sets: the person's on a known person source, else the agent's. */
function titleSide(row: JsonObject): "person" | "agent" {
  const from = stringField(row, "source");
  return from !== undefined && PERSON_TITLE_SOURCES.has(from) ? "person" : "agent";
}

/** The names in a pi log's head row and tail window, newest wins (see {@link piNameProbe}). Pure. */
export function piNamesOf(head: JsonObject | null, lines: readonly string[]): NameReading {
  const reading: NameReading = {};
  // The header is the current title; a `title_change` in the tail stands in only for a log without one.
  const header = head !== null && head.type === "title" ? head : null;
  const titled = header ?? newestOf(lines, (row) => (row.type === "title_change" ? row : undefined)) ?? null;
  const title = titled === null ? undefined : stringField(titled, "title");
  if (titled !== null && title !== undefined) reading[titleSide(titled)] = title.trim() === "" ? null : title;
  const named = newestOf(lines, (row) => (row.type === "session_info" ? stringField(row, "name") : undefined));
  if (named !== undefined) reading.person = named.trim() === "" ? null : named;
  return reading;
}

/** pi's journal adapter. `agent` matches the Herdr snapshot's `agent` string. */
export function piJournal(roots: RootSource): JournalAdapter {
  const source = new PiTranscriptSource(roots);
  const catalog = new WindowCatalog();
  const costs = new FileSum('"cost"', piRowCost);
  return {
    agent: "pi",
    source,
    parse: parsePiTranscript,
    reducer: createPiReducer,
    // A pane on a multiplexer without pi's Herdr integration names no session; its folder finds it.
    discover: (cwd: string, hints?: DiscoverHints) => source.discoverSession(cwd, hints),
    sharedFolderBlind: true,
    cacheProbe: (ref) => piCacheProbe(source, ref, catalog, costs),
    nameProbe: (ref) => piNameProbe(source, ref),
  };
}

/** The folders a harness names its session folders from. */
export interface PiPlaces {
  readonly home: string;
  readonly tmp: string;
}

/** What a {@link PiTranscriptSource} takes besides its roots; tests inject a fake start function. */
export interface PiSourceOptions {
  readonly processStartMs?: (pid: number) => Promise<number | null>;
}

/**
 * How much earlier than the harness process a log may start and still count as its own. The
 * process start has about one second of precision (clock ticks, `ps` elapsed seconds) and the
 * harness names its log a moment after it starts, so a log written right at the start must not be
 * lost to rounding. A log older than this is a previous run's.
 */
const START_SLACK_MS = 5000;

/**
 * The log named `<ISO-ts>_<id>.jsonl` (`suffix` is `_<id>.jsonl`) in `folders` of `root` that `root`
 * contains, or null. ONE order for every lookup by id (`resolve` over all project folders, a command
 * line's id over the cwd's own), so two lookups of one id cannot land on two logs: newest name first
 * across the folders, since pi starts a name with the session's start time; a tie on the name goes to
 * the folder that sorts first. A refused match is skipped for the next (#840, see {@link
 * firstContained}). An unreadable folder is passed over.
 */
async function newestNamed(root: string, folders: readonly string[], suffix: string): Promise<string | null> {
  const hits: { dir: string; name: string }[] = [];
  for (const dir of folders) {
    let names: string[];
    try {
      names = await readdir(join(root, dir));
    } catch {
      continue;
    }
    for (const name of names) if (name.toLowerCase().endsWith(suffix)) hits.push({ dir, name });
  }
  hits.sort((a, b) => descendingText(a.name, b.name) || descendingText(b.dir, a.dir));
  return firstContained(
    hits.map((hit) => join(root, hit.dir, hit.name)),
    root,
  );
}

/** A sort order on names: the larger first, by code unit, so a time-stamped name sorts newest first. */
function descendingText(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/**
 * When a session log started: the ISO time in its file name (`2026-10-30T10-00-00-000Z_<id>.jsonl`,
 * colons written as dashes), else the file's birth time (ctime where the file system keeps none).
 * Infinity when neither is readable, so an unreadable log is never skipped by the start rule.
 */
async function logStartMs(path: string): Promise<number> {
  const stamp = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:[-.](\d{1,3}))?Z_/u.exec(basename(path));
  if (stamp !== null) {
    const parsed = Date.parse(`${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${(stamp[5] ?? "0").padEnd(3, "0")}Z`);
    if (Number.isFinite(parsed)) return parsed;
  }
  try {
    const st = await stat(path);
    return st.birthtimeMs > 0 ? st.birthtimeMs : st.ctimeMs;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * True when `log` belongs to an earlier run than the harness process that started at `harnessStartMs`:
 * it started before that (minus the slack) AND nothing wrote to it since the process started. A
 * resumed session keeps its old file name but is being written, so its mtime clears it.
 */
async function predatesHarness(log: { path: string; mtimeMs: number }, harnessStartMs: number): Promise<boolean> {
  if (log.mtimeMs >= harnessStartMs) return false;
  return (await logStartMs(log.path)) < harnessStartMs - START_SLACK_MS;
}

/** Most session logs a discovery stats before it stops looking. */
const MAX_DISCOVER_CANDIDATES = 500;

/** Most session logs a discovery head-reads, newest first; past this the answer is "no session". */
const MAX_DISCOVER_READS = 20;

/** How much of a log's head holds its session row (Oh My Pi puts a 256-byte title row first). */
const SESSION_ROW_BYTES = 16 * 1024;

/** A path's separators and drive colon as the harness writes them into a folder name. */
function encodePath(path: string): string {
  return path.replace(/[/\\:]/gu, "-");
}

/** `relative(from, to)` when `to` is `from` or inside it, else null. */
function inside(from: string, to: string): string | null {
  if (from === "") return null;
  const rel = relative(from, to);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)) ? rel : null;
}

/**
 * Every folder name a pi-format harness files a session for `cwd` under, one per naming rule:
 *  - pi (0.87.x) and Oh My Pi outside home and temp: `--<cwd, no leading slash, / \ : as ->--`
 *    (`getDefaultSessionDirPath`; omp `encodeLegacyAbsoluteSessionDirName`);
 *  - Oh My Pi (18.x) under the temp folder: `-tmp-<relative>`, `-tmp` for the temp folder itself;
 *  - Oh My Pi under home: `-<relative>`, `-` for home itself (omp `session-paths.ts`).
 * A name only narrows the search; the session row's cwd decides.
 */
export function piSessionFolderNames(cwd: string, places: PiPlaces): string[] {
  const clean = dropExtendedPrefix(cwd);
  const trimmed = /^[a-zA-Z]:[\\/]+$/u.test(clean) || /^[/\\]+$/u.test(clean) ? clean : clean.replace(/[\\/]+$/u, "");
  const names = [`--${encodePath(trimmed.replace(/^[/\\]/u, ""))}--`];
  const underTmp = inside(places.tmp, trimmed);
  if (underTmp !== null) names.push(underTmp === "" ? "-tmp" : `-tmp-${encodePath(underTmp)}`);
  const underHome = inside(places.home, trimmed);
  if (underHome !== null) names.push(`-${encodePath(underHome)}`);
  return [...new Set(names)];
}

interface PiDiscoveryRoot {
  readonly path: string;
  readonly realPath: string | null;
}

interface PiDiscoveryContext {
  readonly cwd: string;
  readonly realCwd: string | null;
  readonly folders: readonly string[];
  readonly roots: readonly PiDiscoveryRoot[];
  realpath(path: string): Promise<string | null>;
  samePath(left: string, right: string): Promise<boolean>;
}

/** Canonical filesystem identities and folder aliases valid for one bounded discovery. */
async function piDiscoveryContext(cwd: string, roots: readonly string[], places: PiPlaces): Promise<PiDiscoveryContext> {
  const paths = new Map<string, Promise<string | null>>();
  const realpath = (path: string): Promise<string | null> => {
    let found = paths.get(path);
    if (found === undefined) {
      found = realpathOf(path).catch(() => null);
      paths.set(path, found);
    }
    return found;
  };
  const samePath = async (left: string, right: string): Promise<boolean> => {
    if (left === right) return true;
    const [realLeft, realRight] = await Promise.all([realpath(left), realpath(right)]);
    return realLeft !== null && realRight !== null && isInside(HOST, realLeft, realRight) && isInside(HOST, realRight, realLeft);
  };
  const [realCwd, realHome, realTmp, rootPaths] = await Promise.all([
    realpath(cwd),
    isAbsolute(places.home) ? realpath(places.home) : null,
    isAbsolute(places.tmp) ? realpath(places.tmp) : null,
    Promise.all(roots.map(async (path) => ({ path, realPath: await realpath(path) }))),
  ]);
  const folders = new Set(piSessionFolderNames(cwd, places));
  if (realCwd !== null) {
    for (const name of piSessionFolderNames(realCwd, { home: realHome ?? "", tmp: realTmp ?? "" })) folders.add(name);
  }
  return { cwd, realCwd, folders: [...folders], roots: rootPaths, realpath, samePath };
}

/** A session row must name this cwd lexically, or resolve to its known filesystem identity. */
async function sessionCwdMatches(sessionCwd: string | null, discovery: PiDiscoveryContext): Promise<boolean> {
  if (sessionCwd === null) return false;
  if (sessionCwd === discovery.cwd || sessionCwd === discovery.realCwd) return true;
  if (!isAbsolute(sessionCwd) || discovery.realCwd === null) return false;
  const realSessionCwd = await discovery.realpath(sessionCwd);
  return realSessionCwd !== null && isInside(HOST, realSessionCwd, discovery.realCwd) && isInside(HOST, discovery.realCwd, realSessionCwd);
}

/** The cwd a log's session row names, or null when its head has none. */
async function sessionCwdOf(path: string): Promise<string | null> {
  let text: string;
  try {
    text = await fileHead(path, SESSION_ROW_BYTES);
  } catch {
    return null;
  }
  for (const line of text.split("\n").slice(0, 4)) {
    let parsed: JsonValue;
    try {
      // SAFETY: `JSON.parse` output IS a JsonValue by construction.
      parsed = JSON.parse(line) as JsonValue;
    } catch {
      continue;
    }
    const record = asRecord(parsed);
    if (record === null || record.type !== "session") continue;
    return typeof record.cwd === "string" ? record.cwd : null;
  }
  return null;
}

// ── The prompt-cache probe ───────────────────────────────────────────────────
//
// herdr-cache-alert has no pi adapter, so this grammar was read off real logs rather than ported
// (verified 2026-09-13). An assistant row carries everything needed on ONE record, which makes this
// the simplest of the four:
//
//   {"type":"message","id":"…","timestamp":"…","message":{
//      "role":"assistant","provider":"openrouter","model":"anthropic/claude-opus-4",
//      "usage":{"input":…,"output":…,"cacheRead":…,"cacheWrite":…,"totalTokens":…}}}
//
// pi is provider-agnostic, so the TTL belongs to the upstream and not to pi: `model` is reported as
// `provider:model` exactly as opencode's is, and `bridge/cache/rules/providers.ts` unwraps a gateway
// prefix from there. `provider: "openrouter"` with `model: "openai/gpt-5.6-sol"` therefore lands on
// OpenAI's own 30-minute regime rather than on the pessimistic default.
//
// Oh My Pi needs nothing here: `omp` is an alias of `pi` in registry.ts, so an omp pane resolves to
// this adapter and to `pi.*` rules alike.
//
// THE CONTEXT (.adr/0115, amended 2026-10-25) is a turn row's `input + cacheRead + cacheWrite`: pi
// counts the cache apart from `input`, so the three together are what the request carried. pi's own
// footer adds the reply's `output` too; Collie counts what went in, as it does for Claude. A turn that
// failed writes zeros and is passed over ({@link piContextOf}). A `compaction` row after the turn, or
// the `reset_boundary` of Oh My Pi's `/clear`, means
// the next request carries less, and no turn has measured it yet, so the probe names no context then.
// The log names no window (a `model_change` row names the model only), so the window comes from the
// catalog in the agent dir ({@link piAgentDirOf}, bridge/journal/model-window.ts), and a model it does
// not name shows its token count and no percentage. A KNOWN LIMIT: pi's session is a tree, so after a
// jump to another branch the newest turn row in the file may belong to the branch left behind, and the
// figure is that branch's until the next turn.

/**
 * The agent dir a session log belongs to: the parent of the nearest `sessions` folder above it. A
 * session is `<agent>/sessions/<folder>/<file>.jsonl`, and Oh My Pi nests a subagent's log one level
 * deeper, under a folder named after its parent session. A root set to some other folder names no
 * agent dir, and then no catalog is read.
 */
export function piAgentDirOf(path: string): string | null {
  let folder = dirname(path);
  for (let depth = 0; depth < 3; depth++) {
    folder = dirname(folder);
    if (basename(folder) === "sessions") return dirname(folder);
  }
  return null;
}

/** The sum of a usage row's input-side counts, or undefined when the row names none of them. */
function piContextTokens(usage: JsonObject): number | undefined {
  const parts = [tokenCount(usage.input), tokenCount(usage.cacheRead), tokenCount(usage.cacheWrite)];
  if (parts.every((n) => n === undefined)) return undefined;
  const sum = parts.reduce<number>((total, n) => total + Math.max(0, n ?? 0), 0);
  return sum > 0 ? sum : undefined;
}

/**
 * The context the newest MEASURED turn carried, with its provider and model, or undefined. A turn
 * that failed writes a usage row of zeros, and the context it would have sent is the one before it,
 * so such a row is passed over. A `compaction` or a `reset_boundary` met first ends the search
 * with no reading.
 */
export function piContextOf(lines: readonly string[]): MeasuredContext | undefined {
  const found = walkBack(lines, (raw): MeasuredContext | null | undefined => {
    const entry = asRecord(raw);
    if (entry === null) return undefined;
    if (entry.type === "compaction" || entry.type === "reset_boundary") return null;
    if (entry.type !== "message") return undefined;
    const message = asRecord(entry.message);
    if (message === null || message.role !== "assistant") return undefined;
    const usage = asRecord(message.usage);
    const tokens = usage === null ? undefined : piContextTokens(usage);
    if (tokens === undefined) return undefined;
    const out: MeasuredContext = { tokens };
    const provider = asText(message.provider);
    const model = asText(message.model);
    if (provider !== undefined) out.provider = provider;
    if (model !== undefined) out.model = model;
    return out;
  });
  return found ?? undefined;
}

/**
 * THE SESSION COST (.adr/0115, amended 2026-10-25) is the sum of `message.usage.cost.total`, in US
 * dollars, over every assistant row of the file; pi and Oh My Pi write the same shape (verified on pi
 * logs and on Oh My Pi 18.6.1). An aborted turn writes zeros and adds nothing. Branches pi abandoned
 * stay in the file and were paid for, so they count. A tail holds a handful of turns, so the sum runs
 * over the whole file once and then over the appended bytes only ({@link FileSum}).
 */
export function piRowCost(raw: JsonValue): number | undefined {
  const entry = asRecord(raw);
  if (entry === null || entry.type !== "message") return undefined;
  const message = asRecord(entry.message);
  if (message === null || message.role !== "assistant") return undefined;
  const total = tokenCount(asRecord(asRecord(message.usage)?.cost)?.total);
  return total === undefined || total < 0 ? undefined : total;
}

async function piCacheProbe(
  source: PiTranscriptSource,
  ref: AgentSessionRef,
  catalog?: WindowCatalog,
  costs?: FileSum,
): Promise<CacheProbe | null> {
  const tail = await probeTail(source, ref);
  if (tail === null) return null;
  // The thinking level is the NEWEST one the walk meets, whether a `thinking_level_change` row (written
  // when the session opens and on every change) or the `thinkingLevel` pi 1.3 stamps on each assistant
  // message. A level row after the newest turn is met first, so the label names the level the next
  // turn will use, the way Claude's `/model` does (#463).
  let effort: string | undefined;
  const found = walkBack(tail.lines, (raw): CacheProbe | undefined => {
    const entry = asRecord(raw);
    if (entry === null) return undefined;
    if (entry.type === "thinking_level_change") {
      effort ??= asText(entry.thinkingLevel);
      return undefined;
    }
    if (entry.type !== "message") return undefined;
    const message = asRecord(entry.message);
    if (message === null || message.role !== "assistant") return undefined;
    effort ??= asText(message.thinkingLevel);
    const usage = asRecord(message.usage);
    if (usage === null) return undefined;
    const at = Date.parse(asText(entry.timestamp) ?? "");
    if (Number.isNaN(at)) return undefined;
    const provider = asText(message.provider);
    const model = asText(message.model);
    const cacheReadTokens = tokenCount(usage.cacheRead);
    const cacheCreationTokens = tokenCount(usage.cacheWrite);
    const pair = provider !== undefined && model !== undefined ? `${provider}:${model}` : model;
    const probe: CacheProbe = {
      lastRequestAt: at,
      turnId: asText(entry.id) ?? String(at),
      measuredAt: tail.mtimeMs,
      evidence: `${tail.path} (${pair ?? "?"}, cache read ${String(cacheReadTokens ?? "?")})`,
    };
    if (cacheReadTokens !== undefined) probe.cacheReadTokens = cacheReadTokens;
    if (cacheCreationTokens !== undefined) probe.cacheCreationTokens = cacheCreationTokens;
    if (pair !== undefined) probe.model = pair;
    return probe;
  });
  if (found === undefined) return null;
  const context = piContextOf(tail.lines);
  if (context !== undefined) {
    found.contextTokens = context.tokens;
    const agentDir = piAgentDirOf(tail.path);
    if (catalog !== undefined && agentDir !== null && context.provider !== undefined && context.model !== undefined) {
      const window = await catalog.window(agentDir, piAgentDirLookups(agentDir), context.provider, context.model);
      if (window !== undefined) found.contextWindow = window;
    }
  }
  const summed = costs === undefined ? undefined : await costs.read(tail.path);
  if (summed !== undefined && summed.sum > 0) found.costUsd = summed.sum;
  // A turn that carried no level of its own: the level row the session opened with, or the last
  // change before the turn, still stands. Only the level is looked for past the turn.
  effort ??= walkBack(tail.lines, (raw) => {
    const entry = asRecord(raw);
    return entry?.type === "thinking_level_change" ? asText(entry.thinkingLevel) : undefined;
  });
  if (effort !== undefined) found.effort = effort;
  return found;
}

/**
 * Resolve a content-addressed blob hash to an absolute file path contained within one of the
 * configured pi/omp blob directories (sibling `blobs/` to each `sessions/` root).
 *
 * Validates that hash is a 64-character hex string and that the resolved file exists and is
 * contained within one of the derived blob roots.
 */
export async function resolveBlobPath(
  hash: string,
  sessionRoots: readonly string[],
): Promise<string | null> {
  if (!isBlobHash(hash)) return null;
  const blobRoots = sessionRoots.map((r) => join(dirname(r), "blobs"));
  for (const blobDir of blobRoots) {
    const candidate = join(blobDir, hash);
    if (!(await exists(candidate))) continue;
    const real = await containedRealpathIn(candidate, blobRoots);
    if (real !== null) return real;
  }
  return null;
}
