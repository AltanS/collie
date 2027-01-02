// Thin REST client for the bridge. Everything is same-origin, so credentials/headers are
// minimal. Each call throws on a non-2xx so callers (route loaders / action handlers) surface errors.

import { apiErrorFieldsOf, isApiErrorCode, parseApiErrorFields, type ApiErrorCode, type ApiErrorDetail, type ApiErrorFields } from "./api-error-codes";
import { trackBusy } from "./busy";
import { isReadableWords } from "./readable-words";
import {
  beginLongUpload,
  endLongUpload,
  markLive,
  noteNetworkFailure,
  noteServerFailure,
  type ReadFailureKind,
} from "./connection-health";
import { noteSnapshotTaken } from "./snapshot-clock";
import { markDead as markPaneDead, markLive as markPaneLive } from "./liveness";
import { abortSignalAfter, abortSignalAny } from "./env";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJson, parseJsonObject, type JsonObject, type JsonValue } from "./json";
import { readRegistryStatus } from "./theme/registry-status";
import { readHeldCancelAnswer, readSendReceipts, readSendReply, type SendReply } from "./send-protocol";
import { readReportContext, type ReportContext } from "./report/context";
import type { TroubleSignal } from "./report/signal";
import type { ComposerDiagRecord } from "./composer-offscreen";
import type { PushPictureReport } from "./project-picture-push";
import { REQUEST_ID, type HeldCancelAnswer, type SendReceiptRow, type SendRequestBody } from "./surface/send";
import type { AnswerBody } from "./surface/ask";
import { boundedDraft, CLEAR_OUTCOMES, CLEAR_REASONS, type ClearBody, type ClearReceipt } from "./surface/clear";
import { DEQUEUE_OUTCOMES, DEQUEUE_REASONS, type DequeueBody, type DequeueReceipt } from "./surface/dequeue";
import { STOP_OUTCOMES, STOP_REASONS, type StopBody, type StopReceipt } from "./surface/stop";
import { readAskTapReply, type AskTapReply } from "./ask-reply";
import { authHeader, clearNotPaired, EXPIRED_BODY, markExpired, markNotPaired, NOT_PAIRED_BODY } from "./pairing";
import { pairingRefused } from "./wipe";
import { mintRequestId } from "./worktree-name";
import type { AccountRow, AccountsBody, AddAccountAsk } from "./accounts";
import type { FieldValue, OfficialState, OfficialTricksReply, TrickTapReply, TricksReply, TapBody, WireTrickInfo } from "./tricks/schema";
import { readTapReplyTolerant, readTricksReplyTolerant } from "./tricks/read";
import { readCodeFile, readCodeIndex, type WireCodeFile, type WireCodeIndex } from "./tricks/code-wire";
import { readOfficialAddReply, readOfficialTricksReply, readTrick } from "./tricks/wire";
import { readRepoAddReply, readRepoListReply, type RepoAddReply, type RepoListReply } from "./tricks/repo-index";
import { fileVersionOf } from "./file-image-cache";
import { isLead, normalizeScope, paneScopeKey, type Scope } from "./scope";
import { closePaneNotifications } from "./pane-notifications";
import { textRouteFor } from "./send-path";
import { stampSend, stampTricks } from "./poll-intent";
import { observeServerBuild, SERVER_BUILD_HEADER } from "./server-build";
import { noteServerDate } from "./server-clock";
import { mounted } from "./base-path";
import { WALKY_LIST_LIMIT, type WalkyReceipt, type WalkyRefusals, type WalkyRow, type WalkySendBody, type WalkySkipped, type WalkyTakeBack, type WalkyTarget, type WalkyWho } from "./walky";
import { CHAT_UNCHANGED, type ChatAnswer } from "./chat-window";
import { readAnswersRefusal, readAnswersResult } from "./hill/answers-reader";
import { readHillCrewStateView, readHillList, readHillReceipt } from "./hill/reader";
import type { HillAnswerRequest, HillAnswersRefusal, HillAnswersRequest, HillAnswersResult, HillCrewState, HillCrewStateView, HillList, HillReceipt } from "./hill/wire";
import { readTrickViewsAnswer, readTrickViewSession, TRICK_VIEWS_ROUTE, TRICK_VIEWS_SWITCH_ROUTE, type TrickViewSession, type TrickViewsAnswer, type TrickViewSwitchBody } from "./agent-view/wire";
import { decidedOf, parseAsk, type AnswerResult, type AskAnswer } from "./ask";
import type { ColumnRange } from "./column-range";
import type {
  ActionResponse,
  SeenResult,
  OrderLevel,
  OrderResult,
  ParentResult,
  RelationRefusalCode,
  AddedLauncherResponse,
  BridgeConfig,
  ChatAfter,
  ChatBefore,
  PaneChatResponse,
  PaneSubagentResponse,
  CreateResponse,
  DismissScope,
  DevicesResponse,
  CacheRulesResponse,
  CacheWatchListResponse,
  NotificationsClearResponse,
  CacheWatchState,
  FolderBrowseResponse,
  FolderCompleteResponse,
  FoldersResponse,
  LaunchersResponse,
  LaunchCheckResponse,
  RecentRunsResponse,
  SentAnswer,
  SentScope,
  SentWriteResponse,
  NotifyPrefs,
  ChangeCommitDiffResponse,
  ChangeCommitResponse,
  ChangeDiffResponse,
  ChangesResponse,
  FileReadResponse,
  FilesListResponse,
  PaneHistoryResponse,
  DurableConversationItemsResponse,
  DurableConversationsResponse,
  ReopenConversationResponse,
  CrewStatusResponse,
  MachineAlerts,
  MachineHistoryResponse,
  MachinesResponse,
  PaneReadResponse,
  PairFailure,
  PinFull,
  PinRow,
  SnapshotResponse,
  SttHostChoice,
  SttHostStatus,
  UpdateCheckResponse,
  UpdateInfo,
  UpdateRun,
  UpdateStartResponse,
  RollbackStartResponse,
  GoBackStartResponse,
  ReleaseLine,
  ReleaseLineReceipt,
  TelemetryReceipt,
  TelemetrySetting,
  TelemetryView,
  UploadResponse,
  WorktreeBaseChoice,
  WorktreeCreateResponse,
  WorktreeFolderChoice,
  WorktreeFolderSettingResponse,
  WhistleStatus,
  WorktreePlanResponse,
  MathPackStatus,
  ThemeRegistryStatus,
} from "./types";
import type { SubscribeBody } from "./push";

export type { NotifyPrefs, UpdateInfo };

/**
 * Marks every API request as XHR so a fronting identity proxy answers it with a status we can read.
 *
 * The refusal banner (components/connection-banner.tsx) is reached only through `isAuthError`
 * (lib/loaders.ts), which matches 401/403 on an {@link ApiError}. A proxy that answers an
 * unauthenticated request with a REDIRECT never produces one: `fetch` follows the 302 to the
 * identity provider's origin, that response carries no CORS headers, and the call rejects as a
 * `TypeError` — a transport failure with no status. The user then gets the connection banner
 * ("can't reach Collie") and, worse, loses the Sign-in link that would have fixed it, since a
 * missing session is precisely the thing it recovers from.
 *
 * Measured against Cloudflare Access with no session: a plain request, `Accept: application/json`
 * and `Sec-Fetch-Mode: cors` all still redirect; only this header flips the answer to a same-origin
 * 401. `X-Requested-With: XMLHttpRequest` is the conventional "this is XHR, don't redirect me"
 * signal rather than one vendor's feature — oauth2-proxy and Authelia read it too — so it stays a
 * single unconditional header with no proxy-specific branching, in keeping with a bridge that gates
 * on vendor-neutral headers and manages nobody else's front door (ADR 0001).
 *
 * Some forward-auth deployments still turn that 401 back into a 3xx at the reverse-proxy layer.
 * Every API fetch therefore uses `redirect: "manual"`; a returned redirect is normalised to a local
 * 401 below so the same refusal banner appears instead of a CORS/transport failure. Collie never
 * follows or discovers the proxy's login flow itself — the banner's ordinary `/auth/` link remains
 * the operator-owned recovery path.
 *
 * Costs nothing against the bridge itself: it is same-origin by design, so no preflight in practice,
 * and the bridge ignores headers it does not read.
 */
export const XHR_HEADER = "x-requested-with";
export const XHR_HEADER_VALUE = "XMLHttpRequest";

/**
 * A non-2xx answer, thrown.
 *
 * `message` stays what it always was — `path → status body` — because it is what a log, a route error
 * boundary and a test read. What is NEW is `fields`: the code/detail/sentence parsed out of that body
 * at the moment of the throw, so `lib/api-error-message.ts` can say the refusal in the operator's
 * language instead of putting a URL and a status code on a phone screen. Absent (`undefined`) for
 * every non-JSON refusal — a proxy's HTML, a plain-text 403, an empty body.
 */
class ApiError extends Error {
  readonly status: number;
  readonly fields: ApiErrorFields | undefined;
  constructor(message: string, status: number, fields?: ApiErrorFields) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.fields = fields;
  }
}

/** The HTTP status an API request failed with, or `undefined` for anything that is not one (a network error). */
export function apiErrorStatus<TThrown>(error: TThrown): number | undefined {
  return error instanceof ApiError ? error.status : undefined;
}

/** True when an API request failed with the given HTTP status. */
export function isApiErrorStatus<TThrown>(error: TThrown, status: number): boolean {
  return error instanceof ApiError && error.status === status;
}

/**
 * True when the bridge (or a proxy in front of it) answered and REFUSED the request: a 4xx. A pairing
 * refusal, a proxy's sign-in, a gone pane. Not a transport failure, not a timeout and not a 5xx, which
 * is what a proxy answers when the bridge behind it is down. The Chat tail reads its saved copy back
 * only on the other kind (hooks/use-chat-window.ts): a refusal is an answer, not an outage.
 */
export function isRefusalStatus<TThrown>(error: TThrown): boolean {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/**
 * What a failed read says about the connection (lib/connection-health.ts `ReadFailureKind`).
 *
 * `network` is a read that got NO answer: `fetch` threw a TypeError (no route, the radio off) or the
 * poll deadline ran out (a `TimeoutError`, see {@link POLL_TIMEOUT_MS}). `server` is a 5xx. Everything
 * else, a refusal included, is `other`. A superseded poll (an `AbortError`) is `other` too: the app
 * aborted it, the bridge did not fail it.
 */
export function readFailureKind<TThrown>(error: TThrown): ReadFailureKind {
  if (error instanceof ApiError) return error.status >= 500 ? "server" : "other";
  // The deadline's own DOMException, an Error subclass in every engine Collie runs in (the loaders'
  // `isAbortError` reads the superseded case the same way).
  if (error instanceof Error && error.name === "TimeoutError") return "network";
  // `fetch` rejects a network failure with a plain TypeError in every engine Collie runs in.
  if (error instanceof TypeError) return "network";
  return "other";
}

/**
 * The bridge's error fields off a caught throw, or `undefined` when it did not come from here.
 *
 * The accessor exists so `ApiError` itself stays private to this module: `lib/api-error-message.ts`
 * needs the fields, not the class, and exporting the class would invite `instanceof` checks in
 * components that should be branching on {@link isApiErrorStatus} or on a code.
 */
export function apiErrorFields<TThrown>(thrown: TThrown): ApiErrorFields | undefined {
  return thrown instanceof ApiError ? thrown.fields : undefined;
}

// Every request gets a deadline so a black-holed connection (phone sleep/wake, a Tailscale route
// that goes dark) can't leave a fetch pending forever — which would zombify the app: the poller
// gates on `revalidator.state === "idle"` and never fires again, and route navigations wait on a
// loader that never settles. On timeout the fetch aborts with a DOMException named "TimeoutError";
// the loaders rethrow ONLY "AbortError" (a superseded revalidation), so a timeout falls into their
// catch → stale-data-with-error, and the poller/nav can retry. Budgets by request class:
//   - GET reads (snapshot/pane polls) are small and frequent — a short leash surfaces a dead link
//     fast so the UI can show "reconnecting…" and retry on the next tick.
const GET_TIMEOUT_MS = 10_000;
//   - THE POLL READS (the herd snapshot, the pane mirror, the Chat window, the config read) get a
//     shorter one still: 6s, decided 2026-10-07 (M46 pass 3). On a phone with a VPN up and the radio
//     off, a request to the tailnet address does not fail, it hangs, and the 10s leash plus the 15s
//     escalation made Collie slow to admit the network was gone. A poll read that runs out counts as
//     a network failure (`readFailureKind`). 6s is one second above the bridge's own 5s mux timeout
//     (bridge/mux/herdr/client.ts DEFAULT_TIMEOUT_MS), so a Herdr call that uses its whole budget
//     comes back as the bridge's own answer and never reads as an outage on the phone. Long reads
//     keep the 10s leash: the History page's 5000 turns, a `?before=` page, a file. Uploads keep
//     their own budget below.
export const POLL_TIMEOUT_MS = 6_000;
//   - Mutations drive a real terminal on the host, which can legitimately take a beat — more slack.
const MUTATION_TIMEOUT_MS = 20_000;
//   - Uploads carry a whole file over the phone's uplink — the most generous budget.
const UPLOAD_TIMEOUT_MS = 60_000;
//   - A worktree create or open waits on `git worktree add`, which Herdr gives 60 s, and a create
//     may then wait for the new shell and type a launcher into it. 75 s covers both and stays under
//     the bridge's own 90 s hold on the connection (ADR 0089). A create that outlives it is retried
//     with the same request id, and the bridge answers from its receipt instead of creating twice.
export const WORKTREE_TIMEOUT_MS = 75_000;

// ── THE TRANSCRIPTION DEADLINE IS A FUNCTION OF THE CLIP, NOT A CONSTANT ────────────────────────
//
// A flat budget is dishonest for a body whose size is known and varies by two orders of magnitude.
// A five-second reply is a few kilobytes; a five-minute one is megabytes, and on a phone's uplink
// those are not the same request. The flat 60 s that shipped in the beta failed the long clip on a
// mobile connection — reported by a beta tester — while being far more slack than the short one
// needs.
//
// The floor this assumes is a SUSTAINED, PROGRESSING 256 kb/s uplink. It is not a promise of
// completion: a slower path, or a tunnel that stops mid-body, still fails, and it should — the
// operator is standing there waiting and would rather be told than watch a spinner. What it does
// buy is that a clip Collie was willing to RECORD is a clip Collie is willing to WAIT for.
const STT_UPLINK_BITS_PER_SECOND = 256_000;
// The bridge's own provider deadline (bridge/stt/openai.ts STT_TIMEOUT_MS), which starts only once
// the whole body has arrived — so it is added to the upload allowance rather than overlapping it.
const STT_PROVIDER_BUDGET_MS = 60_000;
// Request set-up, the bridge's own parse, and the response coming back down. Small and flat: none
// of it scales with the audio.
const STT_OVERHEAD_MS = 20_000;
// A WAV goes to the host's `whistle` provider, whose deadline scales with the clip
// (bridge/stt/whistle.ts `whistleTimeoutFor`): half the clip's length, at least the 60 s above and
// at most three minutes. The clip's length is read off its size: 16 kHz, 2 bytes a sample, after the
// 44-byte header the phone writes (lib/stt-pcm.ts).
const STT_WAV_BYTES_PER_SECOND = 16_000 * 2;
const STT_WAV_HEADER_BYTES = 44;
const STT_WHISTLE_BUDGET_CAP_MS = 180_000;

/** The bridge's provider deadline for a clip: the flat 60 s, or the `whistle` one for a WAV. */
function sttProviderBudgetFor(bytes: number, type: string): number {
  if (type.split(";", 1)[0]!.trim().toLowerCase() !== "audio/wav") return STT_PROVIDER_BUDGET_MS;
  const clipMs = (Math.max(0, bytes - STT_WAV_HEADER_BYTES) / STT_WAV_BYTES_PER_SECOND) * 1000;
  return Math.min(STT_WHISTLE_BUDGET_CAP_MS, Math.max(STT_PROVIDER_BUDGET_MS, Math.ceil(clipMs / 2)));
}

/**
 * The whole-request deadline for one clip of `bytes`, in milliseconds. `type` is the clip's content
 * type: a WAV waits for the host engine's longer deadline, every other type for the flat one.
 *
 * Exported for the unit test, and for anyone who wants to know what the ceiling actually is: at the
 * 8 MiB maximum (MAX_STT_AUDIO_BYTES) it is a little under six minutes, or about seven for a WAV.
 */
export function sttTimeoutFor(bytes: number, type: string = ""): number {
  const upload = Math.ceil((Math.max(0, bytes) * 8 * 1000) / STT_UPLINK_BITS_PER_SECOND);
  return upload + sttProviderBudgetFor(bytes, type) + STT_OVERHEAD_MS;
}

/**
 * Compose the caller's abort signal (a loader's `request.signal`, used to supersede a stale poll)
 * with a fresh timeout signal, so a fetch aborts on EITHER cause. Returns the timeout signal alone
 * when there's no caller signal. On an older WebView missing `AbortSignal.timeout` or `AbortSignal.any`
 * the helpers in `lib/env.ts` build both by hand, so the time limit holds there too (M102 spec 11).
 *
 * Exported for unit tests (the timeout wiring is otherwise unobservable).
 */
export function withTimeout(
  signal: AbortSignal | null | undefined,
  ms: number,
): AbortSignal | undefined {
  const timeoutSignal = abortSignalAfter(ms);
  if (timeoutSignal === null) return signal ?? undefined;
  if (!signal) return timeoutSignal;
  return abortSignalAny([signal, timeoutSignal]) ?? signal;
}

// Append the addressing scope to an API path, composing with any query already present (fetchPane
// carries `?lines=`). The browser URL uses the short `?h=` / `?s=`; on the wire they take their long
// names, `host=` and `session=`, in that same fixed order.
//
// Blank / absent host → the lead (the collie this phone is connected to); blank / absent session →
// that host's primary session. Both absent returns the path UNTOUCHED, so a solo install puts no
// query on the wire at all — byte-identical requests to what shipped.
function withScope(path: string, scope?: Scope): string {
  const { host, session } = normalizeScope(scope);
  let out = path;
  if (host) out += `${out.includes("?") ? "&" : "?"}host=${encodeURIComponent(host)}`;
  if (session) out += `${out.includes("?") ? "&" : "?"}session=${encodeURIComponent(session)}`;
  return out;
}

/**
 * A journal image reference as a URL this phone may load, or `null` when it is not one.
 *
 * ── TWO SHAPES, AND NOTHING ELSE ─────────────────────────────────────────────
 * A blob path served by the owning collie (`/api/blobs/<64 hex>`) and an inline `data:image/*`
 * payload. The bridge already refuses everything else (`bridge/journal/pi.ts` § resolveImageUrl),
 * and this is the second, independent check on the side that would do the fetching: a journal is an
 * AGENT's output, so a remote URL in it would have the phone call an arbitrary host on the agent's
 * word. Anything unrecognised answers null and renders as no image.
 *
 * ── AND THE BLOB CARRIES ITS HOST ────────────────────────────────────────────
 * The bytes sit on the machine whose journal named them, so the path takes the scope every other
 * per-pane request takes and the lead forwards it (CREW_PROTOCOL.md §9.1). A `data:` URL is already
 * the bytes and is scoped to nothing.
 */
const BLOB_REF = /^\/api\/blobs\/[0-9a-f]{64}$/i;

export function imageSrc(ref: string, scope?: Scope): string | null {
  if (BLOB_REF.test(ref)) return withScope(ref, scope);
  return ref.startsWith("data:image/") ? ref : null;
}

// ── READS NEED THE PAIRING TOKEN (M46 specs 03 and 06, ADR 0086) ───────────────────────────────
//
// Every `/api` route but health and pair answers 403 `device not paired` (or `device expired`) to a
// browser without a valid token. Two things follow here, and both are this module's to say.

/** Whether a status and body are the bridge's own pairing refusal, exactly as `guard` sends it. */
function isPairingRefusalBody(status: number, detail: string): boolean {
  const body = detail.trim();
  return status === 403 && (body === NOT_PAIRED_BODY || body === EXPIRED_BODY);
}

/**
 * A pairing refusal is the bridge ANSWERING. It is not an outage, so it stamps the connection-health
 * anchor like a 304 does: otherwise an unpaired phone would watch the connection strip escalate to
 * "not connected" over a bridge that is up and asking to be paired.
 */
function notePairingAnswer(status: number, detail: string): void {
  if (isPairingRefusalBody(status, detail)) markLive();
}

/**
 * Whether a failed request was refused for want of pairing. The loaders use it to keep this refusal
 * apart from a fronting proxy's 401/403 (`isAuthError`): the remedy here is the pair screen, not the
 * proxy's sign-in page.
 */
export function isPairingRefusal<TThrown>(error: TThrown): boolean {
  if (!(error instanceof ApiError)) return false;
  const marker = ` → ${String(error.status)} `;
  const at = error.message.indexOf(marker);
  return at !== -1 && isPairingRefusalBody(error.status, error.message.slice(at + marker.length));
}

/**
 * A subresource the bridge serves under `/api` (a journal blob, the multiplexer's mark, an operator
 * font) as bytes fetched WITH the token. An `<img src>` or a CSS `url()` cannot carry an
 * `Authorization` header, so since reads need the token those URLs are fetched here and handed to the
 * page as object URLs or bytes (lib/authed-url.ts, lib/operator-fonts.ts). `path` is root-absolute,
 * as every other call here spells it; the mount is applied by `apiFetch`.
 */
export async function fetchAuthedBytes(path: string, signal?: AbortSignal): Promise<Blob> {
  return (await fetchAuthedAnswer(path, signal)).blob;
}

/** {@link fetchAuthedBytes} with the answer's headers, for a caller that reads a version off them. */
async function fetchAuthedAnswer(path: string, signal?: AbortSignal): Promise<{ blob: Blob; headers: Headers }> {
  const res = await apiFetch(path, {
    signal: withTimeout(signal, GET_TIMEOUT_MS),
    headers: { [XHR_HEADER]: XHR_HEADER_VALUE, ...authHeader() },
  });
  captureBuild(res);
  if (!res.ok) {
    const detail = await errorDetail(res);
    notePairing("GET", res.status, detail);
    notePairingAnswer(res.status, detail);
    throw new ApiError(`${path} → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
  }
  return { blob: await res.blob(), headers: res.headers };
}

// Best-effort human-readable failure detail: the response body if present, else the status text.
async function errorDetail(res: Response): Promise<string> {
  try {
    return (await res.text()) || res.statusText;
  } catch {
    return res.statusText;
  }
}

// `redirect: "manual"` is intentionally local to the API client rather than a global fetch patch.
// Browsers expose a manual redirect as `opaqueredirect` (status 0); test/runtime implementations may
// expose the actual 3xx. Collie's own API has no redirect contract, and 304 is a normal pane ETag hit,
// so only these redirect statuses are authentication-front-door territory.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function normaliseProxyRedirect(res: Response): Response {
  if (res.type !== "opaqueredirect" && !REDIRECT_STATUSES.has(res.status)) return res;
  return new Response("fronting identity proxy requires sign-in", {
    status: 401,
    statusText: "Unauthorized",
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  // Every caller spells a root-absolute `/api/…`; the mount is applied here, once (ADR 0052).
  try {
    const sentAt = Date.now();
    const res = await fetch(mounted(path), { ...init, redirect: "manual" });
    // The bridge's clock, off the `Date` header every response carries (lib/server-clock.ts).
    noteServerDate(res.headers.get("date"), sentAt, Date.now());
    return normaliseProxyRedirect(res);
  } catch (error) {
    throw deadlineError(error, init?.signal);
  }
}

/**
 * A read that ran out of its deadline, named for what it is on every engine.
 *
 * WebKit rejects a fetch whose signal aborted with a generic `AbortError` ("Fetch is aborted") even
 * when the signal is `AbortSignal.timeout`, whose own reason is a `TimeoutError`; Chromium and Gecko
 * reject with the reason. The two are not the same event for the app: an `AbortError` is a superseded
 * poll, which the loaders rethrow for React Router to drop, and a `TimeoutError` is a read that got
 * no answer ({@link readFailureKind}). On Safari the deadline looked like a supersede, so a hung poll
 * went to the error boundary and never counted as a lost connection. The signal still holds the
 * truth, so the error is swapped for the signal's own `TimeoutError` reason when that is what aborted
 * it. Anything else, a caller's own abort included, passes through unchanged.
 */
function deadlineError<TThrown>(error: TThrown, signal: AbortSignal | null | undefined): TThrown | Error {
  if (!(error instanceof Error) || error.name !== "AbortError") return error;
  const reason: unknown = signal?.aborted ? signal.reason : undefined;
  return reason instanceof Error && reason.name === "TimeoutError" ? reason : error;
}

/**
 * The recover handler for the two endpoints that accept `expected_prompt`: reply and keys. A
 * rejected binding is their normal answer, not a transport failure. The bridge refuses the write
 * because the prompt moved, and the caller renders "the dialog changed". Both must share it, or one
 * of them starts throwing where the other returns a value.
 */
const recoverPromptChanged = (status: number, detail: string): ActionResponse | null =>
  status === 409 ? promptChangedResponse(detail) : null;

function promptChangedResponse(detail: string): ActionResponse | null {
  // A non-JSON error body parses to `undefined` and follows the existing ApiError path below.
  const body = parseJsonObject(detail);
  if (!body) return null;
  if (body.ok !== false || body.code !== "prompt_changed") return null;
  const error = asJsonString(body.error);
  if (error === undefined) return null;
  const response: ActionResponse = { ok: false, error, code: "prompt_changed" };
  // The bridge's reason code, kept only when it is a plain code: it is shown to a person with the
  // console open and never as UI text, and a body that is not one is not forwarded.
  const reason = asJsonString(body.reason);
  if (reason !== undefined && /^[a-z_]{1,32}$/.test(reason)) response.reason = reason;
  return response;
}

/**
 * Read the pairing gate's verdict off a finished request, at the one place every request passes.
 *
 * The refusal latch is set here, from the bridge's own 403 body, and cleared by the opposite proof: a
 * mutation that actually went through. A refusal counts on any method, because every read is gated
 * too (ADR 0086) and refuses with the same two bodies. A GET that succeeds clears nothing: after a
 * refusal the token is gone, so the next proof is a fresh pairing, which clears the latch itself.
 *
 * The body must match EXACTLY. A refusal while this phone held a token ends its pairing, and
 * `pairingRefused` then runs the one wipe (M46 spec 02): `device not paired` means the token was
 * revoked, `device expired` that its lifetime ran out (spec 01). The proxy allowlist's
 * `device not authorised`, a crew member's longer body and every other 403 wipe nothing.
 */
function notePairing(method: string, status: number, detail?: string): void {
  if (status === 403 && detail?.trim() === NOT_PAIRED_BODY) {
    pairingRefused("not-paired");
    return;
  }
  if (status === 403 && detail?.trim() === EXPIRED_BODY) {
    pairingRefused("expired");
    return;
  }
  if (method === "GET") return;
  if (status >= 200 && status < 300) clearNotPaired();
}

// Capture the bridge's build id off any response that carries it. Every poll (snapshot/pane) — and
// config + mutations — funnels through the two fetch sites below, so the store stays current for
// free, powering the no-service-worker self-updater (lib/self-update.ts). Absent header (older
// bridge) → no-op, so nothing activates.
function captureBuild(res: Response): void {
  observeServerBuild(res.headers.get(SERVER_BUILD_HEADER));
}

/**
 * Lets ONE caller claim a non-ok response instead of having it thrown. The transport stays generic:
 * it knows a caller may recognise a refusal and turn it into a normal value, but nothing about which
 * status or which body shape. Return null to fall through to the usual {@link ApiError}.
 */
type Recover<T> = (status: number, detail: string) => T | null;

/**
 * A request's init, plus the one deadline override a poll read asks for ({@link POLL_TIMEOUT_MS}), and
 * `provesNothing` for a write an unpaired browser may make (the pairing request, ADR 0139): its 2xx is
 * not proof that this device is paired, so it must not clear the refusal latch the way a write does.
 */
type ReqInit = RequestInit & { timeoutMs?: number; provesNothing?: boolean };

async function doReq<T>(path: string, reqInit?: ReqInit, recover?: Recover<T>): Promise<T> {
  const { timeoutMs: asked, provesNothing = false, ...init } = reqInit ?? {};
  // GET reads get the short leash; anything mutating gets the longer mutation budget.
  const method = init.method?.toUpperCase() ?? "GET";
  const timeoutMs = asked ?? (method === "GET" ? GET_TIMEOUT_MS : MUTATION_TIMEOUT_MS);
  const res = await apiFetch(path, {
    ...init,
    signal: withTimeout(init.signal, timeoutMs),
    headers: {
      "content-type": "application/json",
      [XHR_HEADER]: XHR_HEADER_VALUE,
      // The device credential, injected once for every JSON request rather than plumbed per call.
      // Absent header when this device holds no token — which is exactly right for a bridge with
      // nothing paired, and for the bootstrap POST /api/pair that mints the first one.
      ...authHeader(),
      ...init.headers,
    },
  });
  captureBuild(res);
  if (!res.ok) {
    const detail = await errorDetail(res);
    notePairing(method, res.status, detail);
    notePairingAnswer(res.status, detail);
    const recovered = recover?.(res.status, detail);
    if (recovered !== null && recovered !== undefined) return recovered;
    throw new ApiError(`${path} → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
  }
  if (!provesNothing) notePairing(method, res.status);
  if (res.status === 204) {
    // SAFETY: `T` is the response contract each exported wrapper below declares for its own
    // endpoint; `doReq` is the generic transport and has no shape of its own to check against. A
    // 204 carries no body by definition, so the only honest value is `undefined`, and every caller
    // that passes a 204-returning path types `T` to include it.
    return undefined as T;
  }
  // SAFETY: as above — the bridge's JSON body is `T` by the endpoint's contract. The shapes that
  // are NOT under the bridge's control (a proxy's error page, a refusal body) never reach here:
  // they are non-ok and were parsed field-by-field by the `recover` handlers above.
  return (await res.json()) as T;
}

// Every mutating request (non-GET) feeds the app-wide busy signal so the top progress bar shows
// while it's in flight; GET reads (snapshot/config polling) don't, or the bar would never rest.
// trackBusy increments synchronously, so a caller sees `isBusy()` true the instant it fires.
function req<T>(path: string, init?: ReqInit, recover?: Recover<T>): Promise<T> {
  const op = doReq<T>(path, init, recover);
  const method = init?.method?.toUpperCase() ?? "GET";
  return method === "GET" ? op : trackBusy(op);
}

/**
 * The herd snapshot.
 *
 * `all` WIDENS the pane lists to every Herdr session on the addressed machine (`?sessions=all`).
 * It is a separate argument rather than a field on the scope because it is not part of a pane's
 * address — lib/scope.ts states that argument at {@link ALL_PARAM}. Note the browser URL spells it
 * `?all=1` and the wire spells it `?sessions=all`: the wire word is the one the bridge already uses
 * for the dimension, and the URL word is the one an operator might read.
 */
export async function fetchSnapshot(
  scope?: Scope,
  signal?: AbortSignal,
  all = false,
): Promise<SnapshotResponse> {
  const path = withScope("/api/snapshot", scope);
  let snap: SnapshotResponse;
  try {
    snap = await req<SnapshotResponse>(all ? `${path}${path.includes("?") ? "&" : "?"}sessions=all` : path, {
      signal,
      timeoutMs: POLL_TIMEOUT_MS,
    });
  } catch (error) {
    // THE HERD READ IS THE ONE THAT DECIDES "THE BRIDGE IS GONE" (lib/connection-health.ts
    // `noteNetworkFailure`, `noteServerFailure`). Every poll makes it, it always goes to the lead, and
    // it is small, so a failure here is about the connection and not about one slow pane on a member.
    // A read the app aborted itself (a superseded poll, a navigation) says nothing and counts nothing.
    if (signal?.aborted !== true) {
      const kind = readFailureKind(error);
      if (kind === "network") noteNetworkFailure();
      else if (kind === "server") noteServerFailure();
    }
    throw error;
  }
  // A snapshot whose herd link is UP is a provably-live moment — stamp the shared connection-health
  // anchor so escalation is measured from here. A snapshot that 200s but reports `bridge:
  // "disconnected"` is NOT live (the pill/banner still escalate on it), so it must NOT reset the
  // clock, or the "Herdr is down" escalation could never surface.
  if (snap.bridge !== "disconnected") {
    markLive();
    noteSnapshotTaken();
  }
  return snap;
}

// Per-pane cache of the last ETag AND the body it belongs to, kept together on purpose. We send
// If-None-Match on the next poll to skip re-transferring unchanged scrollback; on a 304 we return
// the cached body (with its text) so the mirror stays populated. Two invariants make this safe:
//   1. The ETag is recorded ONLY together with its response — never on its own.
//   2. It is recorded only AFTER the body parses successfully, so a transient parse/abort (e.g. a
//      bridge restart truncating an in-flight read) can't leave an ETag with no text behind — which
//      would otherwise make every later poll 304 into an empty mirror (a permanent blank pane).
// Entirely client-managed — we never rely on the browser HTTP cache (the server sends
// cache-control: no-store for privacy). Module-scoped, so it lives for the page's lifetime.
interface PaneCacheEntry {
  etag: string;
  response: PaneReadResponse;
}
const paneCache = new Map<string, PaneCacheEntry>();
// Bound the cache so it can't grow forever across a long session of opening many panes. Evict the
// oldest (insertion-order) entry beyond the cap — a plain FIFO is fine here (each entry is one
// pane's last body). 20 comfortably covers any panes in flight on a phone.
const PANE_CACHE_MAX = 20;

// What the client had last SEEN of each pane, and what it had seen at the moment of its most recent
// key send. The second is the baseline `settleAfterSend` (lib/harness/guard.ts) waits to leave: a
// tap that moves a highlight is only "on screen" once a read differs from the one the tap was made
// against. Kept here, beside the one function that reads and the one that sends, so a multi-step
// choreography needs no plumbing: the last key it sends snapshots whatever its last verified read
// showed. Both are FIFO-bounded like `paneCache`, and keyed the same way.
const lastSeenText = new Map<string, string>();
const textBeforeSend = new Map<string, string>();

function remember(map: Map<string, string>, key: string, text: string): void {
  map.delete(key); // re-insert, so the FIFO bound evicts the pane least recently touched
  map.set(key, text);
  if (map.size > PANE_CACHE_MAX) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

/** The pane text the client had seen when its latest key was sent (`undefined` = never read, or no
 *  key sent yet). The baseline for `settleAfterSend`. */
export function textBeforeLastSend(paneId: string, scope?: Scope): string | undefined {
  return textBeforeSend.get(paneScopeKey(scope, paneId));
}

/**
 * Read one pane's mirror. `seen: false` leaves the pane's unseen mark alone: the read a finger
 * starts on `pointerdown` (lib/pane-prefetch.ts) may be the start of a scroll, not an open.
 *
 * `older: true` is a person's Load older (`?purpose=older`). Every other read is the mirror's poll,
 * which herdr-core answers from the screen alone: its history read can hold the pane's keys, so it
 * reads history only when asked (bridge/mux/herdr-core/adapter.ts, `readGrid`). Other multiplexers
 * answer both alike.
 */
export async function fetchPane(
  paneId: string,
  lines?: number,
  scope?: Scope,
  signal?: AbortSignal,
  { seen = true, older = false }: { seen?: boolean; older?: boolean } = {},
): Promise<PaneReadResponse> {
  const params = new URLSearchParams();
  if (lines) params.set("lines", String(lines));
  if (older) params.set("purpose", "older");
  const query = params.toString();
  const q = query ? `?${query}` : "";
  const url = withScope(`/api/pane/${encodeURIComponent(paneId)}${q}`, scope);
  // Pane ids are unique only within one session on one machine (each session is its own Herdr
  // server; each crew member is its own machine again), so the ETag/body cache is keyed by the full
  // (host, session, paneId) triple — otherwise a "w1:p1" in one session, or on one host, would 304
  // into another's mirror. Shared with the loaders' caches via lib/scope, so the two can't drift.
  const cacheKey = paneScopeKey(scope, paneId);

  const cached = paneCache.get(cacheKey);
  // SEEN_HEADER is what tells the bridge this read came from our own page and may mark the pane
  // seen. A cross-site no-cors GET can't set a custom header, so it can't clear your alerts by
  // guessing pane ids (bridge/server.ts → marksPaneSeen).
  const headers = new Headers({
    [XHR_HEADER]: XHR_HEADER_VALUE,
    // A read needs no token, but the bridge stamps `lastSeenAt` off whatever it resolves — so a
    // paired device's polls are what keep its "last seen" honest. Same injection point as `doReq`.
    ...authHeader(),
  });
  // A seen read is also the bridge's cue that this device closed its own notification for the pane
  // (lib/pane-notifications.ts, bridge/push.ts rule 2), so the close goes first and is not waited on.
  if (seen) {
    headers.set("x-collie-seen", "1");
    void closePaneNotifications(paneId, scope);
  }
  if (cached) headers.set("if-none-match", cached.etag);

  let res: Response;
  try {
    res = await apiFetch(url, { signal: withTimeout(signal, POLL_TIMEOUT_MS), headers });
  } catch (error) {
    // A read that never answered (network down, timed out) is a failed read. One the caller aborted
    // (a superseded revalidation, a navigation away) says nothing about the bridge.
    if (signal?.aborted !== true) markPaneDead(paneId, scope);
    throw error;
  }
  captureBuild(res); // pane polls carry the build header too (incl. 304s) — keep the store fresh
  if (res.ok || res.status === 304) markPaneLive(paneId, Date.now(), scope); // M46 spec 11: controls on this pane may act (lib/liveness.ts)
  else markPaneDead(paneId, scope); // a refused or failed read takes them down, after a short debounce

  if (res.status === 304 && cached) {
    // Unchanged — hand back the cached body (text included) so the mirror keeps its content. An
    // unchanged poll is still a live poll: stamp the connection-health anchor (a 304 counts as live).
    markLive();
    remember(lastSeenText, cacheKey, cached.response.text);
    return { ...cached.response, notModified: true };
  }

  if (!res.ok) {
    const detail = await errorDetail(res);
    // A pane read is gated like every read (ADR 0086), and it does not pass through `doReq`, so it
    // reads the pairing verdict itself: the pane screen shows the pair strip, not an outage.
    notePairing("GET", res.status, detail);
    notePairingAnswer(res.status, detail);
    throw new ApiError(`${url} → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
  }

  // Parse the body BEFORE recording the ETag, so the cache only ever holds an (etag, text) pair
  // that actually arrived intact.
  // SAFETY: a 200 on `/api/pane/:id` is the bridge's own `PaneReadResponse` by contract — the same
  // endpoint contract every other call in this module rests on. Non-ok answers threw above.
  const data = (await res.json()) as PaneReadResponse;
  const etag = res.headers.get("etag");
  if (etag) {
    paneCache.set(cacheKey, { etag, response: data });
    if (paneCache.size > PANE_CACHE_MAX) {
      const oldest = paneCache.keys().next().value;
      if (oldest !== undefined) paneCache.delete(oldest);
    }
  }

  // A pane body served from Herdr is provably-live data — stamp the connection-health anchor.
  markLive();
  remember(lastSeenText, cacheKey, data.text);
  return data;
}

/**
 * Fetch a page of the pane's conversation history — the scrollback its terminal can't hold (a Claude
 * pane runs on the alternate screen, which has no scrollback ring). Newest-anchored: no cursor gives
 * the most recent turns; `before` walks backwards from a turn already on screen.
 *
 * Deliberately NOT ETag-cached like fetchPane: history is fetched on navigation and on an explicit
 * "load older" tap, never on the poll loop, so there's no repeat-fetch to save.
 */
export function fetchHistory(
  paneId: string,
  opts: { limit?: number; before?: string } = {},
  scope?: Scope,
  signal?: AbortSignal,
): Promise<PaneHistoryResponse> {
  const q = new URLSearchParams();
  if (opts.limit) q.set("limit", String(opts.limit));
  if (opts.before) q.set("before", opts.before);
  const qs = q.toString();
  const path = `/api/pane/${encodeURIComponent(paneId)}/history${qs ? `?${qs}` : ""}`;
  // Reading the transcript is looking at the pane — and history is a READ, so like fetchPane it
  // carries the header that lets the bridge count it (bridge/server.ts → marksPaneSeen).
  return req<PaneHistoryResponse>(withScope(path, scope), {
    signal,
    headers: { "x-collie-seen": "1" },
  });
}

/** Rows per page of the program's conversation list. The bridge caps a page at 100. */
export const DURABLE_CONVERSATIONS_PAGE = 100;
/** Items per page of one conversation. The bridge caps a page at 1000. */
export const DURABLE_ITEMS_PAGE = 1000;

/**
 * GET /api/durable/conversations: the conversations a durable program lists, newest first (M53 spec 11).
 * `after` is the previous page's `next`. `available: false` is an ordinary answer, not a failure.
 * Like fetchHistory it is a one-shot read on navigation and on a "Load more" tap, never on the poll loop.
 */
export function fetchDurableConversations(
  opts: { after?: string; limit?: number } = {},
  scope?: Scope,
  signal?: AbortSignal,
): Promise<DurableConversationsResponse> {
  const q = new URLSearchParams();
  if (opts.after) q.set("after", opts.after);
  if (opts.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return req<DurableConversationsResponse>(withScope(`/api/durable/conversations${qs ? `?${qs}` : ""}`, scope), { signal });
}

/**
 * GET /api/durable/conversation/:id/items: one conversation's items, oldest first. `more: true` in the
 * answer means ask again with `after` set to its `next` for the newer items that follow.
 */
export function fetchDurableConversationItems(
  id: string,
  opts: { after?: string; limit?: number } = {},
  scope?: Scope,
  signal?: AbortSignal,
): Promise<DurableConversationItemsResponse> {
  const q = new URLSearchParams();
  if (opts.after) q.set("after", opts.after);
  if (opts.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  const path = `/api/durable/conversation/${encodeURIComponent(id)}/items${qs ? `?${qs}` : ""}`;
  return req<DurableConversationItemsResponse>(withScope(path, scope), { signal });
}

/**
 * POST /api/durable/conversation/:id/reopen: ask the program to take a closed conversation back (M53 spec
 * 11). No body. A write, so it goes through the same transport as every other mutation: a refusal that
 * arrives as a non-2xx status throws an ApiError, and one that arrives as `{ ok: false }` is a value.
 */
export function reopenDurableConversation(id: string, scope?: Scope): Promise<ReopenConversationResponse> {
  return req<ReopenConversationResponse>(
    withScope(`/api/durable/conversation/${encodeURIComponent(id)}/reopen`, scope),
    { method: "POST" },
  );
}

/**
 * One page request for {@link fetchChat} — `limit`, and AT MOST ONE of the two cursors.
 *
 * The bridge honours `before` and does not even read `after` when both arrive
 * (bridge/journal/live.ts § `chatParams`), so a caller that sent both would be handed a page it did
 * not ask for and have nothing on screen to explain it. The `never` pair makes that a compile error
 * here instead of a puzzle there. The runtime order below matches the bridge exactly anyway, for
 * the one caller a type cannot reach.
 */
export type ChatRequest =
  | { limit?: number; turns?: number; after?: ChatAfter; before?: never }
  | { limit?: number; turns?: number; after?: never; before: ChatBefore };

// The last ETag per (host, session, pane), for the LIVE page only. Same key as the pane cache, and
// for the same reason: a pane id is unique only inside one session on one machine.
//
// Only the live page is validated, because only the live page repeats — the poll asks it on the
// cadence `hooks/use-polling.ts` already owns, and an unchanged session answers 304 (ADR 0073 point
// 6). A `?before=` page is a one-shot tap like fetchHistory's, so there is no repeat fetch for a
// validator to save. The body alone is NOT cached beside the tag: a 304 here means "you already
// hold this", and what the client holds is the merged window (lib/chat-window.ts), not this answer.
//
// THE TAG IS SENT ONLY WITH A CURSOR. A read with no `after` is the client saying it holds nothing: a
// view that mounted again (back from the Files screen), or a pane switched to. The tag outlives the
// view, so on such a read it could still match: the answer to a first read, when nothing moved since,
// hashes to the very bytes the tag was made from, and the 304 then told an EMPTY window "you already
// hold this". The Chat body stood blank until the session next changed. Only a read that names the
// window it holds can be told "unchanged".
const chatEtags = new Map<string, string>();
// One Chat screen is open at a time and a second device makes two; eight covers any plausible
// come-and-go across a session, and matches MAX_WINDOWS on the bridge side.
const CHAT_ETAG_MAX = 8;

/**
 * Ask a pane's session what moved (ADR 0073). The answer is merged by `lib/chat-window.ts`.
 *
 * Three outcomes, and the caller must tell them apart:
 *
 *  - `body` — a 200. Either a live window or a `?before=` page; `available: false` lives in here too,
 *    because "this pane has no session" is an ordinary answer and not a failure.
 *  - `unchanged` — a 304. Nothing moved. Neither an error nor a change.
 *  - `stale` — a 404. **This machine's Collie predates the route**, which is a version fact and never
 *    "this pane has nothing to show". The route is additive-optional over a crew link, so it is the
 *    ordinary skew a crew is in while it levels. The remedy is `chat.stale.member`, which the VIEW
 *    resolves; this module names no sentence.
 *
 * Anything else still throws, exactly as every other call here does.
 */
export async function fetchChat(
  paneId: string,
  opts: ChatRequest = {},
  scope?: Scope,
  signal?: AbortSignal,
  { seen = true }: { seen?: boolean } = {},
): Promise<ChatAnswer> {
  const q = new URLSearchParams();
  if (opts.limit) q.set("limit", String(opts.limit));
  // A page that reaches back over fewer prompts than the default (six): a first paint over a slow
  // link asks for one and loads more as the reader scrolls. Zero is left off, as `limit` is.
  if (opts.turns) q.set("turns", String(opts.turns));
  // The bridge's own precedence, restated rather than assumed: `before` wins and `after` is not read.
  if (opts.before) q.set("before", `${opts.before.seq}:${opts.before.uuid}`);
  else if (opts.after) q.set("after", `${opts.after.gen}:${opts.after.rev}`);
  const qs = q.toString();
  const url = withScope(
    `/api/pane/${encodeURIComponent(paneId)}/chat${qs ? `?${qs}` : ""}`,
    scope,
  );
  const cacheKey = opts.before ? null : paneScopeKey(scope, paneId);
  const cached = cacheKey === null || !opts.after ? undefined : chatEtags.get(cacheKey);

  const headers = new Headers({
    [XHR_HEADER]: XHR_HEADER_VALUE,
    ...authHeader(),
  });
  // Watching a session IS looking at the pane, the same reading history takes (bridge/server.ts →
  // marksPaneSeen), so a Chat screen left open keeps the pane's unseen mark clear. `seen: false` is
  // the large screen's read-only column beside the focused one (ADR 0120): on screen, but only the
  // focused pane counts as opened, so it leaves the mark alone, as fetchPane's prefetch does.
  if (seen) headers.set("x-collie-seen", "1");
  if (cached !== undefined) headers.set("if-none-match", cached);

  // The live window is a poll read and gets the poll deadline. A `?before=` page is a tap the operator
  // waits on, and it can reach back to disk, so it keeps the long one.
  const deadline = opts.before ? GET_TIMEOUT_MS : POLL_TIMEOUT_MS;
  const res = await apiFetch(url, { signal: withTimeout(signal, deadline), headers });
  captureBuild(res);

  if (res.status === 304) {
    // An unchanged poll is still a live poll — stamp the connection-health anchor, as fetchPane does.
    markLive();
    return CHAT_UNCHANGED;
  }
  if (res.status === 404) {
    // An older bridge's route table has no `chat` segment at all, so the request falls through to
    // its 404. The pane route answers `available:false` for every reason a pane itself has nothing,
    // which is why this status can only mean the version skew.
    //
    // It carries no sentence. This module is transport: an api error here carries a CODE and
    // `lib/api-error-message.ts` is what turns one into words. Resolving a sentence in the fetch
    // would put wording in the layer that has no business choosing it, and would freeze the
    // language at the moment of the answer. The view calls `t("chat.stale.member")`.
    return { outcome: "stale" };
  }
  if (!res.ok) {
    const detail = await errorDetail(res);
    // Gated like every read (ADR 0086), and outside `doReq`, as `fetchPane` is.
    notePairing("GET", res.status, detail);
    notePairingAnswer(res.status, detail);
    throw new ApiError(`${url} → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
  }

  // SAFETY: a 200 on `/api/pane/:id/chat` is the bridge's own `PaneChatResponse` by contract — the
  // same endpoint contract every other call in this module rests on. Non-ok answers returned above.
  const body = (await res.json()) as PaneChatResponse;
  // Recorded only AFTER the body parsed, so a truncated read can never leave a tag behind that
  // 304s the next poll into a window nothing ever filled.
  const etag = res.headers.get("etag");
  if (cacheKey !== null && etag) {
    chatEtags.set(cacheKey, etag);
    if (chatEtags.size > CHAT_ETAG_MAX) {
      const oldest = chatEtags.keys().next().value;
      if (oldest !== undefined) chatEtags.delete(oldest);
    }
  }
  markLive();
  return { outcome: "body", body };
}

/** How far the Changes view looks for repos below the workspace folder (Settings → Changes). */
export interface ChangesLookup {
  depth: number;
  nested: boolean;
}

function changesQuery(lookup: ChangesLookup, file?: { repo: string; path: string }): string {
  const q = new URLSearchParams({ depth: String(lookup.depth), nested: lookup.nested ? "1" : "0" });
  if (file) {
    q.set("repo", file.repo);
    q.set("path", file.path);
  }
  return q.toString();
}

/**
 * Whose Changes list: a pane's (the bridge resolves the pane's workspace) or a workspace asked
 * directly. Both answer the same shape (ADR 0065).
 */
export type ChangesTarget = { kind: "pane"; paneId: string } | { kind: "space"; spaceId: string };

function changesBase(target: ChangesTarget): string {
  return target.kind === "pane"
    ? `/api/pane/${encodeURIComponent(target.paneId)}/changes`
    : `/api/workspace/${encodeURIComponent(target.spaceId)}/changes`;
}

/**
 * The uncommitted changes under a workspace's folder, read-only (ADR 0065). Fetched on open and on
 * the view's refresh button, never on the poll loop. No seen header: a git view of the folder is
 * not the pane's conversation, so it does not mark the pane seen.
 */
export function fetchChanges(
  target: ChangesTarget,
  lookup: ChangesLookup,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<ChangesResponse> {
  const path = `${changesBase(target)}?${changesQuery(lookup)}`;
  return req<ChangesResponse>(withScope(path, scope), { signal });
}

/** One changed file's diff. The bridge serves only a repo and path its own list names. */
export function fetchChangeDiff(
  target: ChangesTarget,
  lookup: ChangesLookup,
  file: { repo: string; path: string },
  scope?: Scope,
  signal?: AbortSignal,
): Promise<ChangeDiffResponse> {
  const path = `${changesBase(target)}?${changesQuery(lookup, file)}`;
  return req<ChangeDiffResponse>(withScope(path, scope), { signal });
}

/** The last commit of one repo in the workspace (ADR 0065, the commit view). HEAD only. */
export function fetchChangeCommit(
  target: ChangesTarget,
  lookup: ChangesLookup,
  repo: string,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<ChangeCommitResponse> {
  const q = new URLSearchParams(changesQuery(lookup));
  q.set("view", "commit");
  q.set("repo", repo);
  return req<ChangeCommitResponse>(withScope(`${changesBase(target)}?${q.toString()}`, scope), { signal });
}

/** One file of that commit. The bridge serves only a path the same read of HEAD listed. */
export function fetchChangeCommitDiff(
  target: ChangesTarget,
  lookup: ChangesLookup,
  file: { repo: string; path: string },
  scope?: Scope,
  signal?: AbortSignal,
): Promise<ChangeCommitDiffResponse> {
  const q = new URLSearchParams(changesQuery(lookup, file));
  q.set("view", "commit");
  return req<ChangeCommitDiffResponse>(withScope(`${changesBase(target)}?${q.toString()}`, scope), { signal });
}

// ── The Files view (ADR 0083) ─────────────────────────────────────────────────────────────────────
// Two reads on one route: a folder (`?dir=`, or nothing for the root) and one file (`?path=`). Both
// answer JSON only; file bytes are never served as a document. The two 404s mean different things and
// the view must tell them apart, so this module turns each into a value instead of a throw.

/**
 * What a Files read came to. `body` is a 200. `unknown-path` is the bridge's one answer for a path
 * that is absent, outside the root, denied, or the wrong kind. `stale` is any other 404: the route is
 * additive-optional over a crew link, so a member one release behind has no `files` segment and
 * answers `{ "error": "not found" }`, and the honest reading is "update this machine". The two 404s
 * differ by the `error` value alone. `not-paired` and `not-authorised` are the two 403s: Files takes
 * the paired-device gate that writes take, so a read can be refused too, with a plain-text body that
 * names which gate said no (ADR 0083). No sentence here, as in {@link fetchChat}: the view resolves
 * the words.
 */
export type FilesAnswer<T> =
  | { outcome: "body"; body: T }
  | { outcome: "unknown-path" }
  | { outcome: "stale" }
  | { outcome: "not-paired" }
  | { outcome: "not-authorised" };

const FILES_UNKNOWN_PATH = { outcome: "unknown-path" } as const;
const FILES_STALE = { outcome: "stale" } as const;
const NOT_AUTHORISED_BODY = "device not authorised";
const FILES_NOT_PAIRED = { outcome: "not-paired" } as const;
const FILES_NOT_AUTHORISED = { outcome: "not-authorised" } as const;

type FilesRefusal =
  | typeof FILES_UNKNOWN_PATH
  | typeof FILES_STALE
  | typeof FILES_NOT_PAIRED
  | typeof FILES_NOT_AUTHORISED;

/**
 * A refusal on the files route, told apart by status and body: a 404 by its JSON `error` value, a
 * 403 by its plain-text body (the same two bodies a refused write carries, lib/pairing.ts).
 */
function filesRefusal(status: number, detail: string): FilesRefusal | null {
  if (status === 404) return parseJsonObject(detail)?.error === "unknown-path" ? FILES_UNKNOWN_PATH : FILES_STALE;
  if (status !== 403) return null;
  // Prefixes, not equality: a crew member answers "device not authorised on this host" and its kin,
  // the lead's plain bodies with a clause after them (the relay keeps the member's own words).
  const body = detail.trim();
  if (body.startsWith(NOT_PAIRED_BODY)) {
    // Reads were ungated until Files, so nothing on a read could ever discover an unpaired device.
    // Latch it as a refused write does: the app's read-only strip then names the remedy, once. Only
    // the lead's own exact body wipes (M46 spec 02); a member's longer one latches and no more.
    if (body === NOT_PAIRED_BODY) pairingRefused("not-paired");
    else markNotPaired();
    return FILES_NOT_PAIRED;
  }
  if (body.startsWith(EXPIRED_BODY)) {
    // The same refusal for the view's purpose; the latch carries the pair-again reason.
    if (body === EXPIRED_BODY) pairingRefused("expired");
    else markExpired();
    return FILES_NOT_PAIRED;
  }
  return body.startsWith(NOT_AUTHORISED_BODY) ? FILES_NOT_AUTHORISED : null;
}

const FILES_REFUSALS: ReadonlySet<unknown> = new Set([
  FILES_UNKNOWN_PATH,
  FILES_STALE,
  FILES_NOT_PAIRED,
  FILES_NOT_AUTHORISED,
]);

/** The refusal objects above are shared constants, so identity is the whole test: a parsed body is never one. */
function isFilesRefusal<T>(got: T | FilesRefusal): got is FilesRefusal {
  return FILES_REFUSALS.has(got);
}

async function filesRead<T>(path: string, scope: Scope | undefined, signal: AbortSignal | undefined): Promise<FilesAnswer<T>> {
  const got = await req<T | FilesRefusal>(withScope(path, scope), { signal }, filesRefusal);
  if (isFilesRefusal(got)) return got;
  return { outcome: "body", body: got };
}

function filesBase(target: ChangesTarget): string {
  return target.kind === "pane"
    ? `/api/pane/${encodeURIComponent(target.paneId)}/files`
    : `/api/workspace/${encodeURIComponent(target.spaceId)}/files`;
}

/** One folder of the root (`dir` is relative, `""` the root). Fetched on open and on refresh only. */
export function fetchFilesDir(
  target: ChangesTarget,
  dir: string,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<FilesAnswer<FilesListResponse>> {
  const q = dir === "" ? "" : `?${new URLSearchParams({ dir }).toString()}`;
  return filesRead<FilesListResponse>(`${filesBase(target)}${q}`, scope, signal);
}

/** One file under the root, as text: cut at the bridge's cap, `binary` with no text. */
export function fetchFileText(
  target: ChangesTarget,
  path: string,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<FilesAnswer<FileReadResponse>> {
  return filesRead<FileReadResponse>(`${filesBase(target)}?${new URLSearchParams({ path }).toString()}`, scope, signal);
}

/**
 * The address of one picture under the Files root, as bytes (ADR 0090): `files/image` beside the
 * Files read, in the same pane or workspace form and with the same scope.
 */
export function filesImagePath(target: ChangesTarget, path: string, scope?: Scope): string {
  return withScope(`${filesBase(target)}/image?${new URLSearchParams({ path }).toString()}`, scope);
}

/**
 * What an image read came to. `image` is the bytes, typed by the bridge's sniff. `too-large` is the
 * bridge's 413 (over 16 MiB), `not-image` its 415 (the bytes are none of the types it serves), and
 * `failed` everything else: a refusal, an older member's 404, the network. The screen then shows the
 * file's size as it did before, with the reason. `version` is the size and mtime the bridge sent with
 * the bytes, when it sent them (an older bridge sends none; a crew lead relays a member's as they came).
 */
export type FileImageAnswer =
  | { outcome: "image"; blob: Blob; version?: string }
  | { outcome: "too-large" }
  | { outcome: "not-image" }
  | { outcome: "failed" };

/**
 * One picture under the Files root, fetched WITH the pairing token (an `<img src>` cannot carry it)
 * and handed back as a Blob the caller turns into an object URL and revokes. Never through
 * `lib/authed-url.ts`'s table: that one keeps one URL per path for the life of the page, which is
 * right for content-addressed blobs and wrong for a file whose bytes change under one name. An abort
 * rethrows, so a caller that moved on hears nothing.
 */
export async function fetchFileImage(
  target: ChangesTarget,
  path: string,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<FileImageAnswer> {
  try {
    const { blob, headers } = await fetchAuthedAnswer(filesImagePath(target, path, scope), signal);
    const version = fileVersionOf(headers.get("x-collie-file-size"), headers.get("x-collie-file-mtime"));
    return version === null ? { outcome: "image", blob } : { outcome: "image", blob, version };
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof ApiError && err.status === 413) return { outcome: "too-large" };
    if (err instanceof ApiError && err.status === 415) return { outcome: "not-image" };
    return { outcome: "failed" };
  }
}

/** The most paths one existence check may name: the bridge's `MAX_EXIST_PATHS` (ADR 0088). */
export const FILES_EXIST_MAX = 64;

/**
 * Which of up to {@link FILES_EXIST_MAX} root-relative paths are a file or a folder under the pane's
 * Files root (ADR 0088), so the pane view links only a path that opens. A POST because the paths ride
 * in the body, but a read: it changes nothing, so it takes the read's deadline and stays off the busy
 * bar. Only paths that were asked come back. A refusal or a failure throws, and the caller draws text.
 */
export async function fetchFilesExist(
  paneId: string,
  paths: readonly string[],
  scope?: Scope,
  signal?: AbortSignal,
): Promise<string[]> {
  const got = await doReq<JsonObject>(withScope(`/api/pane/${encodeURIComponent(paneId)}/files/exist`, scope), {
    method: "POST",
    body: JSON.stringify({ paths }),
    signal,
    timeoutMs: GET_TIMEOUT_MS,
  });
  const asked = new Set(paths);
  const exists = Array.isArray(got.exists) ? got.exists : [];
  return exists.map(asJsonString).filter((p): p is string => p !== undefined && asked.has(p));
}

/**
 * One command an agent would load in a pane's cwd, read off its machine's disk: Claude Code's and
 * seven other agents'. A Codex skill is spelled `$name`, its mention sigil.
 */
export interface ClaudeCommand {
  command: string;
  description: string;
  argHint: string;
}

/** Validated shape of a discovered command or skill: `/` or `$` followed by up to 120 safe characters. */
const CLAUDE_COMMAND_RE = /^[/$][\p{L}\p{N}._:/-]{1,120}$/u;

/**
 * The commands this pane's Claude Code would offer, from the skills and command files on its machine.
 * Throws on a fault, including a crew member's 501 and an older bridge's 404; the palette then shows
 * what it had before this read existed.
 */
export async function fetchClaudeCommands(paneId: string, scope?: Scope, signal?: AbortSignal): Promise<ClaudeCommand[]> {
  const got = await doReq<JsonObject>(withScope(`/api/pane/${encodeURIComponent(paneId)}/claude-commands`, scope), {
    signal,
    timeoutMs: GET_TIMEOUT_MS,
  });
  const rows = Array.isArray(got.commands) ? got.commands : [];
  const out: ClaudeCommand[] = [];
  for (const raw of rows) {
    const row = asJsonObject(raw);
    if (row === undefined) continue;
    const command = asJsonString(row.command);
    if (command === undefined || !CLAUDE_COMMAND_RE.test(command)) continue;
    out.push({ command, description: asJsonString(row.description) ?? "", argHint: asJsonString(row.argHint) ?? "" });
  }
  return out;
}

/**
 * GET /api/pane/:id/subagent/:agentId: one Claude subagent's own JSONL transcript, read on demand
 * when the operator opens a subagent card's sheet.
 */
export function fetchSubagentTranscript(
  paneId: string,
  agentId: string,
  scope?: Scope,
  signal?: AbortSignal,
): Promise<PaneSubagentResponse> {
  const path = `/api/pane/${encodeURIComponent(paneId)}/subagent/${encodeURIComponent(agentId)}`;
  return req<PaneSubagentResponse>(withScope(path, scope), { signal, timeoutMs: GET_TIMEOUT_MS });
}

/**
 * Run a write to a pane's input under the poll burst. The burst starts when the request is ISSUED,
 * because the operator is watching the mirror from the tap on, and again when it comes back ok, so
 * the minimum polls it buys start counting at the moment the pane can actually have changed. A write
 * that fails leaves no burst behind that could run forever: a burst ends itself after its minimum
 * and two quiet polls (lib/poll-intent.ts), so the stamp on issue is the whole cost of a failure.
 *
 * This is the one chokepoint: every dialog tap, the key bar and the composer's typed text end in
 * `sendKeys` or `sendReply`, so no call site has to remember to stamp.
 */
async function withSendBurst(paneId: string, write: Promise<ActionResponse>): Promise<ActionResponse> {
  const res = await write;
  if (res.ok) stampSend(paneId);
  return res;
}

export function sendReply(
  paneId: string,
  text: string,
  submit = true,
  scope?: Scope,
  expectedPrompt?: string,
): Promise<ActionResponse> {
  stampSend(paneId);
  return withSendBurst(
    paneId,
    req<ActionResponse>(
      withScope(`/api/pane/${encodeURIComponent(paneId)}/reply`, scope),
      {
        method: "POST",
        // `JSON.stringify` omits an `undefined` property entirely, so an absent binding puts no
        // `expected_prompt` on the wire — byte-identical to not naming the field at all.
        body: JSON.stringify({ text, submit, expected_prompt: expectedPrompt }),
      },
      recoverPromptChanged,
    ),
  );
}

export function sendKeys(
  paneId: string,
  keys: string[],
  scope?: Scope,
  // A list is the region as ordered literal parts (`DialogComparators.parts`); an older bridge refuses
  // it as a malformed `expected_prompt` and types nothing.
  expectedPrompt?: string | readonly string[],
  expectedStyled?: string,
  expectedColumns?: ColumnRange,
  expectedTailLines?: number,
  intent?: "restore_draft",
): Promise<ActionResponse> {
  stampSend(paneId);
  // Snapshot what the client has seen NOW, before the key can change anything: `settleAfterSend`
  // waits for a read that differs from it.
  const key = paneScopeKey(scope, paneId);
  const seen = lastSeenText.get(key);
  if (seen === undefined) textBeforeSend.delete(key);
  else remember(textBeforeSend, key, seen);
  return withSendBurst(
    paneId,
    req<ActionResponse>(
      withScope(`/api/pane/${encodeURIComponent(paneId)}/keys`, scope),
      {
        method: "POST",
        // As in `sendReply`: an `undefined` property is omitted by `JSON.stringify`. The bridge honours
        // `expected_styled` (ADR 0080 point 7), `expected_columns` (lib/column-range.ts) and
        // `expected_tail_lines` (lib/tail-lines.ts) only beside `expected_prompt`. An older bridge
        // ignores all three: without the columns it compares whole rows, and without the tail it keeps
        // its default window, so a tap that needed either is refused rather than passed.
        body: JSON.stringify({
          keys,
          intent,
          expected_prompt: expectedPrompt,
          expected_styled: expectedStyled,
          expected_columns: expectedColumns,
          expected_tail_lines: expectedTailLines,
        }),
      },
      recoverPromptChanged,
    ),
  );
}

// ── A pane's copy (pane signals, ADR 0206) ───────────────────────────────────────────────────────

/** What a tap on Copy came to: the text, or `gone` (the copy expired, was replaced, or the route is missing). */
export type PaneClipboardText =
  | {
      readonly kind: "text";
      readonly text: string;
      /** How many lines `text` has: 1 when it has no line break. */
      readonly lines: number;
      /** The bridge hid a value that looks like a secret. False from a bridge that does not say. */
      readonly masked: boolean;
    }
  | { readonly kind: "gone" };

/**
 * The text of the copy a pane's `clipboard` mark names, fetched on the person's tap and never before
 * (`POST /api/pane/:id/clipboard`, a paired device that may write to the pane). The bridge masks it as it
 * masks the pane's screen. A 404 is `gone`: an old id, a copy past its 10 minutes, a pane that went, or an
 * older bridge without the route. The answer is `{ text, lines, masked? }`; an older bridge sends only `text`. Put the
 * text on the clipboard (or show it in the one sheet that asks first) and keep no copy of it.
 */
export async function readPaneClipboard(paneId: string, id: string, scope?: Scope): Promise<PaneClipboardText> {
  const body = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/clipboard`, scope),
    { method: "POST", body: JSON.stringify({ id }) },
    (status) => (status === 404 ? { gone: true } : null),
  );
  const text = asJsonString(body.text);
  if (text === undefined) return { kind: "gone" };
  // An older bridge sends only `text`: count the lines here, and read `masked` as absent.
  const given = asJsonNumber(body.lines);
  const lines = given !== undefined && Number.isInteger(given) && given >= 1 ? given : text.split("\n").length;
  return { kind: "text", text, lines, masked: body.masked === true };
}

// ── A pane with no screen: answer an ask, send, stop (ADR 0100, ADR 0101) ─────────────────────────
//
// Three writes that name WHAT THE PHONE SAW and carry a request id minted for the tap. None of them
// types keys: a pane with no screen has none. Each answers one of a few outcomes as a VALUE, because
// 409 and 504 are answers here and not failures; a transport error still throws, and the caller reads
// it as "may have arrived". An OLDER machine answers 404 to all three (the routes are additive over a
// crew link), which reads as `stale` with `older`, the way `fetchChat` reads its own 404.

/** The status a recovered answer arrived with, kept on its body so one reader handles 200 and the rest. */
const HTTP_STATUS = "httpStatus";

/** Turn a refusal-shaped answer (404, 409, 504) into a body the readers below take; null falls through to the error path. */
const recoverOutcome = (status: number, detail: string): JsonObject | null =>
  status === 404 || status === 409 || status === 504 ? { ...parseJsonObject(detail), [HTTP_STATUS]: status } : null;

/** The old-peer reading: the route is missing on that machine. */
const isMissingRoute = (body: JsonObject): boolean => body[HTTP_STATUS] === 404;

/** What `POST /api/pane/:id/answer` came to, as the card reads it (lib/ask.ts `AnswerResult`). */
function answerResultOf(body: JsonObject | undefined): AnswerResult | null {
  if (body === undefined) return null;
  if (isMissingRoute(body)) return { outcome: "stale", older: true };
  switch (body.outcome) {
    case "taken":
      return body.replayed === true ? { outcome: "taken", replayed: true } : { outcome: "taken" };
    case "too-late": {
      const result: AnswerResult = { outcome: "too-late" };
      const decided = decidedOf(body.decided);
      if (decided !== undefined) result.decided = decided;
      if (body.replayed === true) result.replayed = true;
      return result;
    }
    case "stale": {
      const ask = parseAsk(body.ask);
      return ask === undefined ? { outcome: "stale" } : { outcome: "stale", ask };
    }
    case "unknown":
      return { outcome: "unknown" };
    case "maybe-applied":
      return { outcome: "maybe-applied" };
    case "refused":
      return { outcome: "refused", detail: asJsonString(body.detail) ?? "" };
    default:
      return null;
  }
}

/**
 * POST /api/pane/:id/answer: a person's tap answers one ask. `requestId` is minted per tap and reused
 * only by "Try again" after an `unknown`; `revision` is the one the card showed. Never called by
 * anything but a tap (ADR 0100 point 4). The body carries exactly one of `optionId` (a permission),
 * `optionIds` (a choice), `text` or `values` (a form), by the kind of the ask.
 */
export async function answerAsk(
  paneId: string,
  answer: { requestId: string; askId: string; revision: number } & AskAnswer,
  scope?: Scope,
): Promise<AnswerResult> {
  const body = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/answer`, scope),
    { method: "POST", body: JSON.stringify(answer) },
    recoverOutcome,
  );
  const result = answerResultOf(body);
  if (result === null) throw new ApiError("The answer route sent a body this phone cannot read.", 502);
  return result;
}

/** Which of the two names a control carries: the turn the phone saw, or the ask it answers inside. */
export type ControlTarget = { turnId: string } | { askId: string };

/** What a send or an abort came to. `stale` carries what is current, so the pane can say what moved. */
export type ControlResult =
  | { outcome: "ok" }
  | { outcome: "stale"; turnId?: string; askIds: string[]; older?: true }
  | { outcome: "refused"; reason: string; detail: string }
  | { outcome: "maybe-applied" }
  | { outcome: "unknown" };

function controlResultOf(body: JsonObject | undefined): ControlResult | null {
  if (body === undefined) return null;
  if (isMissingRoute(body)) return { outcome: "stale", askIds: [], older: true };
  switch (body.outcome) {
    case "ok":
      return { outcome: "ok" };
    case "stale": {
      const ids = Array.isArray(body.askIds) ? body.askIds.map(asJsonString).filter((id): id is string => id !== undefined) : [];
      const turnId = asJsonString(body.turnId);
      return turnId === undefined ? { outcome: "stale", askIds: ids } : { outcome: "stale", turnId, askIds: ids };
    }
    case "unknown":
      return { outcome: "unknown" };
    case "maybe-applied":
      return { outcome: "maybe-applied" };
    case "refused":
      return { outcome: "refused", reason: asJsonString(body.reason) ?? "refused", detail: asJsonString(body.detail) ?? "" };
    default:
      return null;
  }
}

async function postControl(paneId: string, route: "send" | "abort" | "action", body: JsonObject, scope: Scope | undefined): Promise<ControlResult> {
  // The operator is watching from the tap on, as every write to a pane assumes (poll-intent).
  stampSend(paneId);
  const got = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/${route}`, scope),
    { method: "POST", body: JSON.stringify(body) },
    recoverOutcome,
  );
  const result = controlResultOf(got);
  if (result === null) throw new ApiError(`The ${route} route sent a body this phone cannot read.`, 502);
  if (result.outcome === "ok") stampSend(paneId);
  return result;
}

// The Stop helpers sit HERE, beside `postControl`, and not under `abortPane`: lib/ack-manifest.test.ts
// reads a helper's `method: "POST"` as the export above it, so a helper below an export is a mutation it
// has not declared.
/**
 * What a Stop's 400 or 404 means. This build's Stop route answers a missing pane with its own receipt
 * (`refused`, `pane_gone`). A refusal in the bridge's error shape (a `code`: an unknown host or
 * session) is thrown as that refusal. Anything else is a build with no Stop for a screen pane: a crew
 * member before M68 answers a bare 404 (`{"error":"not found"}` from its crew router), or a 400 from
 * the program-only abort route of ADR 0101, which wants a turn this phone never sends. Nothing was
 * pressed either way.
 */
function stopMissed(body: JsonObject, status: 400 | 404, requestId: string): StopReceipt {
  if (body.outcome === "refused" && body.reason === "pane_gone") return { requestId, outcome: "refused", reason: "pane_gone" };
  const fields = asJsonString(body.code) === undefined ? undefined : apiErrorFieldsOf(body);
  if (fields !== undefined) throw new ApiError(fields.error ?? "The abort route refused the Stop.", status, fields);
  return { requestId, outcome: "refused", reason: "unsupported_build" };
}

/** A Stop's failed answers that are still answers: the three of `recoverOutcome`, and a 400 (see {@link stopMissed}). */
const stopRecover = (status: number, detail: string): JsonObject | null =>
  status === 400 ? { ...parseJsonObject(detail), [HTTP_STATUS]: status } : recoverOutcome(status, detail);

/** The receipt a Stop answered, or null for a body that is none. A 404 or a 400 never pressed a key. */
function stopReceiptOf(body: JsonObject | undefined, requestId: string): StopReceipt | null {
  if (body === undefined) return null;
  if (body[HTTP_STATUS] === 404) return stopMissed(body, 404, requestId);
  if (body[HTTP_STATUS] === 400) return stopMissed(body, 400, requestId);
  // The lead could not hear the member's answer in time (`write_outcome_unknown`): the key may have gone in.
  if (body[HTTP_STATUS] === 504) return { requestId, outcome: "unknown" };
  const outcome = STOP_OUTCOMES.find((word) => word === body.outcome);
  if (outcome === undefined) return null;
  const id = asJsonString(body.requestId) ?? requestId;
  const reason = STOP_REASONS.find((word) => word === body.reason);
  if (outcome !== "refused") {
    const keys = Array.isArray(body.keys) ? body.keys.map(asJsonString).filter((key): key is string => key !== undefined) : undefined;
    // Only a `pressed` receipt carries a reason, and only `dialog_open`: the key opened a dialog.
    const opened = outcome === "pressed" && reason === "dialog_open" ? { reason } : {};
    // The queued sends a read-back saw back in the input box (ADR 0122); a bridge one release behind
    // sends none, and a word that is no request id is dropped rather than shown.
    const back = Array.isArray(body.returned) ? body.returned.map(asJsonString).filter((rid): rid is string => rid !== undefined && REQUEST_ID.test(rid)) : [];
    const returned = back.length > 0 ? { returned: back } : {};
    return keys === undefined ? { requestId: id, outcome, ...opened, ...returned } : { requestId: id, outcome, ...opened, ...returned, keys };
  }
  return reason === undefined ? null : { requestId: id, outcome, reason };
}

async function postStop(paneId: string, requestId: string, scope: Scope | undefined): Promise<StopReceipt> {
  // The operator is watching from the tap on, as every write to a pane assumes (poll-intent).
  stampSend(paneId);
  const body: StopBody = { requestId };
  const got = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/abort`, scope),
    { method: "POST", body: JSON.stringify(body) },
    sendRecover(stopRecover),
  );
  const receipt = stopReceiptOf(got, requestId);
  if (receipt === null) throw new ApiError("The abort route sent a body this phone cannot read.", 502);
  if (receipt.keys !== undefined) stampSend(paneId);
  return receipt;
}

/**
 * What a Clear's 400, 404 or 405 means. This build's Clear route answers a missing pane with its own receipt
 * (`refused`, `pane_gone`). A refusal in the bridge's error shape (a `code`: an unknown host or session) is
 * thrown as that refusal. Anything else is a build with no Clear for a screen pane (a crew member before
 * the Clear answers a bare 404 from its crew router; a pane that takes guarded controls answers 405).
 * Nothing was pressed either way.
 */
function clearMissed(body: JsonObject, status: 400 | 404 | 405, requestId: string): ClearReceipt {
  if (body.outcome === "refused" && body.reason === "pane_gone") return { requestId, outcome: "refused", reason: "pane_gone" };
  const fields = asJsonString(body.code) === undefined ? undefined : apiErrorFieldsOf(body);
  if (fields !== undefined) throw new ApiError(fields.error ?? "The clear route refused the Clear.", status, fields);
  return { requestId, outcome: "refused", reason: "unsupported_build" };
}

/** A Clear's failed answers that are still answers: the three of `recoverOutcome`, a 400 and a 405 (see {@link clearMissed}). */
const clearRecover = (status: number, detail: string): JsonObject | null =>
  status === 400 || status === 405 ? { ...parseJsonObject(detail), [HTTP_STATUS]: status } : recoverOutcome(status, detail);

/** The receipt a Clear answered, or null for a body that is none. A 404, 400 or 405 never pressed a key. */
function clearReceiptOf(body: JsonObject | undefined, requestId: string): ClearReceipt | null {
  if (body === undefined) return null;
  if (body[HTTP_STATUS] === 404) return clearMissed(body, 404, requestId);
  if (body[HTTP_STATUS] === 400) return clearMissed(body, 400, requestId);
  if (body[HTTP_STATUS] === 405) return clearMissed(body, 405, requestId);
  // The lead could not hear the member's answer in time (`write_outcome_unknown`): the key may have gone in.
  if (body[HTTP_STATUS] === 504) return { requestId, outcome: "unknown" };
  // `unknown` is the phone's word, never the bridge's: only the two the bridge answers are read.
  const outcome = CLEAR_OUTCOMES.find((word) => word === body.outcome && word !== "unknown");
  if (outcome === undefined) return null;
  const id = asJsonString(body.requestId) ?? requestId;
  if (outcome === "cleared") {
    // The cleared text, for Restore: bounded again here, since the phone types it back.
    const draft = asJsonString(body.draft);
    return draft === undefined || draft === "" ? { requestId: id, outcome } : { requestId: id, outcome, draft: boundedDraft(draft) };
  }
  const reason = CLEAR_REASONS.find((word) => word === body.reason);
  return reason === undefined ? null : { requestId: id, outcome, reason };
}

async function postClear(paneId: string, requestId: string, scope: Scope | undefined): Promise<ClearReceipt> {
  // The operator is watching from the tap on, as every write to a pane assumes (poll-intent).
  stampSend(paneId);
  const body: ClearBody = { requestId };
  const got = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/clear`, scope),
    { method: "POST", body: JSON.stringify(body) },
    sendRecover(clearRecover),
  );
  const receipt = clearReceiptOf(got, requestId);
  if (receipt === null) throw new ApiError("The clear route sent a body this phone cannot read.", 502);
  // A refusal after the keys went in (a box that would not empty) still moved the pane: look soon.
  stampSend(paneId);
  return receipt;
}

/**
 * What a take-back's 400, 404 or 405 means, as {@link clearMissed} reads a Clear's: the bridge's own
 * `pane_gone` receipt, a refusal in the bridge's error shape thrown as that refusal, or a build with no
 * take-back route (`unsupported_build`). Nothing was pressed either way.
 */
function dequeueMissed(body: JsonObject, status: 400 | 404 | 405, requestId: string): DequeueReceipt {
  if (body.outcome === "refused" && body.reason === "pane_gone") return { requestId, outcome: "refused", reason: "pane_gone" };
  const fields = asJsonString(body.code) === undefined ? undefined : apiErrorFieldsOf(body);
  if (fields !== undefined) throw new ApiError(fields.error ?? "The take-back route refused it.", status, fields);
  return { requestId, outcome: "refused", reason: "unsupported_build" };
}

/** The receipt a take-back answered, or null for a body that is none. A 404, 400 or 405 never pressed a key. */
function dequeueReceiptOf(body: JsonObject | undefined, requestId: string): DequeueReceipt | null {
  if (body === undefined) return null;
  if (body[HTTP_STATUS] === 404) return dequeueMissed(body, 404, requestId);
  if (body[HTTP_STATUS] === 400) return dequeueMissed(body, 400, requestId);
  if (body[HTTP_STATUS] === 405) return dequeueMissed(body, 405, requestId);
  // The id was used on another pane: nothing ran for this one, and asking again would not change that.
  if (body[HTTP_STATUS] === 409) throw new ApiError("The take-back's request id was used for another pane.", 409);
  // The lead could not hear the member's answer in time (`write_outcome_unknown`): the key may have gone in, and a
  // `taken` answer would carry the only copy of the words. It is no answer: the caller asks again with the same id.
  if (body[HTTP_STATUS] === 504) throw new ApiError("The machine that owns the pane did not answer in time.", 504);
  const outcome = DEQUEUE_OUTCOMES.find((word) => word === body.outcome);
  if (outcome === undefined) return null;
  const id = asJsonString(body.requestId) ?? requestId;
  if (outcome === "taken") {
    const texts = Array.isArray(body.texts) ? body.texts.flatMap((item) => asJsonString(item) ?? []) : [];
    // A `taken` with no text is no answer this phone can act on: the agent's box was emptied, so it must not read as done.
    if (texts.length === 0) return null;
    return body.leftover === true ? { requestId: id, outcome, texts, leftover: true } : { requestId: id, outcome, texts };
  }
  if (outcome === "too_late" && body.leftover === true) return { requestId: id, outcome, leftover: true };
  if (outcome !== "refused") return { requestId: id, outcome };
  const reason = DEQUEUE_REASONS.find((word) => word === body.reason);
  return reason === undefined ? null : { requestId: id, outcome, reason };
}

/**
 * POST /api/pane/:id/dequeue: take the agent's waiting queue back into the phone's composer (ADR 0122, the
 * 2026-11-22 addendum). The request id alone: the bridge reads the screen and the journal, presses the
 * harness's dequeue key once as this person's tap, proves it from the journal and answers a
 * {@link DequeueReceipt}. The same request id answers the same receipt and presses once, so a caller whose
 * answer was lost asks again with the same id (lib/dequeue-pending.ts does, with `replay`). Throws on no answer,
 * including a 504 from a member the lead could not hear.
 */
export async function dequeuePane(paneId: string, requestId: string, scope?: Scope, replay = false): Promise<DequeueReceipt> {
  // The operator is watching from the tap on, as every write to a pane assumes (poll-intent).
  stampSend(paneId);
  // `replay`: the phone asking by itself for a lost answer (lib/dequeue-pending.ts); the bridge then starts nothing new.
  const body: DequeueBody = replay ? { requestId, replay: true } : { requestId };
  const got = await req<JsonObject>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/dequeue`, scope),
    { method: "POST", body: JSON.stringify(body) },
    sendRecover(clearRecover),
  );
  const receipt = dequeueReceiptOf(got, requestId);
  if (receipt === null) throw new ApiError("The take-back route sent a body this phone cannot read.", 502);
  stampSend(paneId);
  return receipt;
}

/** The longest first line a plain refusal shows: a sentence, never a page. */
const PLAIN_LINE_MAX = 160;

/**
 * What a refusal whose body is NOT JSON says: its status and the body's first line, for example
 * `HTTP 400: bad send request`. Null for a JSON body, which the error catalogue reads instead. Before
 * 2026-10-17 a Send Protocol route that met such a body said only that it could not read it.
 */
export function plainFailureMessage(status: number, detail: string): string | null {
  if (parseJsonObject(detail) !== undefined) return null;
  const line = detail.split(/\r?\n/).map((part) => part.trim()).find((part) => part !== "");
  // A proxy's HTML page or a stray JSON body is no sentence: the status alone, and the display layer
  // says it in words (`describeThrownError`, M102 spec 11).
  if (line === undefined || !isReadableWords(line)) return `HTTP ${status}`;
  return `HTTP ${status}: ${line.length > PLAIN_LINE_MAX ? `${line.slice(0, PLAIN_LINE_MAX - 1)}…` : line}`;
}

/**
 * A Send Protocol route's recover: the caller's own first, then a plain-text refusal turned into
 * {@link plainFailureMessage}, with its status kept for the callers that branch on it.
 */
function sendRecover<T>(recover?: Recover<T>): Recover<T> {
  return (status, detail) => {
    const recovered = recover?.(status, detail);
    if (recovered !== null && recovered !== undefined) return recovered;
    const plain = plainFailureMessage(status, detail);
    if (plain !== null) throw new ApiError(plain, status);
    return null;
  };
}

/**
 * The `send` answer off a crew member's reply route. A reply that came back without one is a refusal
 * in the reply route's own shape (`{ ok: false, error, code }`), and it is thrown as that refusal, so
 * the notice says what it says instead of "a body this phone cannot read".
 */
function sendOfReply(answer: JsonObject): JsonObject | undefined {
  const send = asJsonObject(answer.send);
  if (send !== undefined) return send;
  const fields = answer.ok === false ? apiErrorFieldsOf(answer) : undefined;
  if (fields !== undefined) throw new ApiError(fields.error ?? "The reply route refused the send.", 200, fields);
  return undefined;
}

/**
 * POST /api/send: one Send Protocol request (M56 spec 05), on a bridge that marks the pane with
 * `sendProtocol`. Every outcome is a 200 with the answer; a refusal is an answer, not an error. The
 * phone keeps the id for a retry of the same intent, so a lost answer never sends twice.
 */
export async function postSend(body: SendRequestBody, scope?: Scope): Promise<SendReply> {
  stampSend(body.pane);
  // A pane on a crew member goes through the pane's reply route, which the lead forwards to the
  // member like any other write; the member runs the same Send Protocol on its own screen and puts
  // the answer under `send` (M56 spec 06). `/api/send` serves this machine's own panes only.
  const route = textRouteFor({ program: false, crew: !isLead(scope), sendProtocol: true });
  const got = route === "pane-reply"
    ? sendOfReply(
        await req<JsonObject>(
          withScope(`/api/pane/${encodeURIComponent(body.pane)}/reply`, scope),
          {
            method: "POST",
            body: JSON.stringify({ text: body.text, submit: true, id: body.id, mode: body.mode, rowsHash: body.rowsHash, capAck: body.capAck, when: body.when, secret: body.secret, override: body.override }),
          },
          sendRecover(),
        ),
      )
    : await req<JsonObject>(withScope("/api/send", scope), { method: "POST", body: JSON.stringify(body) }, sendRecover());
  const reply = readSendReply(got);
  if (reply === null) throw new ApiError("The send route sent a body this phone cannot read.", 502);
  if (reply.outcome === "sent" || reply.outcome === "effective" || reply.outcome === "steered") stampSend(body.pane);
  return reply;
}

/**
 * POST /api/pane/:id/arrived (M102 spec 01): the person's "It arrived" on a send whose receipt ended
 * `unknown`. The receipt takes `word: "arrived"` beside its outcome. True when the bridge marked it
 * (200); a refusal (an id of another pane, a receipt that did not end unknown, a second mark) throws
 * the route's own error. The route crosses the crew link, so a member's receipt is marked on the member.
 */
export async function postArrived(paneId: string, requestId: string, scope?: Scope): Promise<boolean> {
  await req<JsonObject>(withScope(`/api/pane/${encodeURIComponent(paneId)}/arrived`, scope), { method: "POST", body: JSON.stringify({ requestId }) }, sendRecover());
  return true;
}

/**
 * POST /api/send for a program on this machine (M56 spec 14): the bridge's structured driver runs the
 * request, with the same answer as for a terminal pane. A program on a crew member never comes here; it
 * keeps the program's own send route (lib/send-path.ts), so this refuses one before any request.
 */
export async function postProgramSend(body: SendRequestBody, scope?: Scope): Promise<SendReply> {
  if (textRouteFor({ program: true, crew: !isLead(scope), sendProtocol: true }) !== "api-send") {
    throw new ApiError("A durable agent on a crew member takes its own send route.", 400);
  }
  stampSend(body.pane);
  const got = await req<JsonObject>(withScope("/api/send", scope), { method: "POST", body: JSON.stringify(body) }, sendRecover());
  const reply = readSendReply(got);
  if (reply === null) throw new ApiError("The send route sent a body this phone cannot read.", 502);
  if (reply.outcome === "sent" || reply.outcome === "effective") stampSend(body.pane);
  return reply;
}

/**
 * GET /api/send/receipts: the last ten sends the bridge ran for a pane, newest first (M56 spec 09):
 * outcome, reason, time, keys by name and gaps, and the one line of the text the bridge kept when
 * Sent's rule would. Never a row of the screen. This machine's own panes only: a pane on a crew
 * member answers nothing here, and the list is empty.
 */
export async function getSendReceipts(paneId: string, scope?: Scope): Promise<SendReceiptRow[]> {
  if (normalizeScope(scope).host) return [];
  const got = await req<JsonObject>(withScope(`/api/send/receipts?pane=${encodeURIComponent(paneId)}`, scope), undefined, sendRecover());
  return readSendReceipts(got).receipts.slice();
}

/**
 * GET /api/report/context (ADR 0123): this machine's setup for a problem report, with `screen` the
 * pane's last rows, masked by the bridge, and with `silhouette` the screen's shape, blanked by the bridge. A paired device's read; it changes nothing. This machine's
 * own panes only: the bridge refuses a crew member's pane, so the sheet does not ask for one.
 */
export async function getReportContext(paneId: string | null, screen: boolean, scope?: Scope, silhouette?: { readonly requestIds: readonly string[] }): Promise<ReportContext> {
  const params = new URLSearchParams();
  if (paneId !== null) params.set("pane", paneId);
  if (screen) params.set("screen", "1");
  // The screen's shape (amendment 2026-11-25): blanked in the bridge; the request ids pick the screen Collie judged.
  if (silhouette !== undefined) {
    params.set("shape", "1");
    for (const id of silhouette.requestIds.slice(0, 10)) params.append("request", id);
  }
  const query = params.toString();
  const got = await req<JsonObject>(withScope(`/api/report/context${query === "" ? "" : `?${query}`}`, scope));
  const context = readReportContext(got);
  if (context === null) throw new ApiError("The report route sent a body this phone cannot read.", 502);
  return context;
}

/**
 * GET /api/pane/:id/walky: the walky talky messages kept for one pane, newest first, each with its
 * receipt (M62). A poll read, so it takes the poll's deadline. The lead's own panes only in 1.23.0:
 * the lead answers a `?host=` read with a 400, so the pane loader does not ask it for a member's pane.
 * The pane loader asks it beside the mirror, and the Chat card and the mirror row take their
 * cross-check from the answer (lib/walky.ts).
 */
export async function fetchPaneWalky(paneId: string, scope?: Scope, signal?: AbortSignal, limit = WALKY_LIST_LIMIT): Promise<WalkyRow[]> {
  const got = await req<{ messages: WalkyRow[] }>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/walky?limit=${limit}`, scope),
    { signal, timeoutMs: POLL_TIMEOUT_MS },
  );
  return got.messages;
}

/**
 * POST /api/walky: send an operator message (M62). `to` is one address, `all` or `<memberId>/all`.
 * Carries no scope: a lead routes by `to`. The bridge answers `{ receipt }` for one target and
 * `{ receipts }` for a fan-out; this always hands back a list. The caller keeps `body.id` for a retry
 * of the same attempt, and the same id twice returns the receipt without typing again.
 */
export async function postWalky(body: WalkySendBody): Promise<WalkyReceipt[]> {
  const got = await req<{ receipt?: WalkyReceipt; receipts?: WalkyReceipt[] }>("/api/walky", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (got.receipts !== undefined) return got.receipts;
  return got.receipt === undefined ? [] : [got.receipt];
}

/**
 * GET /api/hill (M96): the open decisions and the newest closed ones. `since` is the revision this
 * phone holds; the bridge answers `unchanged` when nothing moved. Omit it for a whole read, after a
 * bridge restart put the revision below the one held. Carries no scope: the hill lives on the lead.
 * Every decision is read by `lib/hill/reader.ts`, and a body that is no list at all throws.
 */
export async function fetchHill(since?: number, signal?: AbortSignal): Promise<HillList> {
  const query = since === undefined ? "" : `?since=${Math.max(0, Math.floor(since))}`;
  const got = await req<JsonValue>(`/api/hill${query}`, { signal });
  const list = readHillList(got);
  if (list === null) throw new ApiError("The hill route sent a body this phone cannot read.", 502);
  return list;
}

/**
 * GET /api/trick-views: the views of the sessions named, keyed by (trick, session), each with its switch,
 * head, tail, the screen its agent drew last and the lines the bridge sent from it. `since` is the
 * revision this phone holds for the same sessions; the bridge answers `unchanged` when nothing moved, or
 * only the views that moved and `keys`, the views held. Omit it for a whole read. `sessions` names the
 * sessions the phone shows (`session=<address>` once each); none is every session. Carries no scope, as
 * the hill's read does: views live on the lead. A body that is no answer at all throws.
 */
export async function fetchTrickViews({ since, sessions = [], signal }: { since?: number | undefined; sessions?: readonly string[]; signal?: AbortSignal } = {}): Promise<TrickViewsAnswer> {
  const query = new URLSearchParams();
  if (since !== undefined) query.set("since", String(Math.max(0, Math.floor(since))));
  for (const session of sessions) query.append("session", session);
  const text = query.toString();
  const got = await req<JsonValue>(`${TRICK_VIEWS_ROUTE}${text === "" ? "" : `?${text}`}`, { signal });
  const answer = readTrickViewsAnswer(got);
  if (answer === null) throw new ApiError("The agent views route sent a body this phone cannot read.", 502);
  return answer;
}

/**
 * POST /api/trick-views/switch: turn one session's view of one trick on or off. An idempotent set, a
 * paired device's write, on this bridge's own sessions only (a crew member's answers 400). Turning one
 * trick's view on turns every other trick's view of that session off. The bridge answers 200 with the
 * view as it now holds it; null when that body does not read, and the next read brings it. A 400, a 404
 * (no live agent session), a 409 (the trick does not pass the gate) and a 503 (not saved) throw.
 */
export async function postTrickViewSwitch(body: TrickViewSwitchBody): Promise<TrickViewSession | null> {
  const got = await req<JsonValue>(TRICK_VIEWS_SWITCH_ROUTE, { method: "POST", body: JSON.stringify(body) });
  return readTrickViewSession(got);
}

/** The words of a refused answer: a JSON body's `reason`, else the plain text the bridge sends, else none. */
function refusalReason(detail: string): string | null {
  const parsed = parseJsonObject(detail);
  if (parsed !== undefined) return asJsonString(parsed.reason) ?? null;
  const plain = detail.trim();
  return plain === "" ? null : plain.slice(0, 200);
}

/**
 * POST /api/hill/answer (M96): one person's answer to one decision. The caller mints `rid` once per
 * attempt and sends the same one on a retry, so a lost answer never answers twice: the bridge returns
 * the receipt it already wrote for a known `rid` and runs nothing. A 401 or 403 is the guards' refusal
 * and reads as a `denied` receipt; a 400 (a body the bridge could not read) and a 409 (the `rid` already
 * answered with another choice) as `rejected`, with the bridge's words as the reason: the bridge says
 * them as plain text, and a JSON `reason` is read first for a body that has one. A 503 (the first receipt
 * could not be written, so nothing closed and nothing was sent) is NOT recovered here: it throws like a
 * lost answer, the card says "Not sent." and the retry reuses the same `rid`. A 200 whose body is no
 * receipt reads as `unknown`: the bridge took the request and may have acted on it, so the phone must
 * not offer the same answer as unsent. A thrown request (no answer) is the retry case.
 */
export async function postHillAnswer(body: HillAnswerRequest): Promise<HillReceipt> {
  // The refusal in the receipt's own shape, so one reader reads every answer.
  const refused = (code: "denied" | "rejected", detail: string): JsonObject => ({
    rid: body.rid,
    code,
    reason: code === "rejected" ? refusalReason(detail) : null,
    state: null,
    delivery: null,
    trick: null,
    at: Date.now(),
  });
  const got = await req<JsonValue>("/api/hill/answer", { method: "POST", body: JSON.stringify(body) }, (status, detail) => {
    if (status === 401 || status === 403) return refused("denied", detail);
    if (status === 400 || status === 409) return refused("rejected", detail);
    return null;
  });
  return readHillReceipt(got) ?? { rid: body.rid, code: "unknown", reason: null, state: null, delivery: null, trick: null, at: Date.now() };
}

/** What one Send came to: the bridge's result, or its refusal (a 4xx with a body of its own shape, or none this phone reads). */
export type HillAnswersOutcome = { ok: true; result: HillAnswersResult } | { ok: false; status: number; refusal: HillAnswersRefusal | null };

/**
 * POST /api/hill/answers (Asks): the answers marked for ONE session's open asks, sent as one message. The caller
 * mints `rid` once per attempt and sends the same one on a retry : a repeat answers with
 * the stored result and runs nothing. A 200 is `ok`. A 400, 403 or 409 is a refusal, and nothing closed and
 * nothing was typed: the body is read for its code, null when it is not one. A 503 and a lost request THROW, the
 * retry case. A 200 whose body this phone cannot read also throws: the Send may have gone, and the retry with the
 * same `rid` finds out without sending twice.
 */
export async function sendHillAnswers(body: HillAnswersRequest): Promise<HillAnswersOutcome> {
  const got = await req<JsonValue>("/api/hill/answers", { method: "POST", body: JSON.stringify(body) }, (status, detail) =>
    status === 400 || status === 401 || status === 403 || status === 409 ? { refused: status, detail } : null,
  );
  const refused = asJsonObject(got);
  const status = asJsonNumber(refused?.refused);
  if (refused !== undefined && status !== undefined) {
    return { ok: false, status, refusal: readAnswersRefusal(parseJson(asJsonString(refused.detail) ?? "")) };
  }
  const result = readAnswersResult(got);
  if (result === null) throw new ApiError("The answers route sent a body this phone cannot read.", 502);
  return { ok: true, result };
}

/**
 * GET /api/walky/who: every agent pane a message can reach, across the crew (M62), the shell panes that
 * never receive one, and how many messages this bridge turned away. The last two are absent from an
 * older bridge, which reads as none.
 */
export async function fetchWalkyWho(signal?: AbortSignal): Promise<WalkyWho> {
  const got = await req<{ targets: WalkyTarget[]; skipped?: WalkySkipped[]; refusals?: WalkyRefusals | null }>(
    "/api/walky/who",
    { signal },
  );
  return { targets: got.targets, skipped: got.skipped ?? [], refusals: got.refusals ?? null };
}

/**
 * POST /api/walky/off (M89 spec 04): the operator turns one session's walky talky off or on. Scoped like
 * a pane write, so a pane on a crew member is set on that member, which enforces it. An idempotent set:
 * the bridge answers the value it now holds, and a retry of the same value changes nothing.
 */
export async function setWalkyOff(paneId: string, off: boolean, scope?: Scope): Promise<boolean> {
  const got = await req<{ off: boolean }>(withScope("/api/walky/off", scope), { method: "POST", body: JSON.stringify({ pane: paneId, off }) });
  return got.off;
}

/**
 * GET /api/pane/:id/pins: the pinned messages of the pane's session, newest first (M90). Each row carries an
 * excerpt and the length of its text, never the text, so a list of a hundred stays small. A poll read, so it
 * takes the poll's deadline. Scoped to the pane's own host: the lead forwards it to the member that owns the
 * pane, whose own file answers.
 */
export async function fetchPanePins(scope: Scope | undefined, paneId: string, signal?: AbortSignal): Promise<PinRow[]> {
  const got = await req<{ pins: PinRow[] }>(withScope(`/api/pane/${encodeURIComponent(paneId)}/pins`, scope), {
    signal,
    timeoutMs: POLL_TIMEOUT_MS,
  });
  return got.pins;
}

/** GET /api/pane/:id/pins?pin=<id>: one pin with its whole text (M90). A pin that is gone is a 404 `pin.not_found`. */
export async function fetchPanePin(scope: Scope | undefined, paneId: string, pinId: string, signal?: AbortSignal): Promise<PinFull> {
  const got = await req<{ pin: PinFull }>(withScope(`/api/pane/${encodeURIComponent(paneId)}/pins?pin=${encodeURIComponent(pinId)}`, scope), { signal });
  return got.pin;
}

/**
 * POST /api/pane/:id/pins: pin one Chat block (M90). The phone names the block by its item id and nothing else; the
 * bridge copies the text from its own log. A block that is already pinned answers the pin it has (200), so a
 * second tap is not a refusal. A refusal is an {@link ApiError} whose `fields.code` is a `pin.*` word, and an
 * older bridge's plain 404 carries none (lib/message-pins.ts tells the two apart).
 */
export async function pinItem(scope: Scope | undefined, paneId: string, itemId: string): Promise<PinFull> {
  const got = await req<{ pin: PinFull }>(withScope(`/api/pane/${encodeURIComponent(paneId)}/pins`, scope), {
    method: "POST",
    body: JSON.stringify({ itemId }),
  });
  return got.pin;
}

/** DELETE /api/pane/:id/pins?pin=<id>: drop one pin (M90). A 204, also when the pin was already gone. */
export async function unpinItem(scope: Scope | undefined, paneId: string, pinId: string): Promise<void> {
  await req<undefined>(withScope(`/api/pane/${encodeURIComponent(paneId)}/pins?pin=${encodeURIComponent(pinId)}`, scope), { method: "DELETE" });
}

/**
 * POST /api/walky/<id>/cancel (M62 spec 03): the sender takes a held operator message back. The bridge
 * answers one result per target; a message that typed, or is going out now, keeps its receipt and the
 * result says `already typed`. An agent's message is not the phone's to cancel (403, an error here).
 */
export async function cancelWalky(id: string): Promise<WalkyTakeBack[]> {
  const got = await req<{ results?: WalkyTakeBack[] }>(`/api/walky/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  return got.results ?? [];
}

/**
 * POST /api/pane/<pane>/walky/<id>/drop (M62 spec 03): the pane's owner drops a message held for the pane.
 * This machine's own panes only: the route does not cross a crew link, so a pane on a member is answered
 * here before any request goes out.
 */
export async function dropWalky(paneId: string, id: string, scope?: Scope): Promise<WalkyTakeBack[]> {
  if (!isLead(scope)) throw new ApiError("A message held on a crew member is dropped on that machine.", 400);
  const got = await req<{ results?: WalkyTakeBack[] }>(withScope(`/api/pane/${encodeURIComponent(paneId)}/walky/${encodeURIComponent(id)}/drop`, scope), { method: "POST" });
  return got.results ?? [];
}

/**
 * Deliver now (M99 spec 05): the pane's owner hands one message held for their draft to the agent by data, and
 * the draft stays in the box. Resolves when it was delivered, or with `"unknown"` when the agent took it and said
 * nothing (it may have arrived, and it is not sent again), or with `"gone"` when the bridge answers 410: the
 * message no longer waits for the person's text, so nothing was refused and there is no reason to say. A message
 * that still waits is a 409 whose words say why, thrown. Only this machine's own panes: a member's message is delivered on that machine, like Drop.
 */
export async function deliverWalky(paneId: string, id: string, scope?: Scope): Promise<void | "unknown" | "gone"> {
  if (!isLead(scope)) throw new ApiError("A message held on a crew member is delivered on that machine.", 400);
  try {
    const got = await req<{ result?: { result?: string } }>(withScope(`/api/pane/${encodeURIComponent(paneId)}/walky/${encodeURIComponent(id)}/deliver`, scope), { method: "POST" });
    return got.result?.result === "may have arrived" ? "unknown" : undefined;
  } catch (thrown) {
    if (apiErrorStatus(thrown) === 410) return "gone";
    throw thrown;
  }
}

/**
 * Take back a held send, or dismiss an ended one (M56 spec 15). `refused` is an answer, not an error:
 * the request is going out now, and a 409 carries it. This machine's own panes use
 * `DELETE /api/send/<id>?pane=<id>`; a pane on a crew member uses `DELETE /api/pane/<id>/held?request=<id>`,
 * which the lead forwards to the member whose queue keeps the row (issue 740).
 */
export async function cancelHeldSend(requestId: string, paneId: string, scope?: Scope): Promise<HeldCancelAnswer> {
  stampSend(paneId);
  const path = isLead(scope)
    ? `/api/send/${encodeURIComponent(requestId)}?pane=${encodeURIComponent(paneId)}`
    : `/api/pane/${encodeURIComponent(paneId)}/held?request=${encodeURIComponent(requestId)}`;
  const got = await req<JsonObject>(
    withScope(path, scope),
    { method: "DELETE" },
    // A 409 is the answer "it is going out now", a value; an unknown id (404) stays an error.
    sendRecover((status, detail) => (status === 409 ? (parseJsonObject(detail) ?? null) : null)),
  );
  const answer = readHeldCancelAnswer(got);
  if (answer === null) throw new ApiError("The send route sent a body this phone cannot read.", 502);
  return answer;
}

/**
 * POST /api/ask/<id>: a tap on a dialog card as one Answer to the single-use ask the bridge minted
 * (M56 spec 08). This machine's own panes only; a crew member's pane keeps the guarded key route.
 * Every outcome is a 200 with the reply; a refusal is a reply, not an error.
 */
export async function postAskAnswer(askId: string, body: AnswerBody, scope?: Scope): Promise<AskTapReply> {
  stampSend(body.pane);
  const got = await req<JsonObject>(withScope(`/api/ask/${encodeURIComponent(askId)}`, scope), { method: "POST", body: JSON.stringify(body) }, sendRecover());
  const reply = readAskTapReply(got);
  if (reply === null) throw new ApiError("The ask route sent a body this phone cannot read.", 502);
  if (reply.outcome === "sent") stampSend(body.pane);
  return reply;
}

/**
 * POST /api/pane/:id/send: text for a pane with no screen. It names the turn or the ask the phone saw
 * and carries a request id; a stale name is refused with 409 before anything reaches the program.
 * `steer` says the text is for the turn that is running, not a new one.
 */
export function sendToPane(
  paneId: string,
  send: { requestId: string; text: string; steer: boolean; target: ControlTarget | null },
  scope?: Scope,
): Promise<ControlResult> {
  const body: JsonObject = { requestId: send.requestId, text: send.text };
  if (send.steer) body.steer = true;
  if (send.target !== null) Object.assign(body, send.target);
  return postControl(paneId, "send", body, scope);
}

/**
 * POST /api/pane/:id/action: a tap on one of the buttons a durable program lists for the pane (M53 spec 07).
 * It names the action and carries a request id, and the turn the phone saw when it has one: a turn that
 * moved is refused with 409 before anything reaches the program. Same answers as a send or an abort.
 */
export function runPaneAction(
  paneId: string,
  run: { requestId: string; actionId: string; turnId?: string | undefined },
  scope?: Scope,
): Promise<ControlResult> {
  const body: JsonObject = { requestId: run.requestId, actionId: run.actionId };
  if (run.turnId !== undefined && run.turnId !== "") body.turnId = run.turnId;
  return postControl(paneId, "action", body, scope);
}

/**
 * POST /api/pane/:id/abort: stop the turn.
 *
 * A pane with no screen (a program) takes the turn or ask the phone saw, with the same stale rule as a
 * send, and answers a {@link ControlResult}. A pane with a screen (M68) takes the request id alone: the
 * bridge reads the Surface, presses the profile's interrupt key as this person's tap, reads back, and
 * answers a {@link StopReceipt} (`stopped`, `pressed` or `refused` with a reason, always a 200). The
 * same request id answers the same receipt and presses once.
 */
export function abortPane(paneId: string, abort: { requestId: string; target: ControlTarget | null }, scope?: Scope): Promise<ControlResult>;
export function abortPane(paneId: string, abort: { requestId: string }, scope?: Scope): Promise<StopReceipt>;
export function abortPane(
  paneId: string,
  abort: { requestId: string; target?: ControlTarget | null },
  scope?: Scope,
): Promise<ControlResult | StopReceipt> {
  if (!("target" in abort)) return postStop(paneId, abort.requestId, scope);
  const body: JsonObject = { requestId: abort.requestId };
  if (abort.target !== null && abort.target !== undefined) Object.assign(body, abort.target);
  return postControl(paneId, "abort", body, scope);
}

/**
 * POST /api/pane/:id/clear: empty the harness's input box (ADR 0116, the Clear paragraph).
 *
 * A pane with a screen takes the request id alone: the bridge reads the Surface, presses the profile's
 * clear key as this person's tap, reads back, and answers a {@link ClearReceipt} (`cleared`, or `refused`
 * with a reason, always a 200). The same request id answers the same receipt and presses once.
 */
export function clearPane(paneId: string, clear: { requestId: string }, scope?: Scope): Promise<ClearReceipt> {
  return postClear(paneId, clear.requestId, scope);
}

/**
 * "Look now" — ask the bridge to take a fresh reading of its multiplexer before the next poll.
 *
 * A read that mutates nothing (the bridge gates it as one), so it is safe from a read-only device
 * and safe to fire on a page becoming visible. It changes no state on THIS side: what it does is
 * make the very next `revalidate()` see a herd the bridge has just re-read, which under a
 * multiplexer that censuses for topology is the difference between now and up to twelve seconds ago
 * (ADR 0031).
 *
 * Never rejects into a caller's face — a refresh that could not happen leaves the herd exactly as
 * stale as it already was, and every call site's next act is a revalidation that reports the truth
 * anyway. Swallowing it here is what lets a caller write `await refreshNow(); revalidate();` with no
 * ceremony around the first half.
 *
 * **A scope naming a PEER is a no-op, and that is the honest answer rather than a shortcut.** The
 * route is not on the crew link's forwarding table (`bridge/crew/forward.ts`), because what is stale
 * about a peer on the lead's screen is the LEAD's swept copy of it, which the lead refreshes on its
 * own sweep — not the peer's census, which the peer tightens itself the moment the lead forwards a
 * pane read to it. Sending it anyway would spend one legible 501 per foreground to change nothing.
 */
export async function refreshNow(scope?: Scope): Promise<void> {
  if (!isLead(scope)) return;
  try {
    await req<ActionResponse>(withScope("/api/refresh", scope), { method: "POST" });
  } catch {
    // Deliberately silent: see above. The revalidation that follows is the one that reports.
  }
}

/** Close a pane ("kill the agent"). */
export function closePane(paneId: string, scope?: Scope): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/pane/${encodeURIComponent(paneId)}/close`, scope), {
    method: "POST",
  });
}

/**
 * Show this pane on the OPERATOR's own terminal — the one call in this file that moves a screen
 * nobody is holding.
 *
 * It carries no body: the pane is the whole request. Only ever called from a named tap ("Show in
 * terminal"), never from navigation — see components/pane-actions-sheet.tsx.
 */
export function focusPane(paneId: string, scope?: Scope): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/pane/${encodeURIComponent(paneId)}/focus`, scope), {
    method: "POST",
  });
}

/**
 * The seen route's refusals (ADR 0201): a real status (400, 404, 409) and the body `{ ok: false, code, error }`.
 * A body that is not that shape is not recovered here: a 404 with no code is an older bridge with no route,
 * and it throws like any other missing route.
 */
const recoverSeenRefusal: Recover<SeenResult> = (status, detail) => {
  if (status !== 400 && status !== 404 && status !== 409) return null;
  const fields = parseApiErrorFields(detail);
  if (fields === undefined || !isApiErrorCode(fields.code)) return status === 409 ? { ok: false, error: detail.trim() } : null;
  const response: SeenResult = { ok: false, error: fields.error ?? "", code: fields.code };
  if (fields.detail !== undefined) response.detail = fields.detail;
  return response;
};

/**
 * Set or clear a pane's shared seen mark (`true` = seen, `false` = unseen). Sets a value: a repeat is harmless. A
 * `requestId` is optional on this route and only echoed; the unseen mark's tap sends one per tap.
 */
export async function setPaneSeen(paneId: string, seen: boolean, scope?: Scope, requestId?: string): Promise<SeenResult> {
  const res = await req<SeenResult>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/seen`, scope),
    {
      method: "POST",
      body: JSON.stringify(requestId === undefined ? { seen } : { seen, requestId }),
    },
    recoverSeenRefusal,
  );
  if (seen && res.ok) void closePaneNotifications(paneId, scope);
  return res;
}

// The order route's refusals are real statuses with a coded body (ADR 0202): 400, 404, 409 and 502.
const recoverOrderRefusal: Recover<OrderResult> = (status, detail) => {
  if (status !== 400 && status !== 404 && status !== 409 && status !== 502) return null;
  const fields = parseApiErrorFields(detail);
  if (fields === undefined || !isApiErrorCode(fields.code)) return null;
  const response: OrderResult = { ok: false, error: fields.error ?? "", code: fields.code };
  if (fields.detail !== undefined) response.detail = fields.detail;
  return response;
};

/**
 * Move one row in front of another (`before`), or to the end (`null`), with `POST /api/order` (ADR 0202). One fresh
 * request id per move: the bridge answers a retry of the same id with the first receipt and moves nothing again.
 */
export function moveRow(
  move: { level: OrderLevel; id: string; before: string | null },
  scope?: Scope,
): Promise<OrderResult> {
  return req<OrderResult>(
    withScope("/api/order", scope),
    { method: "POST", body: JSON.stringify({ requestId: mintRequestId(), ...move }) },
    recoverOrderRefusal,
  );
}

// The parent route's refusals are real statuses with a coded body (ADR 0205): the `relation.*` family. The family is not in
// the app's error catalogue yet, so the refusal is kept as a value and `describeApiError` shows the bridge's own sentence.
const RELATION_REFUSALS: ReadonlySet<string> = new Set<RelationRefusalCode>([
  "relation.bad_body",
  "relation.unknown_row",
  "relation.unknown_parent",
  "relation.self",
  "relation.cycle",
  "relation.recorded",
  "relation.other_space",
  "relation.id_reused",
  "relation.unavailable",
  "relation.member_too_old",
]);

function isRelationRefusalCode(code: string): code is RelationRefusalCode {
  return RELATION_REFUSALS.has(code);
}

const recoverParentRefusal: Recover<ParentResult> = (status, detail) => {
  if (status !== 400 && status !== 404 && status !== 409) return null;
  const fields = parseApiErrorFields(detail);
  const code = fields?.code;
  if (fields === undefined || code === undefined || !isRelationRefusalCode(code)) return null;
  return { ok: false, code, error: fields.error ?? "" };
};

/**
 * Put a pane under another one of the same space, or out of its parent (`parent: null`), with
 * `POST /api/pane/:id/parent` (ADR 0205). One fresh request id per call: the bridge answers a retry of the same id with
 * the first receipt and changes nothing again. The answer is the receipt; the next snapshot holds the tree.
 */
export function setPaneParent(paneId: string, parent: string | null, scope?: Scope): Promise<ParentResult> {
  return req<ParentResult>(
    withScope(`/api/pane/${encodeURIComponent(paneId)}/parent`, scope),
    { method: "POST", body: JSON.stringify({ requestId: mintRequestId(), parent }) },
    recoverParentRefusal,
  );
}

/** Set (or clear) a pane's label. An empty/blank `label` clears it (the bridge sends `null` on). */
export function renamePane(
  paneId: string,
  label: string,
  scope?: Scope,
): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/pane/${encodeURIComponent(paneId)}/rename`, scope), {
    method: "POST",
    body: JSON.stringify({ label }),
  });
}

/** Set a tab's label. Non-empty required — a tab has no "clear" (the bridge 400s a blank label). */
export function renameTab(
  tabId: string,
  label: string,
  scope?: Scope,
): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/tab/${encodeURIComponent(tabId)}/rename`, scope), {
    method: "POST",
    body: JSON.stringify({ label }),
  });
}

/**
 * Set a space's name, on a machine whose multiplexer declares `renameSpace` (a durable program that takes
 * renames). Non-empty required, like a tab: the bridge 400s a blank label.
 */
export function renameSpace(
  spaceId: string,
  label: string,
  scope?: Scope,
): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/space/${encodeURIComponent(spaceId)}/rename`, scope), {
    method: "POST",
    body: JSON.stringify({ label }),
  });
}

/** Close a tab, killing every pane inside it. */
export function closeTab(tabId: string, scope?: Scope): Promise<ActionResponse> {
  return req<ActionResponse>(withScope(`/api/tab/${encodeURIComponent(tabId)}/close`, scope), {
    method: "POST",
  });
}

/**
 * Create a new tab in a space, opening a fresh shell pane. `cwd` omitted = inherits the space dir. Every
 * call carries a request id, minted per tap unless the caller names one (the same mint the New page and the
 * send path use): the bridge answers a repeat of the id with the first request's pane and never makes a second
 * (M100 spec 04).
 */
export function createTab(
  workspaceId: string,
  opts: { label?: string; cwd?: string; requestId?: string } = {},
  scope?: Scope,
): Promise<CreateResponse> {
  const { requestId = mintRequestId(), ...rest } = opts;
  return req<CreateResponse>(withScope("/api/tab", scope), {
    method: "POST",
    body: JSON.stringify({ workspaceId, ...rest, requestId }),
  });
}

/**
 * Create a new space (workspace) with a fresh shell pane. `cwd` omitted = the host's home dir. A request id
 * rides with it, as {@link createTab} sends one.
 */
export function createWorkspace(
  opts: { label?: string; cwd?: string; requestId?: string } = {},
  scope?: Scope,
): Promise<CreateResponse> {
  const { requestId = mintRequestId(), ...rest } = opts;
  return req<CreateResponse>(withScope("/api/workspace", scope), {
    method: "POST",
    body: JSON.stringify({ ...rest, requestId }),
  });
}

// POST /api/launch — the command string here is an allowlist KEY the bridge must recognise, not an
// arbitrary line the client gets to run. Anything not in `launchers.toml` is a 400 before the
// multiplexer is ever touched, and that lookup is the whole security story of the route. Scoped
// like /api/tab and /api/workspace: the new pane is created where you are looking. The client never
// sends a path — only, optionally, `besidePaneId`, the pane this launch should open a TAB beside
// (the switcher). Omitted, the bridge creates a throwaway Space instead (the dashboard).
/** POST /api/launch's body — a named contract so `launch` below infers against it, not a widened literal. */
interface LaunchRequestBody {
  command: string;
  paneId?: string;
  requestId: string;
}

/**
 * A quick launch of a row. The request id is minted per tap unless the caller names one, so the bridge
 * answers a repeat of it with the first pane and never starts a second agent (M100 spec 04).
 */
export function launch(command: string, besidePaneId?: string, scope?: Scope, requestId: string = mintRequestId()): Promise<CreateResponse> {
  const body: LaunchRequestBody = { command, requestId };
  if (besidePaneId !== undefined) body.paneId = besidePaneId;
  return req<CreateResponse>(withScope("/api/launch", scope), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * What the New page starts (ADR 0091): a `launchers.toml` row by its command, an agent by its id,
 * or a plain shell. Exactly one, which is what the bridge checks first.
 */
export type StartWhat =
  | { kind: "row"; command: string }
  | { kind: "harness"; id: string }
  | { kind: "shell" }
  /** A starter a durable program offers, by its id (ADR 0102). It takes no text and never starts on a branch's folder. */
  | { kind: "starter"; id: string }
  /** A one-off line the person typed, or took from the machine's history (ADR 0095). Never on a branch. */
  | { kind: "run"; line: string };

/** What can start on a new worktree: everything but a one-off line (`launch.run_no_branch`). */
export type BranchableWhat = Exclude<StartWhat, { kind: "run" }>;

/** POST /api/launch's body from the New page. A named contract so `startLaunch` infers against it, and a test reads it. */
export interface StartLaunchBody {
  command?: string;
  harness?: string;
  shell?: true;
  starter?: string;
  cwd?: string;
  /** The pane whose space this opens a new tab in (the route's own `paneId` field). Absent: a new space. */
  paneId?: string;
  /** An added account's id (M101). Sent only with `harness`; absent for Default and for every other start. */
  account?: string;
  /** Type the agent's sign-in line instead of the plain start. Only with `harness`. */
  signIn?: true;
  requestId: string;
}

/**
 * POST /api/launch from the New page: one kind, an optional folder, and a request id the phone
 * minted for this intent. A retry with the same id answers the first pane (`replayed: true`).
 * `besidePaneId` starts it as a new TAB in that pane's space instead of a new space; the bridge
 * then takes the pane's folder when none is named. A starter ignores it (it makes no tab by hand).
 */
export function startLaunch(
  what: BranchableWhat,
  opts: { cwd?: string; requestId: string; besidePaneId?: string; account?: string; signIn?: boolean },
  scope?: Scope,
): Promise<CreateResponse> {
  const body: StartLaunchBody = { requestId: opts.requestId };
  if (what.kind === "row") body.command = what.command;
  else if (what.kind === "harness") body.harness = what.id;
  else if (what.kind === "starter") body.starter = what.id;
  else body.shell = true;
  // A starter has no folder: the bridge ignores one, so none is sent.
  if (opts.cwd !== undefined && what.kind !== "starter") body.cwd = opts.cwd;
  if (opts.besidePaneId !== undefined && what.kind !== "starter") body.paneId = opts.besidePaneId;
  // An account and a sign-in belong to an agent started by id; nothing else carries them.
  if (what.kind === "harness" && opts.account !== undefined) body.account = opts.account;
  if (what.kind === "harness" && opts.signIn === true) body.signIn = true;
  return req<CreateResponse>(withScope("/api/launch", scope), { method: "POST", body: JSON.stringify(body) });
}

// ── One-off commands and their history, per machine (ADR 0095) ──────────────────────────────────
//
// A line the person wrote, typed into a fresh shell on that machine. The bridge checks a paired
// device, the operator's `[phone] run` switch and the character rule (200 characters, no control,
// separator or bidi character) before anything runs. A run that works joins that machine's history,
// which `fetchLaunchers` lists as `recentRuns`; running an entry again is this same call. A `scope`
// with `host` reaches that member through the lead's ordinary forward.

/** POST /api/launch's body for a one-off run. A named contract so `startRun` infers against it. */
interface StartRunBody {
  run: string;
  cwd?: string;
  paneId?: string;
  requestId: string;
}

/**
 * POST /api/launch `{ run }`. `requestId` is minted per intent (`mintRequestId`): a retry with it
 * answers the first pane (`replayed: true`) and runs nothing. The answer's `noPrompts` says whether
 * the line carries a flag known to skip permission prompts. Refusals: `launch.no_device`,
 * `launch.run_off`, `launch.bad_line` (`detail.problem`, `detail.max`), `launch.bad_folder`,
 * `launch.folder_missing`.
 */
export function startRun(line: string, opts: { cwd?: string; requestId: string; besidePaneId?: string }, scope?: Scope): Promise<CreateResponse> {
  const body: StartRunBody = { run: line, requestId: opts.requestId };
  if (opts.cwd !== undefined) body.cwd = opts.cwd;
  if (opts.besidePaneId !== undefined) body.paneId = opts.besidePaneId;
  return req<CreateResponse>(withScope("/api/launch", scope), { method: "POST", body: JSON.stringify(body) });
}

/**
 * POST /api/launch/check: what a typed line would be, before it runs. A read, forwarded with `?host=`:
 * it runs nothing and stores nothing, and the answer is that machine's own scan. `problem` is the
 * character rule's refusal; `noPrompts` says whether the line skips permission prompts, which the
 * history can only say after a first run (ADR 0095, amendment).
 */
export function checkRun(line: string, scope?: Scope): Promise<LaunchCheckResponse> {
  return req<LaunchCheckResponse>(withScope("/api/launch/check", scope), {
    method: "POST",
    body: JSON.stringify({ run: line }),
  });
}

/** POST /api/launch/recent/remove: remove one line from that machine's history. */
export function removeRecentRun(line: string, scope?: Scope): Promise<RecentRunsResponse> {
  return req<RecentRunsResponse>(withScope("/api/launch/recent/remove", scope), {
    method: "POST",
    body: JSON.stringify({ line }),
  });
}

/** POST /api/launch/recent/clear: remove every line from that machine's history. */
export function clearRecentRuns(scope?: Scope): Promise<RecentRunsResponse> {
  return req<RecentRunsResponse>(withScope("/api/launch/recent/clear", scope), { method: "POST", body: "{}" });
}

/** What GET /api/sent is asked (M61). Every field but `scope` narrows the answer. */
export interface SentQuery {
  scope: SentScope;
  /** Exact folder match, absolute. Applied before repeats merge. */
  cwd?: string;
  /** Every whitespace-separated word must appear in the line, case-insensitive. */
  q?: string;
  /** 1 to 200; the bridge defaults to 50. */
  limit?: number;
  /** Epoch ms: only records older than this, for the next page. */
  before?: number;
}

/**
 * GET /api/sent: the shell lines sent through Collie, newest first (M61). `scope: "here"` reads the
 * machine `scope.host` names (the lead when it names none). `scope: "all"` is asked of the lead
 * alone, which merges its crew, so the pane's host is NOT sent with it. The session is never sent: a record belongs to a machine.
 * A bridge older than Sent answers 404, which throws as an `ApiError` the sheet reads as "old".
 */
export function getSent(query: SentQuery, scope?: Scope, signal?: AbortSignal): Promise<SentAnswer> {
  const params = new URLSearchParams({ scope: query.scope });
  if (query.cwd !== undefined) params.set("cwd", query.cwd);
  if (query.q !== undefined && query.q.trim() !== "") params.set("q", query.q.trim());
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.before !== undefined) params.set("before", String(query.before));
  const target = query.scope === "all" ? undefined : hostOnly(scope);
  return req<SentAnswer>(withScope(`/api/sent?${params.toString()}`, target), { signal });
}

/** POST /api/sent/remove: forget every record of one line on the machine `scope.host` names. */
export function removeSent(id: string, scope?: Scope): Promise<SentWriteResponse> {
  return req<SentWriteResponse>(withScope("/api/sent/remove", hostOnly(scope)), {
    method: "POST",
    body: JSON.stringify({ id, requestId: mintRequestId() }),
  });
}

/** POST /api/sent/clear: empty the record of the machine `scope.host` names. */
export function clearSent(scope?: Scope): Promise<SentWriteResponse> {
  return req<SentWriteResponse>(withScope("/api/sent/clear", hostOnly(scope)), {
    method: "POST",
    body: JSON.stringify({ requestId: mintRequestId() }),
  });
}

/** A record belongs to a machine, not to a Herdr session: the session is never sent with a Sent write. */
function hostOnly(scope?: Scope): Scope | undefined {
  const { host } = normalizeScope(scope);
  return host === undefined ? undefined : { host };
}

/**
 * GET /api/worktree/plan — what a branch from `cwd` would be (ADR 0093). A read, answered by the
 * machine the scope names (a crew forwards it, ADR 0126). `branch` and `parent` add the folder answers.
 */
export function planWorktree(query: { cwd: string; branch?: string; parent?: string }, scope?: Scope): Promise<WorktreePlanResponse> {
  const params = new URLSearchParams({ cwd: query.cwd });
  if (query.branch !== undefined && query.branch !== "") params.set("branch", query.branch);
  if (query.parent !== undefined && query.parent !== "") params.set("parent", query.parent);
  return req<WorktreePlanResponse>(withScope(`/api/worktree/plan?${params.toString()}`, scope));
}

/**
 * GET /api/worktree/folder — this machine's "Worktree folder" setting (ADR 0093 note). A read answered
 * by the machine the scope names: a crew forwards it, so each machine has its own value.
 */
export function fetchWorktreeFolder(scope?: Scope): Promise<WorktreeFolderSettingResponse> {
  return req<WorktreeFolderSettingResponse>(withScope("/api/worktree/folder", scope));
}

/** POST /api/worktree/folder/set's body. `null` clears the setting. */
interface WorktreeFolderBody {
  dir: string | null;
}

/**
 * POST /api/worktree/folder/set — save the folder (or clear it with `null`) on the machine the scope
 * names. A folder the bridge's rule refuses answers `{ ok: false, code }` with nothing stored.
 */
export function setWorktreeFolder(
  dir: string | null,
  scope?: Scope,
): Promise<WorktreeFolderSettingResponse | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail }> {
  const body: WorktreeFolderBody = { dir };
  return req(withScope("/api/worktree/folder/set", scope), { method: "POST", body: JSON.stringify(body) });
}

/** POST /api/worktree's body. A named contract so `createWorktreeAt` infers against it. */
interface WorktreeAtBody {
  cwd: string;
  branch: string;
  base: WorktreeBaseChoice;
  folder: WorktreeFolderChoice;
  requestId: string;
  harness?: string;
  /** An agent row (an operator's with a harness, or one a phone added): the allowlisted line. */
  command?: string;
  shell?: true;
  /** An added account's id (M101). Sent only with `harness`. */
  account?: string;
}

/**
 * POST /api/worktree — a new branch in its own folder from the folder `cwd` names, opened as a
 * space, with an agent or a shell in it (ADR 0093). Made on the machine the scope names (ADR 0126).
 */
export function createWorktreeAt(
  ask: {
    cwd: string;
    branch: string;
    base: WorktreeBaseChoice;
    folder: WorktreeFolderChoice;
    requestId: string;
    what: BranchableWhat;
    account?: string;
  },
  scope?: Scope,
): Promise<WorktreeCreateResponse> {
  const body: WorktreeAtBody = { cwd: ask.cwd, branch: ask.branch, base: ask.base, folder: ask.folder, requestId: ask.requestId };
  if (ask.what.kind === "harness") {
    body.harness = ask.what.id;
    if (ask.account !== undefined) body.account = ask.account;
  } else if (ask.what.kind === "row") body.command = ask.what.command;
  else body.shell = true;
  return req<WorktreeCreateResponse>(withScope("/api/worktree", scope), {
    method: "POST",
    body: JSON.stringify(body),
    timeoutMs: WORKTREE_TIMEOUT_MS,
  });
}

/**
 * Whether a Start that threw may still have happened on the host (ADR 0091). A refusal (a 4xx) is an
 * answer: nothing ran. So is a crew member that was never reached (503 `host_unreachable`,
 * `host_incompatible`). Everything else, a transport failure, a timeout, a 5xx or the crew's 504
 * `write_outcome_unknown`, says nothing about the host, so the phone must not guess.
 */
export function outcomeUnknown<TThrown>(thrown: TThrown): boolean {
  if (!(thrown instanceof ApiError)) return true;
  if (thrown.status < 500) return false;
  const code = thrown.fields?.code;
  return !(thrown.status === 503 && (code === "host_unreachable" || code === "host_incompatible"));
}

/**
 * GET /api/launchers — THIS scope's own host's launcher rows, read live off its `launchers.toml`.
 * Never cached alongside `/api/config`: rows must come from the host that runs them, and the
 * operator file is read live on the bridge, so this is fetched on mount and again whenever the
 * scope changes (lib/operator-config.ts's `useLaunchers`).
 */
export function fetchLaunchers(scope?: Scope): Promise<LaunchersResponse> {
  return req<LaunchersResponse>(withScope("/api/launchers", scope));
}

// ── Accounts (M101) ──────────────────────────────────────────────────────────────────────────────
//
// A second login for an agent, kept as a folder. The list lives on the machine that holds the folders.

/**
 * GET /api/accounts — THIS scope's own machine's accounts, forwarded on `?host=` (the New page reads
 * the chosen machine's). A 404 (`accounts.unavailable`) means the machine offers none: the app hides
 * the feature (lib/accounts.ts).
 */
export async function fetchAccounts(scope?: Scope): Promise<AccountsBody> {
  const body = await req<Partial<AccountsBody> | null>(withScope("/api/accounts", scope));
  // A 200 whose body has no usable accounts list (an older or newer bridge, a proxy's page) is a failed read,
  // never a body: every caller reads `.accounts` and would throw on it. The list's other two parts may be missing.
  if (body === null || !Array.isArray(body.accounts)) throw new Error("/api/accounts answered without an accounts list");
  return { harnesses: Array.isArray(body.harnesses) ? body.harnesses : [], accounts: body.accounts, found: Array.isArray(body.found) ? body.found : [] };
}

/**
 * POST /api/accounts — add one account on the machine the lead answers for. `requestId` is minted per
 * add (`mintRequestId`). The write gate checks the device; a refusal carries an `accounts.*` code.
 */
export function addAccount(ask: AddAccountAsk, requestId: string): Promise<{ account: AccountRow }> {
  return req<{ account: AccountRow }>("/api/accounts", {
    method: "POST",
    body: JSON.stringify({ ...ask, requestId }),
  });
}

/** POST /api/accounts/remove — forget one added account's label. The folder, its links and its login stay. */
export function removeAccount(id: string, requestId: string): Promise<{ ok: true }> {
  return req<{ ok: true }>("/api/accounts/remove", {
    method: "POST",
    body: JSON.stringify({ requestId, id }),
  });
}

// ── Rows a phone adds for the crew (ADR 0094, amended by ADR 0127 point 4) ───────────────────────
//
// A row a phone adds is the LEAD's, so it serves every machine of the crew. None of the three takes a
// scope: they carry no `host` and no `session`, and the lead answers them from its own store. A page
// that names a member still shows the member as where the first run lands, but the write never goes
// there. All three are writes on the write gate.

/** What "Add your own" sends: a recipe the bridge builds, or a line typed by hand. */
export type AddLauncherAsk =
  | { recipe: { harness: string; options: string[] }; label?: string }
  | {
      text: string;
      kind: "agent" | "command";
      /** Required for an agent line: which harness reads it. */
      harness?: string;
      /** The person's own tick: an alias hides its flags. */
      noPrompts?: boolean;
      label?: string;
    };

/**
 * POST /api/launchers/added. `requestId` is a UUID minted per add (`mintRequestId`); a retry with the
 * same id answers the stored row with `replayed: true` and adds nothing.
 */
export function addLauncher(ask: AddLauncherAsk, requestId: string): Promise<AddedLauncherResponse> {
  return req<AddedLauncherResponse>("/api/launchers/added", {
    method: "POST",
    body: JSON.stringify({ ...ask, requestId }),
  });
}

/** POST /api/launchers/added/remove — remove one row a phone added, from the lead's list. */
export function removeAddedLauncher(id: string): Promise<{ ok: true; removed: number }> {
  return req<{ ok: true; removed: number }>("/api/launchers/added/remove", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
}

/** POST /api/launchers/added/rename — a new label for one row a phone added. */
export function renameAddedLauncher(id: string, label: string): Promise<AddedLauncherResponse> {
  return req<AddedLauncherResponse>("/api/launchers/added/rename", {
    method: "POST",
    body: JSON.stringify({ id, label }),
  });
}

/**
 * GET /api/folders — THIS scope's own host's folder list for the New page (#289), off that
 * machine's `folders.json`. Session-scoped only so `?host=` reaches the machine whose folders they
 * are; the list itself is one per machine. Read when the page opens and when its chosen machine
 * changes (lib/folders.ts), never polled and never part of the snapshot.
 */
export function fetchFolders(scope?: Scope): Promise<FoldersResponse> {
  return req<FoldersResponse>(withScope("/api/folders", scope));
}

/**
 * GET /api/folders/browse — the sub-folders of the folder the New page's Folder field names, on THIS
 * scope's host (#467). `text` is the field as typed: the bridge resolves it with the New page's own
 * rule, walks up to the nearest folder that exists, and answers the rest as a name filter. Read with
 * the Files view's bound and gate (ADR 0083), so it answers as a Files read does: `unknown-path` for
 * a text it will not browse, `stale` for a machine that predates the route, the two 403s for a device
 * the gate refuses.
 */
export function fetchFolderBrowse(text: string, scope?: Scope, signal?: AbortSignal): Promise<FilesAnswer<FolderBrowseResponse>> {
  const q = text === "" ? "" : `?${new URLSearchParams({ path: text }).toString()}`;
  return filesRead<FolderBrowseResponse>(`/api/folders/browse${q}`, scope, signal);
}

/**
 * GET /api/folders/complete — the New page's Folder field completion while a person types, on THIS
 * scope's host: the sub-folder names of the folder before the text's last `/` that match the text after
 * it (bridge/folder-browse.ts `completeFolders`). Names only. Read on the browser's gate, so it answers
 * as a Files read does: a body (an empty one for every refusal past the gate), `stale` for a machine
 * that predates the route, and the two 403s for a device the gate refuses. The field shows a list for a
 * body with names and nothing for anything else.
 */
export function fetchFolderComplete(text: string, scope?: Scope, signal?: AbortSignal): Promise<FilesAnswer<FolderCompleteResponse>> {
  return filesRead<FolderCompleteResponse>(`/api/folders/complete?${new URLSearchParams({ path: text }).toString()}`, scope, signal);
}

/** POST /api/folders/star body — a named contract so `starFolder` infers against it. */
interface StarFolderBody {
  folder: string;
  starred: boolean;
}

/**
 * POST /api/folders/star — star (`true`) or unstar (`false`) one folder on THIS scope's host. The
 * bridge refuses a folder that is not already in its lists, so the page only ever sends one it read.
 * Answers the whole new list, so the page redraws from the bridge's word rather than guessing.
 */
export function starFolder(folder: string, starred: boolean, scope?: Scope): Promise<FoldersResponse> {
  const body: StarFolderBody = { folder, starred };
  return req<FoldersResponse>(withScope("/api/folders/star", scope), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * GET /api/cache-rules — the catalog behind every cache chip on THIS host, plus its applied overrides.
 *
 * Fetched once per boot, lazily, the first time a cache sheet is opened: the catalog only moves on a
 * release or a `cache-rules.toml` edit, and the route is ETagged, so a re-ask costs a 304. NOT scoped
 * and deliberately not forwarded across the crew link — a peer may hold its own override, so quoting
 * this catalog for a peer's number would cite a page that peer never read. The sheet on a peer's pane
 * says where the number was read instead.
 */
export function fetchCacheRules(): Promise<CacheRulesResponse> {
  return req<CacheRulesResponse>("/api/cache-rules");
}

/**
 * The bridge's startup config: push setup, the build id, the operator's own rows, and the
 * multiplexer's declared capabilities (M10/06 — read them through lib/mux-capability.ts, never by
 * reaching into `mux.name`).
 *
 * Read once per page load by lib/operator-config.ts, which is the only caller that should exist:
 * every field here is startup-resolved on the bridge, so a second channel would be a second answer
 * to the same question.
 *
 * `scope` names ONE MEMBER of the crew, and then the only field that differs is `mux`: the lead
 * answers that member's own capability declaration, from what its last `hello` taught it, and every
 * other field stays the lead's own (M22/03). It is NOT forwarded to the member, so this read cannot
 * make the lead dial a machine. Absent, which is every solo install and every lead-scoped read, puts
 * nothing on the wire and gets the byte-identical body it always did.
 */
export function fetchConfig(scope?: Scope): Promise<BridgeConfig> {
  // A poll read: the connection strip's probe asks it while the strip is red.
  return req<BridgeConfig>(withScope("/api/config", scope), { timeoutMs: POLL_TIMEOUT_MS });
}

/** Register push through the same timeout, authentication and error handling as the other APIs. */
export function registerPushSubscription(body: SubscribeBody): Promise<void> {
  return req<void>("/api/subscribe", { method: "POST", body: JSON.stringify(body) });
}

/**
 * Set (or clear) the global notification snooze. `snoozedUntil` is an epoch-ms deadline; `null`
 * resumes immediately. Affects every device — it's a quiet-hours switch, not a per-device toggle.
 */
export function setSnooze(snoozedUntil: number | null): Promise<{ snoozedUntil: number | null }> {
  return req<{ snoozedUntil: number | null }>("/api/notifications/snooze", {
    method: "POST",
    body: JSON.stringify({ snoozedUntil }),
  });
}

/** Fetch the bridge-wide notification-type preferences (which agent statuses push). */
export function getNotifyPrefs(): Promise<NotifyPrefs> {
  return req<NotifyPrefs>("/api/notifications/prefs");
}

/**
 * Update the notification-type preferences with a partial patch (only the keys you send change).
 * Bridge-wide — it affects every device, like the snooze. Returns the merged prefs.
 */
export function setNotifyPrefs(patch: Partial<NotifyPrefs>): Promise<NotifyPrefs> {
  return req<NotifyPrefs>("/api/notifications/prefs", {
    method: "POST",
    body: JSON.stringify(patch),
  });
}

/**
 * Clear every notification: what opening every pane of this collie does, in one request. The bridge
 * marks every pane seen (ADR 0003) and retracts every finished alert; a pane still blocked on you
 * keeps its alert. Bridge-wide like the snooze, and never forwarded. Answers the slots it cleared,
 * for lib/clear-notifications.ts to zero on this device.
 */
export function clearNotifications(): Promise<NotificationsClearResponse> {
  return req<NotificationsClearResponse>("/api/notifications/clear", { method: "POST" });
}

/**
 * One pane's place in the prompt-cache watch list (ADR 0042).
 *
 * The scope names the machine the PANE lives on; the preference itself always lands on the collie this
 * phone is talking to, because that is the only machine holding a push subscription. So this call is
 * never forwarded, and `?host=` here is an argument rather than an address.
 */
export function getCacheWatch(paneId: string, scope?: Scope): Promise<CacheWatchState> {
  return req<CacheWatchState>(withScope(`/api/notifications/cache-watch?pane=${encodeURIComponent(paneId)}`, scope));
}

/** Switch this pane's warning on or off. Returns the same body the read returns, after the write. */
export function setCacheWatch(paneId: string, on: boolean, scope?: Scope): Promise<CacheWatchState> {
  return req<CacheWatchState>(
    withScope(`/api/notifications/cache-watch?pane=${encodeURIComponent(paneId)}`, scope),
    { method: "POST", body: JSON.stringify({ on }) },
  );
}

/** The whole bridge's watch list, for the Settings card. Not one pane's, and not scoped. */
export function getCacheWatchList(): Promise<CacheWatchListResponse> {
  return req<CacheWatchListResponse>("/api/notifications/cache-watch/list");
}

/**
 * Drop one entry by its opaque id, and get the list back.
 *
 * The id is the only address removal has: an entry whose pane is gone cannot be un-watched by the
 * per-pane call, which needs a live `(host, session, paneId)`.
 */
export function forgetCacheWatch(id: string): Promise<CacheWatchListResponse> {
  return req<CacheWatchListResponse>("/api/notifications/cache-watch/forget", {
    method: "POST",
    body: JSON.stringify({ id }),
  });
}

/**
 * Force an immediate upstream update check and return the fresh UpdateInfo. Read-level gated (same
 * auth basis as the prefs/snooze POSTs) and takes no body. The bridge otherwise only checks every
 * few hours, so this can take a beat — it rides the mutation timeout budget like the other POSTs.
 */
export function checkForUpdates(): Promise<UpdateInfo> {
  return req<UpdateInfo>("/api/update/check", { method: "POST" });
}

/**
 * The update card's read: the same status the snapshot carries, plus the PREFLIGHT that decides
 * whether the update button is live and what it says when it is not (M15/05).
 *
 * A GET, and read-gated: it starts nothing and takes no upstream look, so it is safe to poll. The
 * preflight behind it is cached on the bridge, so polling it costs one `collie update --check` a
 * minute at most.
 */
export function fetchUpdateState(signal?: AbortSignal, timeoutMs?: number): Promise<UpdateCheckResponse> {
  return req<UpdateCheckResponse>("/api/update/check", { signal, timeoutMs });
}

/**
 * Start an update — one tap plus one confirm, and this is what the confirm sends.
 *
 * `target` is the version the operator READ about on the card. The bridge refuses if that is no
 * longer what it would install, so a card left open overnight cannot consent to a version nobody
 * read about. `major` is the second consent, and only a major crossing takes one (ADR 0020).
 *
 * WRITE-gated, exactly like typing into a pane. A refusal is a throw carrying the bridge's own code
 * (`update.in_progress`, `update.preflight_red`, `update.major_confirm_required`, …) — the caller
 * renders it through `lib/api-error-message.ts` like every other refusal.
 */
/** The body `POST /api/update` takes. Named, so `peersOnly` has an owner rather than being widened
 *  in at the call site — and so a bridge that predates the field is simply never sent it. */
interface UpdateStartBody {
  confirm: true;
  target: string;
  major: boolean;
  peersOnly?: true;
}

export function startUpdate(a: {
  target: string;
  major: boolean;
  /**
   * "Retry crew update": a new run whose only legs are the peers (M16/04). Sent only when true, so
   * the ordinary confirm's body is byte-identical to the one that shipped and a bridge that does
   * not know the field yet is never handed it.
   */
  peersOnly?: boolean;
}): Promise<UpdateStartResponse> {
  const body: UpdateStartBody = { confirm: true, target: a.target, major: a.major };
  if (a.peersOnly === true) body.peersOnly = true;
  return req<UpdateStartResponse>("/api/update", { method: "POST", body: JSON.stringify(body) });
}

/**
 * Roll back to the build kept on disk (M60 spec 01): `collie update --rollback`, behind the same
 * confirm and the same write gate as an update. `target` is the version the confirm sheet named, so a
 * sheet left open over a prune or a second rollback cannot consent to another build. `requestId` is
 * a UUID minted per confirm; the bridge makes it the run id, and a retry with the same id gets the
 * same receipt rather than a second rollback.
 */
export function startRollback(a: { target: string; requestId: string }): Promise<RollbackStartResponse> {
  return req<RollbackStartResponse>("/api/update/rollback", {
    method: "POST",
    body: JSON.stringify({ confirm: true, target: a.target, requestId: a.requestId }),
  });
}

/**
 * Set this machine's release line (M60 spec 01). The switch installs nothing: the answer is the saved
 * record, and the next check offers what the new line offers. One request id per tap, so a retried
 * request answers with the same receipt.
 */
export function setReleaseLine(a: { line: ReleaseLine; requestId: string }): Promise<ReleaseLineReceipt> {
  return req<ReleaseLineReceipt>("/api/update/line", {
    method: "POST",
    body: JSON.stringify({ line: a.line, requestId: a.requestId }),
  });
}

/**
 * The anonymous install count's state (M86 spec 02): on or off, which switch decided, and the exact
 * message the next ping would send. A read-gated GET that sends nothing.
 */
export function fetchTelemetry(signal?: AbortSignal): Promise<TelemetryView> {
  return req<TelemetryView>("/api/telemetry", { signal });
}

/**
 * Set this machine's install-count switch from the phone (M86 spec 02). The answer is the state the
 * machine now holds, which the card shows as it is. One request id per tap, reused on a retry of the
 * same tap, so a repeated request answers with the same receipt.
 */
export function setTelemetry(a: { setting: TelemetrySetting; requestId: string }): Promise<TelemetryReceipt> {
  return req<TelemetryReceipt>("/api/telemetry", {
    method: "POST",
    body: JSON.stringify({ setting: a.setting, requestId: a.requestId }),
  });
}

/**
 * One trouble signal (M86 spec 05): a trouble card showed, and the bridge counts it for its next ping.
 * Fire and forget, through the transport below the busy signal: a count is no tap of the person's, so
 * the progress bar never shows it. The bridge answers 204 whether or not it counted.
 */
export async function postTroubleSignal(signal: TroubleSignal, where?: { readonly paneId: string; readonly session?: string | undefined }): Promise<void> {
  // `pane` and `session` only tell the bridge which of its own panes to ask whether it is linked. The
  // bridge uses them once and neither stores nor sends them.
  const body: TroubleSignal & { pane?: string; session?: string } = { ...signal };
  if (where !== undefined) body.pane = where.paneId;
  if (where?.session !== undefined) body.session = where.session;
  await doReq<undefined>("/api/telemetry/trouble", { method: "POST", body: JSON.stringify(body) });
}

/**
 * The composer diagnostic: the heights a phone measured when its reply box sat below the screen
 * (lib/composer-offscreen.ts). Numbers, booleans and enums only; the bridge keeps it in one local file and
 * refuses anything else. Fire and forget, through the transport below the busy signal, and a failure is
 * ignored: this is a measurement, not something a person asked for.
 */
export async function postComposerDiag(record: ComposerDiagRecord): Promise<void> {
  try {
    await doReq<undefined>("/api/diag/composer", { method: "POST", body: JSON.stringify(record) });
  } catch {
    // Nothing to do: an older bridge answers 404, an offline phone throws, and neither is a person's problem.
  }
}

/**
 * The push picture trace (lib/push-picture-trace.ts): the worker's last verdict and the two builds. A fixed
 * list and build ids only; the bridge writes one log line and keeps nothing. Fire and forget, like the
 * composer diagnostic: an older bridge answers 404, an offline phone throws, neither is a person's problem.
 */
export async function postPushPictureDiag(report: PushPictureReport): Promise<void> {
  try {
    await doReq<undefined>("/api/diag/push-picture", { method: "POST", body: JSON.stringify(report) });
  } catch {
    // Nothing to do.
  }
}

/**
 * "Go back now" (M60 spec 01): from an Edge build down to the Stable release the bridge offered as
 * `back`. The one downgrade a person starts from here besides a rollback. The request id becomes the
 * run id, as on a rollback.
 */
export function startGoBack(a: { target: string; requestId: string }): Promise<GoBackStartResponse> {
  return req<GoBackStartResponse>("/api/update/back", {
    method: "POST",
    body: JSON.stringify({ confirm: true, target: a.target, requestId: a.requestId }),
  });
}

/** "Remind me next digest" — the card's dismiss. Not a mute: the banner keeps showing. */
export function snoozeUpdate(): Promise<UpdateInfo> {
  return req<UpdateInfo>("/api/update/snooze", { method: "POST" });
}

/**
 * The update band was closed, for the version it named — the band's own dismiss (M17/08).
 *
 * The version goes to the BRIDGE rather than to this browser's storage, so the decision holds
 * wherever the band is read next. `scope` says WHICH band: `offer` is a release available on this
 * machine, and closing it snoozes the digest for that version too; `crew` is the quiet notice about
 * a machine a package manager owns, and closing it touches no push. Not a mute either way — a newer
 * version is a different fact and raises the band again.
 */
export function dismissUpdate(version: string, scope: DismissScope = "offer"): Promise<UpdateInfo> {
  return req<UpdateInfo>("/api/update/dismiss", {
    method: "POST",
    body: JSON.stringify({ version, scope }),
  });
}

/**
 * The run record from the STANDBY door (`GET /standby/update`), for the window in which the front
 * door is not answering because the update is restarting it.
 *
 * Same-origin, because that is the deployment this can help in: a failover proxy publishes
 * `/standby/*` beside the app (CREW_PROTOCOL.md §18.15, and `lib/sw-routes.ts` keeps the service
 * worker's hands off it). Everywhere else it simply fails, which is exactly what the caller already
 * handles — the card treats a failed poll during `restarting` as expected either way.
 */
export function fetchStandbyRun(signal?: AbortSignal): Promise<UpdateRun> {
  return req<UpdateRun>("/standby/update", signal ? { signal } : undefined);
}

// ── Device pairing ───────────────────────────────────────────────────────────────────────────────

/** A successful claim (the token, returned exactly once) or the bridge's named reason for refusing. */
export type PairResult =
  | { ok: true; token: string; label: string }
  | { ok: false; reason: PairFailure };

/**
 * A refused claim is a NORMAL answer, not a transport failure — the operator mistyped a code, or
 * never minted one — so it is recovered into a value the pairing card can render a sentence for,
 * exactly like the reply/keys 409. Anything other than a well-formed 400 still throws.
 */
const PAIR_FAILURES: readonly PairFailure[] = [
  "no-pending",
  "expired",
  "exhausted",
  "bad-code",
  "duplicate-label",
  "bad-request",
];

const recoverPairFailure: Recover<{ ok: false; reason: PairFailure }> = (status, detail) => {
  // The identity gate refuses BEFORE the claim, as a bare-text 403 from `checkAccess` (#512): on
  // loopback no `tailscale serve` injects the login header, so this is the answer a host-local
  // browser gets. It is a named refusal with a remedy, not a transport failure — recover it like
  // the 400s, or the card collapses it into "couldn't reach the bridge" and the operator retries
  // a code that was never tried. A JSON spelling is read too, so a bridge that starts coding
  // this refusal needs no second client change.
  if (status === 403) {
    const text = detail.trim();
    if (text === "identity required" || text === "identity not trusted") {
      return { ok: false, reason: "identity-required" };
    }
    const body = parseJsonObject(detail);
    const named = body ? (asJsonString(body.error) ?? asJsonString(body.code)) : undefined;
    if (named === "identity-required" || named === "pairing.identity_required") {
      return { ok: false, reason: "identity-required" };
    }
    return null;
  }
  if (status !== 400) return null;
  // A non-JSON 400 body, or one with no `error` string, falls through to the usual ApiError.
  const body = parseJsonObject(detail);
  if (!body) return null;
  const named = asJsonString(body.error);
  if (named === undefined) return null;
  // A refusal this build doesn't know the name of is still a refusal, not a transport failure: it
  // reads as the bridge's own catch-all so the card says something actionable. (Left as the raw
  // string, `failureText`'s exhaustive switch returned `undefined` and the card said nothing.)
  return { ok: false, reason: PAIR_FAILURES.find((f) => f === named) ?? "bad-request" };
};

/**
 * Claim the code `bin/collie pair` printed on the host and enrol this device under `label`.
 *
 * The bootstrap: same-origin gated like every other POST, but deliberately gated by NEITHER the
 * pairing nor the device-header check — it is the one door an unpaired phone can walk through. The
 * token in the reply exists exactly once; store it (lib/pairing.ts) or lose it.
 */
export async function pairDevice(code: string, label: string): Promise<PairResult> {
  const res = await req<{ token: string; label: string } | { ok: false; reason: PairFailure }>(
    "/api/pair",
    { method: "POST", body: JSON.stringify({ code, label }) },
    recoverPairFailure,
  );
  return "token" in res ? { ok: true, token: res.token, label: res.label } : res;
}

// ── Pairing with a phone (ADR 0139) ─────────────────────────────────────────────────────────────
//
// The new device asks (`POST /api/pair/request`), shows the code and a QR to the approver page, and
// polls with the secret only it holds. A paired browser opens the QR, reads the request and answers
// it by tapping one of three codes. Every refusal the screens name is recovered into a value here, so
// the screens switch on a state and never parse a body.

/** The header the poll secret rides in. Never the URL: a URL lands in logs and history. */
export const PAIR_POLL_HEADER = "x-collie-pair-poll";

/** A started request, or why none was started. */
export type PairRequestStart =
  | { ok: true; publicId: string; pollSecret: string; code: string; expiresInMs: number }
  | { ok: false; reason: "no-approver" }
  | { ok: false; reason: "rate-limited"; retryAfterSeconds: number }
  /** Refused before pairing by the bridge's access check (host, origin or identity). Pairing cannot fix it. */
  | { ok: false; reason: "refused" };

/** What the poll found. `gone` is an id the bridge does not know (or a wrong secret: it says the same). */
export type PairRequestPoll =
  | { state: "waiting"; expiresInMs: number }
  | { state: "approved"; token: string; label: string }
  | { state: "refused" }
  | { state: "expired" }
  | { state: "gone" };

/** The network class a request came from, as the bridge names it (bridge/pair-audit.ts). */
export type PairRoute = "loopback" | "tailnet" | "lan" | "internet" | "unknown";

/** What the approver sees of an open request, or why it cannot answer it. */
export type PairApproval =
  | {
      state: "open";
      browser: string | null;
      os: string | null;
      /** The class of the socket the asker came in by: the kernel's, the one fact here. */
      route: PairRoute;
      /**
       * The class a front door on the bridge's machine passed on (`X-Forwarded-For`), or null. A claim:
       * a local program can write that header too, so the page never states it as fact.
       */
      claimed: PairRoute | null;
      choices: readonly string[];
      expiresInMs: number;
      /** When the approver's own access ends, and so the new device's with it; null for no end. */
      endsAt: number | null;
    }
  | { state: "gone" }
  | { state: "answered" }
  /** The bridge refused this browser as an approver: no token, a read-only credential, or not allowlisted. */
  | { state: "forbidden" };

/** The bridge's answer to the approver's tap. */
export type PairApproveResult =
  | { state: "approved"; label: string }
  | { state: "refused"; reason: "wrong-code" | "refused" }
  | { state: "gone" }
  | { state: "answered" }
  | { state: "bad-label" }
  | { state: "forbidden" };

const PAIR_ROUTES: readonly PairRoute[] = ["loopback", "tailnet", "lan", "internet", "unknown"];

function pairRouteOf(value: JsonValue | undefined): PairRoute {
  const named = asJsonString(value);
  return PAIR_ROUTES.find((r) => r === named) ?? "unknown";
}

const errorOf = (detail: string): string | undefined => asJsonString(parseJsonObject(detail)?.error);

/** Ask the bridge for a pairing request. Open to an unpaired browser, like `POST /api/pair`. */
export async function startPairRequest(): Promise<PairRequestStart> {
  const body = await req<JsonObject>(
    "/api/pair/request",
    { method: "POST", body: "{}", provesNothing: true },
    (status, detail) => {
      if (status === 409 && errorOf(detail) === "no-approver") return { [HTTP_STATUS]: 409 };
      if (status === 429) return { [HTTP_STATUS]: 429, retryAfter: asJsonNumber(parseJsonObject(detail)?.retryAfter) ?? 60 };
      if (status === 403) return { [HTTP_STATUS]: 403 };
      return null;
    },
  );
  const status = asJsonNumber(body[HTTP_STATUS]);
  if (status === 409) return { ok: false, reason: "no-approver" };
  if (status === 429) return { ok: false, reason: "rate-limited", retryAfterSeconds: asJsonNumber(body.retryAfter) ?? 60 };
  if (status === 403) return { ok: false, reason: "refused" };
  const publicId = asJsonString(body.publicId);
  const pollSecret = asJsonString(body.pollSecret);
  const code = asJsonString(body.code);
  const expiresInMs = asJsonNumber(body.expiresInMs);
  if (publicId === undefined || pollSecret === undefined || code === undefined || expiresInMs === undefined) {
    throw new ApiError("/api/pair/request → 200 without a request", 200);
  }
  return { ok: true, publicId, pollSecret, code, expiresInMs };
}

/** One poll of a request this browser started. The secret goes in a header, never in the path. */
export async function pollPairRequest(publicId: string, pollSecret: string, signal?: AbortSignal): Promise<PairRequestPoll> {
  const body = await req<JsonObject>(
    `/api/pair/request/${encodeURIComponent(publicId)}`,
    { signal, headers: { [PAIR_POLL_HEADER]: pollSecret } },
    (status) => (status === 404 ? { state: "gone" } : null),
  );
  const state = asJsonString(body.state);
  if (state === "waiting") return { state, expiresInMs: asJsonNumber(body.expiresInMs) ?? 0 };
  if (state === "approved") {
    const token = asJsonString(body.token);
    const label = asJsonString(body.label);
    if (token !== undefined && label !== undefined) return { state, token, label };
  }
  if (state === "refused" || state === "expired" || state === "gone") return { state };
  throw new ApiError(`/api/pair/request → 200 with no known state`, 200);
}

/**
 * End a request this browser started (Cancel, or the block went away). `keepalive`, so it still leaves
 * when the page is being closed. Nothing waits on it: the request runs out on its own anyway.
 */
export async function cancelPairRequest(publicId: string, pollSecret: string): Promise<void> {
  await req<JsonObject>(
    `/api/pair/request/${encodeURIComponent(publicId)}`,
    { method: "DELETE", keepalive: true, provesNothing: true, headers: { [PAIR_POLL_HEADER]: pollSecret } },
    (status) => (status === 404 ? {} : null),
  );
}

/** A 403 from the approver's gate is an answer the page can name, whatever the body said. */
function approverRefusal(status: number, detail: string): JsonObject | null {
  if (status === 404) return { state: "gone" };
  if (status === 409) return { state: "answered" };
  if (status === 403) return { state: "forbidden" };
  if (status === 400 && errorOf(detail) === "bad-label") return { state: "bad-label" };
  return null;
}

/** Read an open request as the approver. Needs this browser's paired token with write access. */
export async function fetchPairApproval(publicId: string, signal?: AbortSignal): Promise<PairApproval> {
  const body = await req<JsonObject>(`/api/pair/approve/${encodeURIComponent(publicId)}`, { signal }, approverRefusal);
  const state = asJsonString(body.state);
  if (state === "gone" || state === "answered" || state === "forbidden") return { state };
  const choices = Array.isArray(body.choices) ? body.choices.flatMap((c) => asJsonString(c) ?? []) : [];
  if (choices.length !== 3) throw new ApiError("/api/pair/approve → 200 without three codes", 200);
  return {
    state: "open",
    browser: asJsonString(body.browser) ?? null,
    os: asJsonString(body.os) ?? null,
    route: pairRouteOf(body.route),
    claimed: body.forwardedFrom === null || body.forwardedFrom === undefined ? null : pairRouteOf(body.forwardedFrom),
    choices,
    expiresInMs: asJsonNumber(body.expiresInMs) ?? 0,
    endsAt: asJsonNumber(body.endsAt) ?? null,
  };
}

/** Answer a request: the tapped code and the new device's name, or `refuse` for "Not my device". */
export async function answerPairApproval(
  publicId: string,
  answer: { code: string; label: string } | { refuse: true },
): Promise<PairApproveResult> {
  const body = await req<JsonObject>(
    `/api/pair/approve/${encodeURIComponent(publicId)}`,
    { method: "POST", body: JSON.stringify(answer) },
    approverRefusal,
  );
  const state = asJsonString(body.state);
  if (state === "approved") return { state, label: asJsonString(body.label) ?? "" };
  if (state === "refused") return { state, reason: asJsonString(body.reason) === "wrong-code" ? "wrong-code" : "refused" };
  if (state === "gone" || state === "answered" || state === "bad-label" || state === "forbidden") return { state };
  throw new ApiError("/api/pair/approve → 200 with no known state", 200);
}

/**
 * The paired-device registry. Read-level, and like every read it needs the token (ADR 0086): an
 * unpaired device learns that it is unpaired from the 403 itself (`isPairingRefusal`).
 */
export function fetchDevices(signal?: AbortSignal): Promise<DevicesResponse> {
  return req<DevicesResponse>("/api/devices", { signal });
}

/**
 * The crew census (`GET /api/crew`). Read-level, like the snapshot — looking at who is in the crew
 * needs no token; changing it is a CLI verb and has no endpoint here at all.
 *
 * Carries NO scope: the question is "what does this collie lead", and only a lead can answer it. A
 * solo collie and a peer both refuse with 404, which the loader reads as "no crew" rather than as a
 * failure — so this throws for that case exactly as it does for any other refusal, and the branch
 * lives at the one call site that knows what a 404 means here (lib/loaders.ts `crewLoader`).
 */
export function fetchCrew(signal?: AbortSignal): Promise<CrewStatusResponse> {
  return req<CrewStatusResponse>("/api/crew", { signal });
}

/**
 * The machines census (`GET /api/machines`): every machine's load now, its alert rules and which
 * rules are firing. Read-level, never forwarded, and carries no scope: a lead (or a solo collie)
 * answers for the whole crew, and a peer refuses with 404, which `machinesLoader` reads as "nothing
 * to show here" rather than as a failure.
 */
export function fetchMachines(signal?: AbortSignal, opts: { spark?: number } = {}): Promise<MachinesResponse> {
  // `?spark=N` adds each row's last N complete minutes for the small charts; without it the answer is
  // the plain census.
  const query = opts.spark === undefined ? "" : `?spark=${opts.spark}`;
  return req<MachinesResponse>(`/api/machines${query}`, { signal });
}

/**
 * One machine's last 24 hours at one point per minute (`GET /api/machines/:id/history`). With
 * `since`, only the minutes starting at or after it: the page reads the day once, then only what it
 * has not seen.
 */
export function fetchMachineHistory(id: string, signal?: AbortSignal, since?: number): Promise<MachineHistoryResponse> {
  const query = since === undefined ? "" : `?since=${Math.max(0, Math.floor(since))}`;
  return req<MachineHistoryResponse>(`/api/machines/${encodeURIComponent(id)}/history${query}`, { signal });
}

/**
 * Replace one machine's alert rules. The body is the WHOLE `MachineAlerts` object: a missing key
 * removes that rule. Returns the rules as the bridge stored them.
 */
export function setMachineAlerts(id: string, alerts: MachineAlerts): Promise<{ alerts: MachineAlerts }> {
  return req<{ alerts: MachineAlerts }>(`/api/machines/${encodeURIComponent(id)}/alerts`, {
    method: "POST",
    body: JSON.stringify(alerts),
  });
}

/**
 * Revoke a paired device by label, returning the registry as it now stands. WRITE-level, so it needs
 * this device's own token — including when the label being revoked IS this device, which is allowed
 * and self-unpairs (the caller drops the local token afterwards).
 */
export function revokeDevice(label: string): Promise<DevicesResponse> {
  return req<DevicesResponse>("/api/devices/revoke", {
    method: "POST",
    body: JSON.stringify({ label }),
  });
}

/**
 * Upload an attachment — an image or a text file; the bridge saves it to a host file and returns the
 * path to reference in a message. Uses multipart/form-data (NOT the JSON `req` helper — the browser
 * sets the boundary). What the host will actually take is `/api/config`'s `upload` block, and
 * lib/attachments.ts is where the phone reads it.
 */
export function uploadFile(paneId: string, file: File, scope?: Scope): Promise<UploadResponse> {
  // Multipart, so it bypasses `req` (the browser sets the boundary) — track it explicitly instead.
  return trackBusy(
    (async () => {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiFetch(withScope(`/api/pane/${encodeURIComponent(paneId)}/upload`, scope), {
        method: "POST",
        body: fd,
        // No content-type: the browser sets the multipart boundary. The XHR marker still applies —
        // an upload refused by a lapsed proxy session must surface as a status, not a redirect.
        headers: { [XHR_HEADER]: XHR_HEADER_VALUE, ...authHeader() },
        signal: withTimeout(undefined, UPLOAD_TIMEOUT_MS),
      });
      if (!res.ok) {
        const detail = await errorDetail(res);
        notePairing("POST", res.status, detail);
        throw new ApiError(`upload → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
      }
      notePairing("POST", res.status);
      // SAFETY: a 200 on `/api/pane/:id/upload` is the bridge's own `UploadResponse` by contract;
      // every non-ok answer threw above.
      return (await res.json()) as UploadResponse;
    })(),
  );
}

/**
 * One transcription attempt. A refusal is a VALUE here, not a throw — see {@link transcribeAudio}.
 *
 * The refusal carries the bridge's `code`/`detail` beside its status: the status alone cannot tell
 * "the recording is empty" from "the recording could not be read" (both 400), which is the reason
 * `bridge/stt/http.ts` codes them separately. `status` stays, because it is still what an OLDER
 * bridge — one that sends no code — is judged by.
 */
export type SttResult =
  | { ok: true; text: string }
  | {
      ok: false;
      status: number;
      error: string | null;
      code?: string;
      detail?: ApiErrorDetail;
    };

/**
 * Send one recorded clip to `POST /api/stt` and get its transcript (ADR 0029).
 *
 * The body is RAW AUDIO BYTES and the `Content-Type` names the container — no multipart envelope,
 * because there is exactly one thing to send (bridge/stt/http.ts says the same from its side). It
 * is pane-agnostic: audio is not terminal state, so no scope goes on the wire.
 *
 * Unlike every other call here it RESOLVES on a refusal instead of throwing. Each failure status
 * earns its own operator-facing sentence (lib/stt.ts `sttErrorMessage`), and a thrown ApiError
 * carries its status only inside a formatted message — so the status is returned as a value, and
 * only a transport failure (offline, timeout) still throws.
 */
export function transcribeAudio(audio: Blob, signal?: AbortSignal): Promise<SttResult> {
  // Announced to the connection-health store for the whole call, and released in the `finally`
  // below on every path — success, refusal, abort. While it is in flight the app stops polling and
  // stops escalating: the link is not failing, it is carrying this (see lib/connection-health).
  beginLongUpload();
  return trackBusy(
    (async () => {
      const res = await apiFetch("/api/stt", {
        method: "POST",
        body: audio,
        headers: {
          // The recorder's own container, which is the one thing the bridge needs in order to name
          // a demuxer. Its codec parameter rides along; the bridge splits it off.
          "content-type": audio.type || "audio/webm",
          [XHR_HEADER]: XHR_HEADER_VALUE,
          ...authHeader(),
        },
        signal: withTimeout(signal, sttTimeoutFor(audio.size, audio.type)),
      });
      const detail = await errorDetail(res);
      notePairing("POST", res.status, res.ok ? undefined : detail);
      const body = parseJsonObject(detail);
      const text = body === undefined ? undefined : asJsonString(body.text);
      if (res.ok && text !== undefined) return { ok: true as const, text };
      const error = body === undefined ? null : (asJsonString(body.error) ?? null);
      // The same fields every other refusal now carries, read off the same body — so the composer's
      // one line can be the translated sentence rather than the bridge's English one.
      const fields = parseApiErrorFields(detail);
      // A 200 whose body is not the documented shape is still a failure, and one the operator can do
      // nothing about — report it as the bridge's own status rather than inventing a transcript.
      return {
        ok: false as const,
        status: res.ok ? 502 : res.status,
        error,
        code: fields?.code,
        detail: fields?.detail,
      };
    })().finally(endLongUpload),
  );
}

// ── WHISTLE: THE MODEL ON THE HOST, AND THE PHONE'S COPY OF IT (ADR 0096) ───────────────────────

/** The whole-request deadline for copying the model to the phone: 17 MB, 30 s over a tailnet, and a
 *  slow cellular link still has to finish. The body is streamed, so this runs until the last byte. */
const STT_MODEL_TIMEOUT_MS = 5 * 60_000;

/** Where the host's copy of the model stands. A read; the poll reads it once a second while it downloads. */
export function fetchWhistleStatus(signal?: AbortSignal): Promise<WhistleStatus> {
  return req<WhistleStatus>("/api/stt/whistle", { signal, timeoutMs: POLL_TIMEOUT_MS });
}

/** Ask the host to download the model (write-gated). Answers `202` while it starts or joins one, `200`
 *  when the model is already there; both carry the status. The bytes arrive on the host's own time. */
export function startWhistleSetup(): Promise<WhistleStatus> {
  return req<WhistleStatus>("/api/stt/whistle", { method: "POST" });
}

/** Remove the model from the host, and the `whistle` provider with it when it was the host's (write-gated). */
export function removeWhistleModel(): Promise<WhistleStatus> {
  return req<WhistleStatus>("/api/stt/whistle", { method: "DELETE" });
}

// ── THE MATH PACK ON THE HOST (ADR 0132) ──────────────────────────────────────────────────────

/** Where the host's math pack stands. A read that fetches nothing on the host; polled while it downloads. */
export function fetchMathPack(signal?: AbortSignal): Promise<MathPackStatus> {
  return req<MathPackStatus>("/api/math", { signal, timeoutMs: POLL_TIMEOUT_MS });
}

/** Ask the host to download the math pack (write-gated): `202` while it runs, `200` when it is there,
 *  `409` when this build has none to offer. Every answer carries the status. */
export function startMathPack(): Promise<MathPackStatus> {
  return req<MathPackStatus>("/api/math", { method: "POST" });
}

/** Remove every math pack from the host (write-gated). */
export function removeMathPack(): Promise<MathPackStatus> {
  return req<MathPackStatus>("/api/math", { method: "DELETE" });
}

// ── THE COMMUNITY THEME REGISTRY ON THE HOST (M59 spec 06) ────────────────────────────────────

/** The host's copy of the community theme list. A read: the host fetches nothing for it. */
export async function fetchThemeRegistry(signal?: AbortSignal): Promise<ThemeRegistryStatus> {
  return registryStatusOf(await req<JsonValue>("/api/themes/registry", { signal }));
}

/** Ask the host to fetch the list once (write-gated). A failed fetch answers 502; read the status again for its word. */
export async function refreshThemeRegistry(): Promise<ThemeRegistryStatus> {
  return registryStatusOf(await req<JsonValue>("/api/themes/registry", { method: "POST" }));
}

/** The status checked for its shape (F11): a body that is not one fails as a broken read does. */
function registryStatusOf(value: JsonValue): ThemeRegistryStatus {
  const status = readRegistryStatus(value);
  if (status === undefined) throw new Error("the host's theme list status is not an object");
  return status;
}

// ── THE HOST'S SPEECH PROVIDER (ADR 0097) ─────────────────────────────────────────────────────

/** Which provider the host runs, who set it, and which of the two choices Settings may make. A read. */
export function fetchSttHost(signal?: AbortSignal): Promise<SttHostStatus> {
  return req<SttHostStatus>("/api/stt/host", { signal });
}

/**
 * Switch the host's speech provider (write-gated): Whistle or Off, and nothing else. A refusal carries a `stt.*` code, which {@link describeThrownError} says in the operator's language.
 */
export function setSttHost(provider: SttHostChoice): Promise<SttHostStatus> {
  return req<SttHostStatus>("/api/stt/host", {
    method: "PUT",
    body: JSON.stringify({ provider }),
  });
}

/**
 * The model's bytes, as a STREAM, so the caller can count them and hash them as they come.
 *
 * A plain read: it needs the pairing token and nothing more (ADR 0096 Decision 9). It is not a JSON
 * call and the body is far too big for the poll leash, so it takes its own deadline and hands the
 * response back untouched on success. A refusal throws like every other call here. The path names the
 * file by its hash, and the bridge answers only when that hash is the one it holds.
 */
export async function fetchSttModel(sha256: string, signal?: AbortSignal): Promise<Response> {
  const path = `/api/stt/model/${encodeURIComponent(sha256)}`;
  const res = await apiFetch(path, {
    signal: withTimeout(signal, STT_MODEL_TIMEOUT_MS),
    headers: { [XHR_HEADER]: XHR_HEADER_VALUE, ...authHeader() },
  });
  captureBuild(res);
  if (!res.ok) {
    const detail = await errorDetail(res);
    notePairing("GET", res.status, detail);
    notePairingAnswer(res.status, detail);
    throw new ApiError(`${path} → ${res.status} ${detail}`, res.status, parseApiErrorFields(detail));
  }
  return res;
}

// ── TRICKS (M94) ───────────────────────────────────────────────────────────────────────────────

/**
 * The trick parts changed since `since`, the trick list and every part key present (`GET /api/tricks`).
 * Asked only when the snapshot's `tricksRev` moved (lib/tricks/store.ts `syncTricks`), so it rides the
 * snapshot's cadence and has no timer of its own. `since=0` gives every part. A body of another shape
 * throws, so the store keeps what it holds rather than merging half a reply.
 */
export async function fetchTricks(since: number, signal?: AbortSignal): Promise<TricksReply> {
  // `bound=1`: this phone draws a part bound to sessions only where it is bound (lib/tricks/menu.ts), so
  // it may have them. A phone that does not ask gets none (bridge/tricks/bound.ts).
  const body = await req<JsonValue>(`/api/tricks?since=${Math.max(0, Math.floor(since))}&bound=1`, { signal, timeoutMs: POLL_TIMEOUT_MS });
  const reply = readTricksReplyTolerant(body);
  if (reply === undefined) throw new Error("/api/tricks answered with a body that is not a tricks reply");
  return reply;
}

/** A refused tap that still carries a receipt is the receipt. Anything else falls through to the error. */
function recoverTapReceipt(_status: number, detail: string): JsonValue | null {
  const parsed = parseJson(detail);
  return parsed !== undefined && readTapReplyTolerant(parsed) !== undefined ? parsed : null;
}

/**
 * Tap a trick's control: `POST /api/tricks/<host>/<id>/tap` with the request id the caller minted. The
 * reply is the receipt (`applied`, `replayed`, `failed`, `unknown`) and the trick's changed parts. A
 * refusal that carries a receipt on a non-2xx status is the same value; any other refusal throws an
 * error with its status, and the store reads that as `failed` (4xx, nothing ran) or `unknown` (5xx).
 */
export async function tapTrick(host: string, trick: string, body: TapBody): Promise<TrickTapReply> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/tap`;
  // `bound=1`, as `fetchTricks` asks: the receipt may carry the trick's bound parts too.
  const raw = await req<JsonValue>(`${path}?bound=1`, { method: "POST", body: JSON.stringify(body) }, recoverTapReceipt);
  const reply = readTapReplyTolerant(raw);
  if (reply === undefined) throw new Error(`${path} answered with a body that is not a tap receipt`);
  return reply;
}

/**
 * POST /api/hill/switch: switch the Hill on or off for this bridge. Answers the value the switch holds
 * now. The snapshot carries it too (`hillOff`), so a caller revalidates after a write and draws from
 * the root data, never from this answer alone.
 */
export async function setHillSwitch(on: boolean): Promise<boolean> {
  const raw = await req<JsonValue>("/api/hill/switch", { method: "POST", body: JSON.stringify({ on }) });
  const held = asJsonBoolean(asJsonObject(raw)?.on);
  if (held === undefined) throw new Error("/api/hill/switch answered with a body that is not { on }");
  return held;
}

/**
 * POST /api/tricks/switch: switch tricks as a whole on or off for this bridge (off by default). Answers the
 * value the switch holds now. The snapshot carries it too (`tricksOff`), so a caller revalidates after a
 * write and draws from the root data, never from this answer alone.
 */
export async function setTricksSwitch(on: boolean): Promise<boolean> {
  const raw = await req<JsonValue>("/api/tricks/switch", { method: "POST", body: JSON.stringify({ on }) });
  const held = asJsonBoolean(asJsonObject(raw)?.on);
  if (held === undefined) throw new Error("/api/tricks/switch answered with a body that is not { on }");
  // Switched on, every trick that was waiting for it starts at once: the next polls come fast.
  stampTricks();
  return held;
}

/**
 * POST /api/hill/clear: remove every closed Decision from the Hill. Answers how many went. The lists
 * come back through the snapshot's `hillRev`, as for any change to the Hill; a refusal or a body that is
 * not `{ cleared }` throws, so the caller puts the rows back.
 */
export async function clearHillClosed(): Promise<number> {
  const raw = await req<JsonValue>("/api/hill/clear", { method: "POST", body: JSON.stringify({}) });
  const cleared = asJsonNumber(asJsonObject(raw)?.cleared);
  if (cleared === undefined) throw new Error("/api/hill/clear answered with a body that is not { cleared }");
  return cleared;
}

/**
 * POST /api/hill/clear/spoken (1.29.0): withdraw and clear the open Decisions the person answered in their
 * session, of `ids` (the ones this phone showed) only. Nothing is typed. Answers how many went; the list comes back through the snapshot's `hillRev`.
 * An older bridge answers 404 and a refusal throws, so the caller says it on the status line.
 */
export async function clearHillSpoken(ids: readonly string[]): Promise<number> {
  const raw = await req<JsonValue>("/api/hill/clear/spoken", { method: "POST", body: JSON.stringify({ ids }) });
  const cleared = asJsonNumber(asJsonObject(raw)?.cleared);
  if (cleared === undefined) throw new Error("/api/hill/clear/spoken answered with a body that is not { cleared }");
  return cleared;
}

/**
 * GET /api/hill/state (1.29.0): the crew state this lead holds. A crew member and a deposed lead answer
 * 409 (the state lives on the lead), a member's page 400, an older bridge 404; each throws, and the list
 * from such a bridge carries no `crewState` either, so the Hill shows no control.
 */
export async function fetchHillCrewState(signal?: AbortSignal): Promise<HillCrewStateView> {
  const raw = await req<JsonValue>("/api/hill/state", { signal });
  const view = readHillCrewStateView(raw);
  if (view === null) throw new Error("/api/hill/state answered with a body that is not a crew state");
  return view;
}

/**
 * POST /api/hill/state (1.29.0): set the crew state to `here`, `quiet` or `away`. Answers the value as the
 * lead now holds it; a refusal or a body of another shape throws, so the caller puts the control back.
 */
export async function setHillCrewState(state: HillCrewState): Promise<HillCrewStateView> {
  const raw = await req<JsonValue>("/api/hill/state", { method: "POST", body: JSON.stringify({ state }) });
  const view = readHillCrewStateView(raw);
  if (view === null) throw new Error("/api/hill/state answered with a body that is not a crew state");
  return view;
}

/**
 * POST /api/hill/state/tell (1.29.0): "Tell all sessions now", once for the change set at `at`. The lead
 * types one operator line into each waiting session and answers how many it reached. A second tap for the
 * same change, or a change the phone did not see, is refused with the lead's words (409), and throws.
 */
export async function tellHillSessions(at: number): Promise<number> {
  const raw = await req<JsonValue>("/api/hill/state/tell", { method: "POST", body: JSON.stringify({ at }) });
  const told = asJsonNumber(asJsonObject(raw)?.told);
  if (told === undefined) throw new Error("/api/hill/state/tell answered with a body that is not { told }");
  return told;
}

/**
 * Switch a trick on or off: `POST /api/tricks/<host>/<id>/switch` with `{ on }`. The bridge writes the
 * file `collie trick on|off` writes and answers the trick as the list now shows it. A refusal (404 for a
 * trick or host that is gone, 403 for a device that may not write) throws with its status; a body of
 * another shape throws too, so the caller reverts rather than showing a switch the bridge did not take.
 */
export async function switchTrick(host: string, trick: string, on: boolean, hash?: string): Promise<WireTrickInfo> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/switch`;
  // Review 8 V-N1: a switch on names the code the person read (the row's `approves`); the bridge refuses another.
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify(on && hash !== undefined ? { on, hash } : { on }) });
  const info = readTrick(raw);
  if (info === undefined) throw new Error(`${path} answered with a body that is not a trick`);
  // The bridge starts the trick's program at once (a switch on) and drops its parts at once (off).
  stampTricks();
  return info;
}

/**
 * The index of a trick's code (`GET /api/tricks/<host>/<id>/code`): every code file's name, size and how many
 * lines the text search flags, and which copy it is. A read only, asked when a person opens the sheet's
 * "Read the code" part. A refusal throws with its status and `error` (`unknown-host` for a trick of another
 * machine, `moved`, `no-code`); a body of another shape throws too.
 */
export async function fetchTrickCodeIndex(host: string, trick: string, signal?: AbortSignal): Promise<WireCodeIndex> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/code`;
  const index = readCodeIndex(await req<JsonValue>(path, { signal, timeoutMs: GET_TIMEOUT_MS }));
  if (index === undefined) throw new Error(`${path} answered with a body that is not a code index`);
  return index;
}

/** One file of a trick's code (`GET .../code?file=<rel>`): its lines masked and marked, or its name and size when it is binary. Asked when a fold opens. */
export async function fetchTrickCodeFile(host: string, trick: string, file: string, signal?: AbortSignal): Promise<WireCodeFile> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/code?file=${encodeURIComponent(file)}`;
  const body = readCodeFile(await req<JsonValue>(path, { signal, timeoutMs: GET_TIMEOUT_MS }));
  if (body === undefined) throw new Error(`${path} answered with a body that is not a code file`);
  return body;
}

/** How long the phone waits for an add from the official list: the bridge's own two-minute cap, and a margin. */
export const OFFICIAL_ADD_TIMEOUT_MS = 130_000;

/**
 * The official list (`GET /api/tricks/official`): the official tricks this Collie release can add, each
 * with its state on this machine. A read of the bridge's own list and folder; it fetches nothing. A body of
 * another shape throws, so the card draws no section rather than a half one.
 */
export async function fetchOfficialTricks(signal?: AbortSignal): Promise<OfficialTricksReply> {
  const body = await req<JsonValue>("/api/tricks/official", { signal, timeoutMs: GET_TIMEOUT_MS });
  const reply = readOfficialTricksReply(body);
  if (reply === undefined) throw new Error("/api/tricks/official answered with a body that is not the official list");
  return reply;
}

/**
 * Add a trick from the official list, or update one added from it: `POST
 * /api/tricks/official/<id>/add` or `/update` with `{}`. The bridge fetches the commit the list names,
 * checks the code, and installs it off. Answers `{ id, state }`; a refusal throws with its status and its
 * `error` (`unreachable`, `mismatch`, `busy`, `taken`, ...), which the card turns into one status line.
 */
export async function addOfficialTrick(id: string, mode: "add" | "update"): Promise<{ id: string; state: OfficialState }> {
  const path = `/api/tricks/official/${encodeURIComponent(id)}/${mode}`;
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify({}), timeoutMs: OFFICIAL_ADD_TIMEOUT_MS });
  const reply = readOfficialAddReply(raw);
  if (reply === undefined) throw new Error(`${path} answered with a body that is not { id, state }`);
  return reply;
}

/**
 * Read a repository's trick list (`POST /api/tricks/repo/list`, 2026-11-17): the bridge fetches the pasted
 * https link, reads the repository's `collie-tricks.json` and answers the commit it read and one entry per
 * trick, with whether a trick of that id is here already. `rid` is minted once per tap. A refusal throws
 * with its status and `error` (`repo-invalid`, `host`, `no-index`, `index-refused`, `unreachable`, ...); a
 * body of another shape throws too. Every text of the reply is the repository's own, cleaned by the reader.
 */
export async function listRepoTricks(url: string, rid: string): Promise<RepoListReply> {
  const path = "/api/tricks/repo/list";
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify({ rid, url }), timeoutMs: OFFICIAL_ADD_TIMEOUT_MS });
  const reply = readRepoListReply(raw);
  if (reply === undefined) throw new Error(`${path} answered with a body that is not a repository list`);
  return reply;
}

/**
 * Add one trick of a repository's list (`POST /api/tricks/repo/add`): `commit` is the one the list showed,
 * so a repository that moved since is refused (`moved`). The trick lands OFF; its own switch asks. `rid` is
 * minted once per tap and kept for a retry of the same tap. A refusal throws with its status and `error`
 * (`taken`, `not-listed`, `refused`, `busy`, ...); a body of another shape throws too.
 */
export async function addRepoTrick(body: { rid: string; url: string; folder: string; commit: string }): Promise<RepoAddReply> {
  const path = "/api/tricks/repo/add";
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify(body), timeoutMs: OFFICIAL_ADD_TIMEOUT_MS });
  const reply = readRepoAddReply(raw);
  if (reply === undefined) throw new Error(`${path} answered with a body that is not { rid, code, id, hash }`);
  return reply;
}

/**
 * The words a refused repository call carried in its `message` (`index-refused` and `refused` name the
 * repository's own reason there), or undefined when the throw is not a refusal with one. The caller shows
 * it as plain text, cleaned and cut, never as markup.
 */
export function repoRefusalReason<TThrown>(thrown: TThrown): string | undefined {
  if (!(thrown instanceof ApiError)) return undefined;
  const arrow = thrown.message.indexOf(" → ");
  if (arrow < 0) return undefined;
  const afterStatus = thrown.message.indexOf(" ", arrow + 3);
  if (afterStatus < 0) return undefined;
  return asJsonString(parseJsonObject(thrown.message.slice(afterStatus + 1))?.message);
}

/**
 * Take a trick's changes without asking, or ask again (crew slice 3): `POST /api/tricks/<host>/<id>/auto`
 * with `{ on }`, the field `collie trick auto` writes. Answers the trick as the list now shows it. A
 * refusal (409 for a trick that is off, 404, 403) throws with its status; a body of another shape throws.
 */
export async function setTrickAuto(host: string, trick: string, on: boolean): Promise<WireTrickInfo> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/auto`;
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify({ on }) });
  const info = readTrick(raw);
  if (info === undefined) throw new Error(`${path} answered with a body that is not a trick`);
  stampTricks();
  return info;
}

/**
 * Set one of a trick's settings (contract 3): `POST /api/tricks/<host>/<id>/value` with `{ rid, key, value }`,
 * null to clear it back to its default. `rid` is minted once per change, so a retry of the same change
 * writes once. Answers the trick as the list now shows it. A refusal throws with its status and its `code`
 * (a field rule: `kind`, `text`, `option`, `range`, `whole`; or `unknown-field`, `not-here`), which the
 * Settings group says in its own words. A body of another shape throws.
 */
export async function setTrickValue(host: string, trick: string, body: { rid: string; key: string; value: FieldValue | null }): Promise<WireTrickInfo> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/value`;
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify(body) });
  const info = readTrick(asJsonObject(raw)?.info);
  if (info === undefined) throw new Error(`${path} answered with a body that is not a value receipt`);
  // A changed value runs the trick again about a second after the last write.
  stampTricks();
  return info;
}

/**
 * Remove a trick that is off from the machine (ADR 0168): `POST /api/tricks/<host>/<id>/remove` with `{ rid }`, one
 * request id per confirm, so a retry of the same confirm removes once. The bridge deletes the trick's folder, its
 * state folder and its approved copies. A refusal (409 `on`, `running`, `link`; 404; 403 for a device that may not
 * write) throws with its status and `error`; a body of another shape throws too.
 */
export async function removeTrick(host: string, trick: string, rid: string): Promise<{ rid: string; id: string }> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/remove`;
  const raw = asJsonObject(await req<JsonValue>(path, { method: "POST", body: JSON.stringify({ rid }) }));
  const id = asJsonString(raw?.id);
  if (raw?.code !== "removed" || id === undefined) throw new Error(`${path} answered with a body that is not a remove receipt`);
  // The list loses the trick at the next read; ask for it now.
  stampTricks();
  return { rid, id };
}

/**
 * Go back to the version a trick ran before its last change (crew slice 3): `POST
 * /api/tricks/<host>/<id>/undo` with `{}`. Answers the trick as the list now shows it; a refusal (409 when
 * there is no earlier version or its copy changed, 404, 403) throws with its status.
 */
export async function undoTrick(host: string, trick: string): Promise<WireTrickInfo> {
  const path = `/api/tricks/${encodeURIComponent(host)}/${encodeURIComponent(trick)}/undo`;
  const raw = await req<JsonValue>(path, { method: "POST", body: JSON.stringify({}) });
  const info = readTrick(raw);
  if (info === undefined) throw new Error(`${path} answered with a body that is not a trick`);
  stampTricks();
  return info;
}
