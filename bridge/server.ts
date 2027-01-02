import { mkdir, realpath } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir, hostname, networkInterfaces } from "node:os";
import { basename, dirname, extname, isAbsolute, join, normalize, sep } from "node:path";
import { createAccessGate, DOOR_PRESETS, FORWARDING_HEADERS } from "./access-jwt.ts";
import { DEFAULT_INSTANCE } from "./instance-name.ts";
import type { Accounts } from "./accounts-routes.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { asJsonBoolean, asJsonNumber, asJsonObject, asJsonString, parseJson, parseJsonObject } from "../web/src/lib/json.ts";
import type { ActivityLedger, PaneActivity } from "./activity.ts";
import { type AuditDetail, type AuditEntry, AuditLog } from "./audit.ts";
import { recordRefusal, withRefusal, type RefusalReason } from "./refusal.ts";
import { API_VERSION } from "../web/src/lib/api-version.ts";
import { isLoopbackBindHost, type Config } from "./config.ts";
import { DoorKeyReceipts, KEY_RECEIPT_MAX } from "./door/key-receipts.ts";
import type { DoorHandler } from "./door/listener.ts";
import { doorCallerOf } from "./door/mark.ts";
import { doorRefusal } from "./door/refusals.ts";
import { DOOR_CALLER_HEADER, doorBindingNamed, doorLabel, doorRouteOf, isDoorRoute } from "./door/routes.ts";
import { clientIdOf, isClientTokenText, type ClientPrincipal, type ClientTokenStore, type ClientVerdict } from "./client-tokens.ts";
import { refusal as clientRefusal, type ClientAnswer, type ClientSend } from "./walky/client-send.ts";
import { askRefusal, CLIENT_ASK_BODY_MAX, type AskAnswer, type ClientAsks } from "./hill/client-ask.ts";
import { API_MARKER, API_MARKER_HEADER, clientGetsLocalView, clientMay, isControlRow, isOwnerRow, isSendRow, ownerMay } from "./api/http-routes.ts";
import {
  ClientControl,
  tokenMay,
  CONTROL_REFUSALS,
  controlRefusal,
  controlRefusalBody,
  type CloseOutcome,
  type ControlAnswer,
  type ControlLaunchBody,
  type ControllingClient,
  type LaunchOutcome,
} from "./client-control.ts";
import { idOf } from "./api/ids.ts";
import { answerEvents, HttpWaitLedger } from "./api/http-events.ts";
import { answerMcp, MCP_BODY_MAX, MCP_PATH, mcpAuthRefusalBody, OAUTH_DISCOVERY_BODY, OAUTH_DISCOVERY_PREFIX } from "./api/mcp.ts";
import { chatLinesOf, type ChatLine, type ChatRead, type ClientDoorAnswer, type McpClientDoor, type McpControlDoor, type McpWorld, type WaitPage } from "./api/mcp-tools.ts";
import type { ApiWorld } from "./api/world.ts";
import { buildTable, holds } from "./api/operations.ts";
import type { EventBus } from "./events/bus.ts";
import { clientNow, runAsClient, type ClientRecord } from "./client-mark.ts";
import { OwnerWrites } from "./owner-client.ts";
import {
  changesParams,
  type ChangesScope,
  repoOfFolder,
  sharedCommitFileDiff,
  sharedFileDiff,
  sharedListChanges,
  sharedReadCommit,
} from "./changes.ts";
import { cwdUnderRoot, rootForPane, rootOfWorkspace, type RootSnapshot, withinBound } from "./changes-root.ts";
import {
  existingPaths,
  type FilesExistAnswer,
  filesQuery,
  type FilesResult,
  type ImageReadAnswer,
  MAX_EXIST_PATHS,
  MAX_IMAGE_READ_BYTES,
  readImage,
  serveFiles,
  UNKNOWN_PATH,
} from "./files-view.ts";
import { apiError, launchStatus, launchStatusOf, SEEN_STATUS, type ApiErrorBody, type ApiErrorDetail, type ErrorCode, type LaunchStatusCode, type SeenStatusCode } from "./error-codes.ts";
import { memberPaneSeen, PANE_SEEN_VERSION } from "./pane-seen.ts";
import { memberOrder, ORDER_VERSION, type OrderStore } from "./order-store.ts";
import { memberPaneRelation, paneRelationServed, resolveRelations, withoutRelationClaims } from "./pane-relation.ts";
import type { PaneParentStore } from "./pane-parent-store.ts";
import { ParentLane, parentRefusal, parseParentBody, setParent, type ParentResult } from "./pane-parent-route.ts";
import { OrderLane, orderedGroups, orderMove, orderRefusal, parseOrderBody, type OrderResult } from "./order-route.ts";
import { keysDeliverable, MUX_CAPABILITIES, supportsCapability, type MuxCapability, type MuxCapabilityDeclaration } from "./mux/capabilities.ts";
import { muxOk, muxUnsupported } from "./mux/types.ts";
import type { MuxAdapter, MuxAck, MuxCreatedPane, MuxOutcome, MuxRefusalOutcome, MuxGrid, MuxGridRequest, MuxHistoryPage, MuxReadHint, MuxReadPurpose, MuxStarters } from "./mux/types.ts";
import { allCacheRules } from "./cache/rules/index.ts";
import type { CacheOverride } from "./cache/engine.ts";
import type { GitHeadSurface } from "./git-head.ts";
import { checkForwardedPicture, readCappedBody, type ProjectPictureSource, type ProjectPictureSurface } from "./project-picture.ts";
import { PROJECT_PICTURE_BYTES_MAX } from "../web/src/lib/project-picture-wire.ts";
import { localWatchPane, peerWatchPane, type CacheWarnPane } from "./cache/watch-key.ts";
import { watchKeyOf, type CacheWatchSurface } from "./cache/watch.ts";
import { createCacheRulesReader } from "./operator-cache-rules.ts";
import { createSessionFolders, createSessionLabels, resolveSessionFolder, withSessionLabels } from "./operator-space-labels.ts";
import { computeEtag, gzipJsonResponse, notModified, wantsGzip } from "./http-cache.ts";
import { pluginRoot } from "./root.ts";
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs, type NotifyPrefsStore } from "./notify-prefs.ts";
import { paneClears, paneTag, type NotificationCoordinator } from "./notifications.ts";
import { browseFolders, COMPLETE_TIMEOUT_MS, completeFolders, NO_COMPLETION, splitCompleteText, type FolderBrowseContext } from "./folder-browse.ts";
import { MAX_FAVOURITES, MAX_FOLDER_CHARS, type FolderSurface } from "./folders.ts";
import { isValidWorktreeBranch } from "./worktree-branch.ts";
import { createHarnessProbe, type HarnessProbe } from "./harness-launch.ts";
import { endsInShellPrompt } from "./surface/shell-prompt.ts";
import { isUnsettled, LAUNCH_NO_PROMPT_TEXT, LAUNCH_UNKNOWN_TEXT, launchReplay, memoryLaunchReceipts, type LaunchAnswer, type LaunchReceipt, type LaunchReceiptSurface } from "./launch-receipts.ts";
import {
  MEMBER_DEADLINE_MS,
  lookForCreated,
  snapshotBefore,
  withinTime,
  type CreateWanted,
  type LookClock,
} from "./create-confirm.ts";
import type { LaunchWindow } from "./launch-window.ts";
import { SUGGESTIONS_VERSION } from "./suggestions.ts";
import { MENTION_VERSION, mentionWire } from "./mention.ts";
import { LAUNCH_PLACE_VERSION, parsePlacement, type LaunchPlace, type Placement, type SplitDirection } from "./launch-place.ts";
import { signInFolder } from "./account-folder.ts";
import { isStarterBody, launchStarter, memoryStarterReceipts, starterItems, type StarterReceiptSurface } from "./starter-launch.ts";
import { answerPane, memoryAnswerReceipts, type AnswerReceiptSurface } from "./durable/answer.ts";
import { controlPane, memoryControlReceipts, rawInputRefusal, type ControlReceiptSurface } from "./durable/control.ts";
import { withActions, withOpenAsks, withTurn } from "./durable/pane-asks.ts";
import {
  memoryWorktreeChoices,
  type BaseKind,
  type WorktreeChoice,
  type WorktreeChoiceSurface,
} from "./worktree-choices.ts";
import {
  branchSlug,
  diskFolderFs,
  expandHome,
  herdrDefaultTarget,
  nearestWorkTree,
  resolveParentTarget,
  resolveSetFolderTarget,
  type FolderFs,
  type HerdrConfigRead,
} from "./worktree-folder.ts";
import { memoryWorktreeFolderSetting, type WorktreeFolderSettingSurface } from "./worktree-folder-setting.ts";
import { parseWorktreeFolderBody, saveWorktreeFolder, worktreeFolderAnswer } from "./worktree-folder-route.ts";
import { askGit, parseBase, resolveBase, resolveDefaultBranch, type GitAsk } from "./worktree-base.ts";
import { memoryWorktreeBases, type WorktreeBaseSurface } from "./worktree-bases.ts";
import { withSpacesContext } from "./space-view.ts";
import { spaceShowing } from "./worktree-reuse.ts";
import { addWorktree, targetExistsDetail, type WorktreeAddDeps, type WorktreeAddRequest, worktreeMatchOf } from "./worktree-add.ts";
import {
  isRequestId,
  memoryWorktreeReceipts,
  type WorktreeReceipt,
  type WorktreeReceiptSurface,
} from "./worktree-receipts.ts";
import { discoverAgentSkills, skillAgentFor } from "./agent-skills.ts";
import { claudeConfigDir, discoverClaudeCommands, type ClaudeCommand } from "./claude-commands.ts";
import { canonicalAgent } from "../web/src/lib/operator-scope.ts";
import { createOperatorCommands } from "./operator-commands.ts";
import { createOperatorKeys } from "./operator-keys.ts";
import { createOperatorShortcuts } from "./operator-shortcuts.ts";
import { createOperatorQuickReplies } from "./operator-quick-replies.ts";
import { createOperatorFonts, resolveOperatorFont } from "./operator-fonts.ts";
import { createLauncherSwitches, createOperatorLaunchers, DEFAULT_SWITCHES, type LauncherSwitches } from "./operator-launchers.ts";
import {
  addingBody,
  addLauncher,
  createRevokeWatch,
  forgetDeviceRows,
  launcherItems,
  readMerged,
  removeLauncher,
  renameLauncher,
  sweepRevokedRows,
  type LauncherSources,
  type MergedLaunchers,
  type RouteAnswer,
} from "./launcher-adds.ts";
import { memoryAddedLaunchers, type AddedLauncherSurface } from "./launchers-added.ts";
import { checkRunLine, cleanLauncherText, MAX_COMMAND_CHARS, scanNoPrompts } from "./launcher-recipes.ts";
import {
  clearSent,
  memorySent,
  mergeSentAnswers,
  parseSentQuery,
  removeSent,
  sentAnswerHere,
  type SentMember,
  type SentSelf,
  type SentSurface,
  type SentWriteAnswer,
} from "./sent.ts";
import { ComposerDiagStore, DIAG_COMPOSER_BODY_MAX, diagFileIo, parseComposerDiag } from "./diag-composer.ts";
import { DIAG_PUSH_PICTURE_BODY_MAX, parsePushPictureDiag, PushPictureDiagLimit, pushPictureDiagLine } from "./diag-push-picture.ts";
import {
  clearRecentRuns,
  memoryRecentRuns,
  looksSecret,
  recentRunsWire,
  removeRecentRun,
  runProgram,
  type RecentRouteAnswer,
  type RecentRun,
  type RecentRunSurface,
} from "./recent-runs.ts";
import {
  composerBelowShadow,
  DEFAULT_PROMPT_TAIL_LINES,
  MAX_PART_GAP_ROWS,
  MAX_PROMPT_PARTS,
  verifyPromptBinding,
  verifyPromptParts,
  type BindingShadow,
  type PromptBindingVerdict,
  type StyledOutcome,
} from "./prompt-binding.ts";
import { MAX_BIND_COLUMN, type ColumnRange } from "../web/src/lib/column-range.ts";
import { MAX_TAIL_LINES } from "../web/src/lib/tail-lines.ts";
import type { Push, PushMessage, PushSubscription } from "./push.ts";
import { RefreshCoalescer } from "./refresh.ts";
import { herdTagFor, selectView, type SessionRegistry, type SessionRuntime, widenedPanes } from "./sessions.ts";
import type { Snooze } from "./snooze.ts";
import { IMAGE_EXTS, publishedTextTypes, TEXT_SNIFF_BYTES, uploadExt } from "./uploads.ts";
import { compareSemver, type UpdateMonitor } from "./update.ts";
import { readStagingLog } from "./staging-log.ts";
import {
  awaitStartedRun,
  backVerdict,
  parseLineRequest,
  parseRollbackRequest,
  parseUpdateStartRequest,
  rollbackVerdict,
  updateStartVerdict,
  type PreflightReport,
  type UpdateStartResult,
} from "./update-action.ts";
import { type ReleaseLine, type UpdateLineRecord, withLine } from "./update-line.ts";
import { parseTelemetryRequest, parseTroubleBody, type Telemetry } from "./telemetry.ts";
import { REPORT_SCREEN_ROWS, reportDoctorRows, reportScreen, type DoctorRowSource, type ReportContext, type ReportDoctorRow, type ReportSilhouette } from "./report.ts";
import type { StateEngine } from "./state-engine.ts";
import { adapterFor, buildJournalRegistry, journalAgentName } from "./journal/registry.ts";
import { readClaudeSubagent } from "./journal/claude.ts";
import { chatParams, LiveWindows } from "./journal/live.ts";
import { JournalSubagents } from "./subagents-journal.ts";
import { JournalTodos } from "./todos.ts";
import { JournalJobs } from "./jobs-journal.ts";
import { parseDurableLog } from "./journal/durable.ts";
import { MAX_READ_LINES } from "./read-limits.ts";
import { redactText } from "./redact.ts";
import { maskSurface, surfaceRouteBody, type SurfaceShadow } from "./surface/shadow.ts";
import type { SurfaceTotals } from "./surface/counters.ts";
import { SURFACE_VERSION } from "../web/src/lib/surface/surface.ts";
import { ruledComposerFrame } from "../web/src/lib/harness/codex/chrome.ts";
import { emptyBoxRefusal } from "../web/src/lib/surface/frame.ts";
import { readRows } from "../web/src/lib/surface/split.ts";
import { gateFor, isPaneBusy } from "./surface/key-gate.ts";
import { PANE_BUSY } from "./surface/pane-lock.ts";
import { BOX_CHANGED, SEND_READ_LINES, type SendProtocol, type SendRequest } from "./surface/protocol.ts";
import { silhouetteAnswer } from "./report-shape.ts";
import { parseAnsi } from "../web/src/lib/ansi.ts";
import { splitLines } from "../web/src/lib/blocks.ts";
import type { AskAnswerer } from "./surface/ask.ts";
import type { ClearService } from "./surface/clear.ts";
import type { DequeueAsk, DequeueJournal, DequeueService } from "./surface/dequeue.ts";
import type { StopService } from "./surface/stop.ts";
import type { ReceiptQueued } from "./surface/queued.ts";
import type { ProgramDriver } from "./surface/durable-driver.ts";
import { parseAnswerBody, type AskReply } from "../web/src/lib/surface/ask.ts";
import { REQUEST_ID, RETURNED_CARD_DROPPED, reservedLead, SEND_MODES, SEND_WHENS, type HeldCancelAnswer, type SendAnswer, type SendReceipt, type SendReceiptsAnswer } from "../web/src/lib/surface/send.ts";
import { isCommand } from "../web/src/lib/send-protocol.ts";
import {
  maskChatBody,
  maskDiff,
  maskFileBody,
  maskHistoryPage,
  maskJobList,
  maskPaneRead,
  maskSnapshotTitles,
  maskTerminalTitle,
  maskSubagentList,
  maskTodoList,
} from "./answer-mask.ts";
import { maskForwardedAnswer } from "./crew/mask.ts";
import { forwardAuditDetail, forwardError, mergeAskRequest, type LeadMerge } from "./crew/forward.ts";
import { CWD_PARAM, folderAnswers, leadRowCarry, leadRowMarked, leadRowsRead, ROW_FIELD, rowFromLead, type LeadWrite } from "./crew/launcher-rows.ts";
import { withCopyRows, type LauncherCopySeam } from "./crew/standby-launchers.ts";
import { redactAnsi } from "./redact.ts";
import { TranscriptStore } from "./journal/store.ts";
import type { AgentSessionRef, DiscoverHints, ForegroundProcess, JournalAdapter, PaneScreen } from "./journal/types.ts";
import { isBlobHash, resolveBlobPath } from "./journal/pi.ts";
import { realpathOf, statFile } from "./journal/files.ts";
import {
  bearerToken,
  normalizeLabel,
  toDeviceWire,
  type ClaimFailure,
  type PairedDeviceWire,
  type PairingStore,
} from "./pairing.ts";
import { pairAuditEntry, pairRoute } from "./pair-audit.ts";
import { createPairLimiter, pairSourceKey } from "./pair-limit.ts";
import {
  pairApproveAnswerRoute,
  pairApproveGateLevel,
  pairApproveReadRoute,
  pairRequestCancelRoute,
  pairRequestCreateRoute,
  pairRequestPollRoute,
  PairRequestBook,
  POLL_HEADER,
  settlePairRequests,
  type PairRequestDeps,
} from "./pair-request.ts";
import { LOCAL_LABEL, type LocalCredential } from "./local-secret.ts";
import { clientSnapshotBody } from "./api/pane-reach.ts";
import { clipboardAnswer } from "./pane-clipboard.ts";
import { clientTricksView, isLocalKeyRoute, localConfigView, localSnapshotView, localTricksView, localUpdateCheckView } from "./local-key.ts";
import { modeForWire } from "./crew/mode.ts";
import type { CrewRuntime } from "./crew/config.ts";
import type { CrewLead } from "./crew/lead.ts";
import { crewDeviceOf, crewGate, type GateLevel } from "./crew/peer-gate.ts";
import { parseTrickReadQuery, TRICK_READ_REFUSALS, trickReadAnswer, trickReadRefusalBody, TRICKS_API_VERSION, type ClientTricksSource, type TrickReadField, type TrickReadRefusal } from "./tricks/read.ts";
import { asksBound, TRICKS_ROUTE_RIGHTS, tricksAutoRoute, tricksCodeRoute, tricksMediaRoute, tricksOfficialRoute, tricksRemoveRoute, tricksSwitchRoute, tricksTapRoute, tricksUndoRoute, tricksValueRoute, parseSince } from "./tricks/routes.ts";
import type { OfficialTricksSurface } from "./tricks/official-install.ts";
import type { RepoIndexSurface } from "./tricks/repo-index.ts";
import { placeTrickSessions, realAgentPanes } from "./tricks/panes.ts";
import type { TricksSurface } from "./tricks/service.ts";
import { TRICKS_OFF_LINE } from "../web/src/lib/tricks/schema.ts";
import { snapshotPlan } from "./crew/merge.ts";
import { HOST_PARAM, selectHostFrom, type HostSelector } from "./crew/registry.ts";
import { crewHerdTagFor } from "./crew/tags.ts";
import { machineHost } from "./crew/machine-host.ts";
import type { CrewHandler, CrewSurface } from "./crew/router.ts";
import type { CrewTlsOptions } from "./crew/transport.ts";
import { createSttAdmission, MAX_STT_AUDIO_BYTES, sttCapability, transcribeRequest } from "./stt/http.ts";
import type { SttProvider } from "./stt/provider.ts";
import { createWhistleModelStore, type WhistleModelStore } from "./stt/whistle-model.ts";
import { mathGet, mathRemove, mathServeRoot, mathStart } from "./math/http.ts";
import { createMathPackStore, type MathPackStore } from "./math/store.ts";
import { themeRegistryGet, themeRegistryRefresh } from "./themes/registry-http.ts";
import { createThemeRegistryStore, registryUrlFromEnv, THEME_REGISTRY_URL_ENV, type ThemeRegistryStore } from "./themes/registry.ts";
import { HOST, isInside } from "./host.ts";
import { sttHostGet, sttHostPut, type SttHostRouteDeps } from "./stt/host-http.ts";
import {
  modelResponse,
  whistleGet,
  whistleRemove,
  whistleStart,
  whistleStatus,
  type WhistleRouteDeps,
} from "./stt/whistle-http.ts";
import { uploadTooLarge } from "./uploads.ts";
import { MUX_LOGO_PATH, OPERATOR_FONTS_PATH, isErrorBlocked, isQuestionPane, journalAgentOf, toPaneWire, withNoPromptYet } from "./types.ts";
import type { LaunchCheckResponse, MachineAlertsResponse } from "./types.ts";
import { parseMachineAlerts } from "./machine-parse.ts";
import { SPARK_MAX_MINUTES } from "./machine-history.ts";
import type { MachineSurface } from "./machines.ts";
import { pinSessionKey } from "./pins/key.ts";
import { PinKeys } from "./pins/keys.ts";
import { pinsRoute, type PinsAnswer, type PinsSession } from "./pins/routes.ts";
import { PinStore } from "./pins/store.ts";
import { HILL_ANSWER_RIGHT, readAnswerRequest, readAnswersRequest } from "./hill/parse.ts";
import { HILL_ID_RE, HILL_MEDIA_ID_RE, isHillCrewState } from "../web/src/lib/hill/wire.ts";
import { HILL_STATE_ON_LEAD, hillDeviceId, type HillService } from "./hill/service.ts";
import type { AgentViewService } from "./agent-view/service.ts";
import { BAD_HEAD, hasViewHead, VIEW_MEDIA_ID_RE, VIEW_SESSION_MAX, VIEW_SET_RE, readTrickViewSwitchBody, readViewSendField, type ViewSendField, type ViewSentOutcome } from "../web/src/lib/agent-view/wire.ts";
import { isPaneId, parseAddress } from "./walky/address.ts";
import { isWalkyId, parsePhoneSend } from "./walky/parse.ts";
import { NOT_THE_SENDER, type TakeBackAnswer, type WalkyService } from "./walky/service.ts";
import type { DeliverNow } from "./walky/deliver.ts";
import { olderThanWalky, type WalkyCrew } from "./walky/crew.ts";
import { journalModelShown, paneModel, type ModelReading } from "./pane-model.ts";
import type {
  ActionResponse,
  AgentView,
  BridgeConfig,
  CreateResponse,
  WorktreeCreateResponse,
  WorktreePlanResponse,
  DeviceAuth,
  OperatorCommand,
  MuxConfig,
  OperatorKeyRow,
  OperatorShortcuts,
  OperatorFontRow,
  OperatorQuickReplyRow,
  CrewStatusResponse,
  FolderBrowseResponse,
  FolderCompleteResponse,
  FoldersResponse,
  Launcher,
  LaunchersResponse,
  CacheRulesResponse,
  CacheRuleWire,
  CacheWatchListResponse,
  CacheWatchResponse,
  NotificationsClearResponse,
  PaneCache,
  PaneChangeCommitDiffResponse,
  PaneChangeCommitResponse,
  PaneChangeDiffResponse,
  PaneChangesResponse,
  PaneFilesResponse,
  WorkspaceChangeCommitDiffResponse,
  WorkspaceChangeCommitResponse,
  WorkspaceChangeDiffResponse,
  WorkspaceChangesResponse,
  WorkspaceFilesResponse,
  ChatBody,
  ChatWindowBody,
  PaneChatResponse,
  PaneHistoryResponse,
  DurableConversationItemsResponse,
  DurableConversationRow,
  DurableConversationsResponse,
  ReopenConversationResponse,
  PaneReadResponse,
  PaneWire,
  SnapshotResponse,
  SttCapability,
  WhistleStatus,
  UpdateStatus,
  UploadCapability,
  UploadResponse,
} from "./types.ts";

/**
 * The log's model reading for one session, from a ledger that may predate `modelReading` (a test's
 * fake): then the plain `model` counts as a reading with no time, which every hook reading loses to,
 * as the label behaved before the start hook named a model.
 */
function journalModelOf(cache: { model?(key: string): string | undefined; modelReading?(key: string): ModelReading | undefined } | undefined, key: string): ModelReading | undefined {
  if (cache?.modelReading !== undefined) return cache.modelReading(key);
  const model = cache?.model?.(key);
  return model === undefined ? undefined : { model, at: Number.POSITIVE_INFINITY };
}

// Headroom the runtime's own body cap (Bun.serve maxRequestBodySize) keeps above the operator's
// upload cap. It has to sit above cap + multipart overhead so the handler's own 413 fires first for
// honest clients; the rest of it is what cuts off a chunked or lying client that never sends an
// accurate Content-Length. Derived from the cap rather than fixed, because the cap is now the
// operator's number (`COLLIE_MAX_UPLOAD_MB`) and a constant here would silently veto a larger one.
const REQUEST_BODY_HEADROOM = 2 * 1024 * 1024; // 2 MB, well clear of uploads.ts's multipart overhead

/**
 * The runtime's body cap for EVERY route, not just `/upload` — Bun applies it to the whole listener.
 * So it is the largest body any handler is willing to read, plus the headroom above.
 *
 * The max is what makes an operator's small `COLLIE_MAX_UPLOAD_MB` safe: at the floor of 1 MB a
 * fixed `cfg.maxUploadBytes + headroom` would be 3 MB, and a 5 MB voice note would be cut off by
 * the runtime before `/api/stt` could answer its own `stt.too_large`. Each handler still enforces
 * its own precise number; this only decides where the runtime stops reading.
 */
export function requestBodyCap(cfg: Config): number {
  return Math.max(cfg.maxUploadBytes, MAX_STT_AUDIO_BYTES) + REQUEST_BODY_HEADROOM;
}
// A bound region is whatever a dialog card covers, and a full-screen picker covers the whole pane:
// about rows times columns, so 8192 refused a pane wider than ~134 columns at 59 rows. 32 KiB takes
// a 220-column pane. A phone newer than this bridge gets the old 400 on such a pane and no key is sent.
const MAX_EXPECTED_PROMPT_CHARS = 32_768;
// `expected_styled` carries the same rows as `expected_prompt` plus a style tag per run (about 30
// extra characters each, and a chip row can hold a dozen runs), so it gets four times the room.
const MAX_EXPECTED_STYLED_CHARS = 4 * MAX_EXPECTED_PROMPT_CHARS;
const PROMPT_BINDING_BLANK_LINE_HEADROOM = 6;
// How long `GET /api/update/check` waits for an on-demand poll before answering with what it has.
// Only paid once per boot: it fires exactly while `latest` is still null (the monitor's deliberate
// first-poll delay, so the bridge never probes the network mid-boot) and never again once a check has
// landed either way.
const UPDATE_ON_DEMAND_POLL_TIMEOUT_MS = 5_000;
// An image's type is sniffed from magic bytes in uploadPane — never from the client-supplied MIME.

// The built PWA lives in web/dist (Vite output). If it's missing, the bridge still runs the API
// — only the static UI 503s with a hint to build. Anchored on the resolved checkout root, NOT on
// this module's directory: under `bun build --compile` that is the embedded `/$bunfs` root and the
// served directory would vanish (see bridge/root.ts).
const WEB_DIR = join(pluginRoot(), "web", "dist");

// A Map for the same reason {@link IMAGE_EXT} is one: the key is derived from a request path.
const CONTENT_TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  // The vendored speech engine (ADR 0096). The exact type is what lets a browser compile it
  // streaming, and `nosniff` (SECURITY_HEADERS) means no other type would be read as wasm at all.
  [".wasm", "application/wasm"],
]);

// Strict CSP. Scripts are external, hashed bundles (script-src 'self'); pane text is rendered by
// React as text nodes, never markup, so terminal output can't inject. 'unsafe-inline' is allowed
// for styles only (the toast library injects a <style> tag) — it can't execute code. `blob:` in
// img-src is the composer's attachment thumbnail (ADR 0060): a blob URL is minted only by this
// page's own script, from a file the operator picked, so it admits no new origin.
const CSP =
  "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; " +
  "style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self'; " +
  "manifest-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; form-action 'self'";

/**
 * The policy every `.js` under `stt/` is served with: the speech worker and the engine glue it loads
 * (ADR 0096 Decision 8). A dedicated worker loaded from a URL runs under the policy ITS OWN response
 * carries, so this is the one place wasm may compile, and the document's {@link CSP} never gains
 * `'wasm-unsafe-eval'`. `default-src 'none'` also closes `connect-src`: the worker cannot fetch, and
 * `importScripts` reaches this origin only. The page hands it the wasm and the model as bytes.
 */
export const STT_WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'";

/** The served path (mount already stripped) of a script that runs under {@link STT_WORKER_CSP}. */
export function isSttWorkerScript(rel: string): boolean {
  return rel.startsWith("stt/") && extname(rel) === ".js";
}

// Hardening headers set on EVERY response (static + API), applied centrally in the fetch wrapper.
// nosniff stops content-type confusion; no-referrer keeps the tailnet URL out of any Referer.
const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  // Deny every powerful feature the app never asks for. `microphone=(self)` stays allowed because
  // the hands-free speech setting records with `getUserMedia({ audio: true })` (web/src/hooks/
  // use-stt-recorder.ts); everything else (camera, geolocation, payment, usb) is unused.
  "permissions-policy": "camera=(), geolocation=(), microphone=(self), payment=(), usb=()",
} satisfies Record<string, string>;

/**
 * `Strict-Transport-Security` for a response, and only ever for a request that arrived over HTTPS.
 *
 * No `includeSubDomains`: a collie is usually one name under a parent the operator shares with other
 * services (`collie.ts.example.com`), and this header would pin every sibling to HTTPS for two years
 * on the word of one of them. The policy covers the name that answered and nothing else.
 */
const HSTS = "max-age=63072000";

/**
 * Whether a request reached the front door over HTTPS: a TLS listener (`req.url` carries the
 * scheme) or a proxy that says so with `x-forwarded-proto: https`.
 *
 * HSTS is sent only then because the bridge itself speaks plain HTTP behind `tailscale serve`, and
 * a browser ignores the header on a plain-HTTP response, so sending it there would claim something
 * that is not true. A client can write `x-forwarded-proto` itself, but all it gains is a header
 * over its own plain-HTTP connection, which the browser ignores.
 */
export function arrivedOverHttps(req: Request): boolean {
  if (req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() === "https") return true;
  return req.url.startsWith("https:");
}

/**
 * Wrap the request handler so every answer to a CLIENT token carries `Collie-Api: experimental; v=1` (M109
 * spec 02). The client is read BEFORE the handler runs: a token revoked while its wait was open still gets the
 * marker on the answer that ends the wait. A paired device, the local key and an unknown bearer get none, and no
 * body changes.
 */
export function withClientMark(
  pairing: PairingGate | undefined,
  handler: (req: Request) => Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const client = clientOf(req, pairing);
    const res = await handler(req);
    if (client === null) return res;
    try {
      res.headers.set(API_MARKER_HEADER, API_MARKER);
      return res;
    } catch {
      // A response whose headers are frozen (a forwarded one can be): the same answer, rebuilt with the marker.
      const headers = new Headers(res.headers);
      headers.set(API_MARKER_HEADER, API_MARKER);
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
  };
}

/** Wrap the request handler so an HTTPS arrival gets HSTS on whatever response it produces. */
export function withHsts(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const res = await handler(req);
    if (arrivedOverHttps(req)) res.headers.set("strict-transport-security", HSTS);
    return res;
  };
}

// Loopback Host/Origin forms (with an optional port). Loopback is always trusted — only tailscaled
// (or a co-located proxy) can reach the bridge's port, so a loopback caller is the on-host operator.
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/**
 * Whether a TCP peer address is loopback. Unlike the `Host` header — which the client writes —
 * this comes from the kernel and cannot be forged.
 *
 * Bun gives IPv4 peers as `127.0.0.1` and IPv6 peers as `::1`; a dual-stack listener can also report
 * an IPv4 peer in v4-mapped form (`::ffff:127.0.0.1`). A null/absent address is treated as loopback
 * (the bind gate in config.ts is the primary control).
 */
export function isLoopbackPeer(address: string | null | undefined): boolean {
  if (!address) return true;
  const a = address.trim().toLowerCase();
  if (a === "::1" || a === "0:0:0:0:0:0:0:1") return true;
  const v4 = a.startsWith("::ffff:") ? a.slice(7) : a;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/**
 * The pane routes: `GET /api/pane/:id` and its actions. `answer` (ADR 0100) is
 * `POST /api/pane/:id/answer` with `{ requestId, askId, revision }` and exactly one of `optionId` (a
 * permission, with an optional `note`), `optionIds` (a choice), `text` (a text ask) or `values` (a form): a
 * person's tap answers one open ask of a pane whose adapter raises asks as data, once per request id. It answers
 * `taken` or `too-late` (200), `stale` with the ask as it is now (409), `unknown` (504, the receipt
 * stays so the same request id may be sent again), or `refused` (409, `unsupported` for a pane whose
 * adapter takes no answers). See `bridge/durable/answer.ts`.
 *
 * `send` and `abort` (ADR 0101) are `POST /api/pane/:id/send` with
 * `{ requestId, text, steer?, turnId?, askId? }` and `POST /api/pane/:id/abort` with
 * `{ requestId, turnId?, askId? }`, exactly one of `turnId` and `askId`: the turn the phone last showed,
 * or an open ask. They answer `ok` (200), `stale` with the current `turnId` and `askIds` (409, nothing
 * ran), `unknown` (504, the receipt stays so the same request id may be sent again), or `refused`
 * (409, `unsupported` for a pane or program that cannot take the act). A body that is not one is a
 * plain 400. Such a pane refuses `reply` and `keys` with `unsupported`. See `bridge/durable/control.ts`.
 *
 * `abort` on a pane with a screen (M68 spec 01) is a Stop: `POST /api/pane/:id/abort` with `{ requestId }`
 * only. The bridge reads the Surface, presses the profile's interrupt key as a person's tap, reads back,
 * and answers `{ requestId, outcome: "stopped" | "pressed" | "refused", reason?, keys? }` (always 200).
 * The same request id answers the same receipt. See `bridge/surface/stop.ts`.
 *
 * `clear` (ADR 0116, the Clear paragraph) is `POST /api/pane/:id/clear` with `{ requestId }` only, on a pane
 * with a screen: it empties the harness's input box with the profile's clear key as a person's tap, reads
 * back, and answers `{ requestId, outcome: "cleared" | "refused", reason? }` (always 200). See `bridge/surface/clear.ts`.
 *
 * `arrived` (M102 spec 01) is `POST /api/pane/:id/arrived` with `{ requestId }`: the person's "It arrived" on a
 * send of the pane whose receipt ended `unknown`. It writes `word: "arrived"` beside the outcome and answers
 * `{ word: "arrived" }` (200), 404 for an id of another pane or nobody's, 409 for a receipt that did not end
 * `unknown` or is already marked. A write; the crew link carries it to the member whose store keeps the receipt.
 *
 * `pins` (M90) is the one segment with a read and writes: a GET lists the pins of the pane's session (a read), a
 * POST `{ itemId }` pins a block and a DELETE `?pin=<id>` drops one (writes). See `bridge/pins/routes.ts`.
 */
const PANE_ROUTE = /^\/api\/pane\/([^/]+)(?:\/(reply|keys|upload|close|rename|history|chat|changes|files|focus|seen|parent|answer|send|abort|clear|dequeue|action|pins|held|arrived|clipboard))?$/;

/**
 * A pairing claim's refusal, as an error code.
 *
 * Pairing has always answered with a machine-readable word rather than a sentence, so this is a
 * rename and nothing more — each catalogue entry's English IS the word this map's key spells. It is
 * a total `Record`, so a new {@link ClaimFailure} fails `tsc` here rather than reaching a phone as
 * an unnamed refusal.
 */
const PAIRING_ERROR_CODES = {
  "no-pending": "pairing.no_pending",
  expired: "pairing.expired",
  exhausted: "pairing.exhausted",
  "bad-code": "pairing.bad_code",
  "duplicate-label": "pairing.duplicate_label",
} satisfies Record<ClaimFailure, ErrorCode>;

/**
 * The host selector every request takes when this collie has no trust store — i.e. the only one a
 * solo instance ever sees. Named rather than parsed so that on solo the `?host=` grammar is never
 * applied to a URL at all: not a lookup, not a regex, not a branch a client can steer (§11).
 */
const LOCAL_HOST: HostSelector = { kind: "local" };
// Turns per history page. "Show entire history" means the WHOLE conversation, so the client asks for
// everything and this ceiling is a safety net against a pathological log, not the normal path — a
// 1400-turn session is ~1.4 MB raw / ~400 KB gzipped, which a tailnet link serves fine. The default
// only applies when a caller omits `limit` entirely.
const DEFAULT_HISTORY_LIMIT = 200;
const MAX_HISTORY_LIMIT = 5000;
// A tab supports rename + close — an action group like the pane route. The `/api/tab` POST above
// (create) is an exact match on `/api/tab`, so it never collides with this `/api/tab/<id>/<action>`.
const TAB_ACTION_ROUTE = /^\/api\/tab\/([^/]+)\/(rename|close)$/;
// A space supports rename only, and only on an adapter that declares `renameSpace` (a durable program that
// takes `caps.rename`). `/api/space/<id>/rename` is a new path: the create route is `/api/workspace`.
const SPACE_ACTION_ROUTE = /^\/api\/space\/([^/]+)\/rename$/;
// A durable program's own history (M53 spec 11, WIRE.md 7.16): its conversation list, the items of one, and a
// reopen. Asked of the machine the program runs on; `bridge/crew/forward.ts` mirrors both one-for-one.
const DURABLE_CONVERSATIONS_ROUTE = /^\/api\/durable\/conversations$/;
const DURABLE_CONVERSATION_ROUTE = /^\/api\/durable\/conversation\/([^/]+)\/(items|reopen)$/;

/**
 * `GET /api/stt/model/<sha256>` (ADR 0096 Decision 9). The segment is matched as an opaque value and
 * only ever COMPARED with the held model's hash (bridge/stt/whistle-http.ts), never made into a path.
 * Lead-local: `bridge/crew/forward.ts` does not list it.
 */
const STT_MODEL_ROUTE = /^\/api\/stt\/model\/([^/]+)$/;

/**
 * `GET /api/blobs/<hash>` — one content-addressed image out of a pi/omp journal's blob store.
 *
 * The hash is matched as an opaque segment here and validated by {@link isBlobHash} in the handler,
 * exactly as `PANE_ROUTE` matches a pane id and `decodeURIComponent` interprets it: a route grammar
 * says where a request goes, never whether its argument is well formed. `bridge/crew/forward.ts`
 * mirrors this shape one-for-one (`forward.test.ts` pins the correspondence), because a blob lives
 * on the machine whose journal named it and is therefore a forwarded READ.
 */
const BLOB_ROUTE = /^\/api\/blobs\/([^/]+)$/;

/**
 * `GET /api/project-picture/<version>` (ADR 0160): the picture a pane's `collie.toml` names, by the
 * version the snapshot carried. The segment is matched opaque here and checked in the handler; the
 * bridge serves only a picture it resolved itself, never a path the client names. Session-scoped like
 * a blob, so a `?host=` read reaches the member whose disk holds the picture. `bridge/crew/forward.ts`
 * mirrors this shape one-for-one (`forward.test.ts`).
 */
export const PROJECT_PICTURE_ROUTE = /^\/api\/project-picture\/([^/]+)$/;

/**
 * `GET /api/hill/media/<decision id>/<media id>` (M96): one image of a decision, as its bytes. Both
 * segments are matched as opaque values here and checked against their patterns in the handler
 * (`hillMediaRoute`) before anything else, and only a pair the store holds names a file. Lead-local,
 * like the rest of the hill: not forwarded across a crew link.
 */
const HILL_IMAGE_ROUTE = /^\/api\/hill\/media\/([^/]+)\/([^/]+)$/;
/** `GET /api/trick-views/media/<set id>/<media id>`: one picture of an agent view's screen. Both ids are checked before any path is built. */
const VIEW_IMAGE_ROUTE = /^\/api\/trick-views\/media\/([^/]+)\/([^/]+)$/;

/**
 * Walky talky's list for one pane (M62): the messages that reached it, newest first, each with its
 * newest receipt. Read-gated like the pane read. A route of its own beside `PANE_ROUTE`: a `?host=`
 * read is forwarded to the member that owns the pane and answered from that member's own log
 * (CREW_PROTOCOL.md §21, added 2026-10-18), through the same gate every other pane read crosses.
 *
 * The same path carries the lead's message to a member (CREW_PROTOCOL.md §21): a POST, reached only
 * through the crew dispatch, answered by walky's own handler (`bridge/walky/crew.ts`), never by the
 * phone's reply. `bridge/crew/forward.ts` mirrors this literal one-for-one (`forward.test.ts`).
 */
const WALKY_PANE_ROUTE = /^\/api\/pane\/([^/]+)\/walky$/;

/**
 * `POST /api/ask/<id>`: one Answer to a single-use ask (M56 spec 08), and the hook hold card's tap (spec
 * 12). Session-scoped, so a `?host=` answer is forwarded to the member whose ask book minted the id, and
 * the member answers it through this same route with its own gate and audit. `bridge/crew/forward.ts`
 * mirrors this literal one-for-one (`forward.test.ts`).
 */
const ASK_ROUTE = /^\/api\/ask\/([^/]+)$/;
/**
 * The two take-backs of a held walky talky message (M62 spec 03). `POST /api/walky/<id>/cancel`: the
 * sender's, for an operator message, from a paired device. `POST /api/pane/<pane>/walky/<id>/drop`: the
 * pane owner's, for a message held for that pane, on the machine that owns the pane (no `?host=`
 * forward: a member's held message is dropped on the member). Both are writes under the browser gate.
 */
// The id's shape is the handler's check (`isWalkyId`), so the route table keeps one shape of segment.
const WALKY_CANCEL_ROUTE = /^\/api\/walky\/([^/]+)\/cancel$/;
const WALKY_DROP_ROUTE = /^\/api\/pane\/([^/]+)\/walky\/([^/]+)\/drop$/;
/**
 * Deliver now (M99 spec 05, decision of 2026-11-13): `POST /api/pane/<pane>/walky/<id>/deliver`, the pane
 * owner's, for one message held for their draft, on the machine that owns the pane, under the browser
 * gate like Drop.
 */
const WALKY_DELIVER_ROUTE = /^\/api\/pane\/([^/]+)\/walky\/([^/]+)\/deliver$/;
// Collie tricks (M94 slice 01): a tap on a trick's control, on this bridge's own host. The list and the
// parts are `GET /api/tricks`, an exact path below.
const TRICKS_TAP_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/tap$/;
// And the off switch (M94 slice 04): write-gated like the tap, the same file `collie trick on|off` writes.
const TRICKS_SWITCH_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/switch$/;
/** The switch for tricks as a whole: two segments, so it never meets a trick's `<host>/<id>/switch`. */
const TRICKS_FEATURE_ROUTE = "/api/tricks/switch";
/** A client's read of the parts (bridge/tricks/read.ts): two segments too, so it never meets a trick's own routes. */
const TRICKS_PARTS_ROUTE = "/api/tricks/parts";
// Pairing by a request a paired phone approves (ADR 0139, bridge/pair-request.ts). The asking browser's
// poll is OPEN (its poll secret, in a header, is its credential; `OPEN_API_PATTERNS`), and the approver's
// read and answer of one request need a paired device's token (`pairApproveGateLevel`). Each id's shape
// is the handler's check, so the route table keeps one shape of segment.
const PAIR_REQUEST_ROUTE = /^\/api\/pair\/request\/([^/]+)$/;
const PAIR_APPROVE_ROUTE = /^\/api\/pair\/approve\/([^/]+)$/;
// Update this trick without asking, and go back one version (crew slice 3): write-gated like the switch.
const TRICKS_AUTO_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/auto$/;
const TRICKS_UNDO_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/undo$/;
// A trick's settings (contract 3): one field's value, write-gated like the switch.
const TRICKS_VALUE_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/value$/;
/** `POST /api/tricks/<host>/<id>/remove` (ADR 0168): remove a trick of this machine that is off. */
const TRICKS_REMOVE_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/remove$/;
// And a picture of the trick's own `media/` folder (M94 review 11), read-gated like the list. Group 3 is
// `media/` and the file; bridge/tricks/media.ts checks it before any path is built.
export const TRICKS_MEDIA_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/(media\/.+)$/;
// And a trick's code for the About sheet's folds (package F), read-gated like the list: the approved copy's
// bytes, masked, marked by the text search. Group 1 the host, group 2 the trick id; `?file=` names one file.
const TRICKS_CODE_ROUTE = /^\/api\/tricks\/([^/]+)\/([^/]+)\/code$/;
// The official list (bridge/tricks/official.ts): add or update one entry. Group 1 the trick id, group 2 the verb.
const TRICKS_OFFICIAL_ROUTE = /^\/api\/tricks\/official\/([^/]+)\/(add|update)$/;
// A repository's index (bridge/tricks/repo-index.ts): read it, or add one trick it lists. Group 1 the verb.
const TRICKS_REPO_ROUTE = /^\/api\/tricks\/repo\/(list|add)$/;

/**
 * How long a worktree create may hold its connection open, in seconds (ADR 0089). Bun drops a request
 * that has been idle for 10 s unless the route calls `server.timeout`, so a create must ask for more.
 * The bound is above `WORKTREE_ADD_TIMEOUT_MS` (60 s, bridge/worktree-add.ts, the time `git worktree
 * add` may run) plus the launcher's wait, so the bridge always answers before the listener gives up.
 * The phone waits 75 s (web/src/lib/api.ts), so a phone that gave up retries into the receipt.
 */
const WORKTREE_ROUTE_BUDGET_S = 90;

/**
 * How long the three update starts (`/api/update`, `/rollback`, `/back`) may hold their connection, in
 * seconds: the forced preflight's own 30 s ceiling (`PREFLIGHT_TIMEOUT_MS` in `index.ts`) plus the
 * launch's 8 s manager budget (`SYSTEMD_PROBE_BUDGET_MS`), rounded up. Without it Bun closes a
 * connection that is idle for 10 s, and a launch that waited out a slow manager answered nobody.
 */
const UPDATE_ROUTE_BUDGET_S = 40;

/**
 * `GET /api/workspace/<id>/changes` — the Changes view asked by workspace rather than by pane
 * (ADR 0065). The same list every pane of that workspace shows. A READ, forwarded with `?host=` like
 * the pane route: `bridge/crew/forward.ts` mirrors this shape and `forward.test.ts` pins it.
 */
const WORKSPACE_CHANGES_ROUTE = /^\/api\/workspace\/([^/]+)\/changes$/;

/**
 * `GET /api/workspace/<id>/files` — the Files view asked by workspace (ADR 0083): one folder or one
 * file under the same root the workspace's Changes list reads. A READ that needs an authorised
 * device (`device-read`), forwarded with `?host=` like the Changes route: `bridge/crew/forward.ts`
 * mirrors this shape and `forward.test.ts` pins it.
 */
const WORKSPACE_FILES_ROUTE = /^\/api\/workspace\/([^/]+)\/files$/;

/**
 * `POST /api/pane/<id>/files/exist` and `POST /api/workspace/<id>/files/exist`: which of up to 64
 * root-relative paths exist under the Files root (ADR 0088), so the pane view links only a path that
 * opens. The same root, checks and `device-read` gate as the Files read; one `lstat` per path and no
 * byte read. Not forwardable this round: `bridge/crew/forward.ts` does not list them, so a pane on a
 * member answers the lead's 501 and the phone draws its paths as text.
 */
const PANE_FILES_EXIST_ROUTE = /^\/api\/pane\/([^/]+)\/files\/exist$/;
const WORKSPACE_FILES_EXIST_ROUTE = /^\/api\/workspace\/([^/]+)\/files\/exist$/;

/**
 * `GET /api/pane/<id>/files/image?path=` and `GET /api/workspace/<id>/files/image?path=`: one picture
 * under the Files root, as its own bytes (ADR 0090). The same root, checks and `device-read` gate as
 * the Files read, a 16 MiB cap, and a type read off the bytes, never the name. Forwarded with `?host=`
 * like the Files read: `bridge/crew/forward.ts` mirrors both shapes and `forward.test.ts` pins them.
 */
const PANE_FILES_IMAGE_ROUTE = /^\/api\/pane\/([^/]+)\/files\/image$/;
const WORKSPACE_FILES_IMAGE_ROUTE = /^\/api\/workspace\/([^/]+)\/files\/image$/;

/**
 * `GET /api/pane/<id>/claude-commands`: the commands the pane's agent would load in its cwd, read off
 * this machine's disk: Claude Code's and seven other agents' (`bridge/agent-skills.ts`, which keeps
 * the route's first name). Any other agent answers an empty list. The pane id is only looked up in
 * the snapshot; the cwd the read starts from is the one the multiplexer reported, never the
 * request's. Not in `FORWARDABLE`: a pane on a crew member answers the lead's 501, and the phone
 * keeps the palette it already had. A read of this machine's disk, so it asks `device-read` like the
 * Files routes.
 */
const PANE_CLAUDE_COMMANDS_ROUTE = /^\/api\/pane\/([^/]+)\/claude-commands$/;

/**
 * `GET /api/pane/<id>/subagent/<agentId>`: one Claude subagent's own JSONL transcript
 * (`<session-uuid>/subagents/agent-<agentId>.jsonl`), read on demand when the operator opens a
 * subagent card's sheet. Both `paneId` and `agentId` are opaque identifiers; `agentId` is checked
 * against `isAgentId` and resolved through `containedRealpath` inside the parent session's folder.
 * Not in `FORWARDABLE`: a pane on a crew member answers the lead's 501, and the sheet falls back to
 * the report folded onto the card.
 */
const PANE_SUBAGENT_ROUTE = /^\/api\/pane\/([^/]+)\/subagent\/([^/]+)$/;

/**
 * `GET /api/machines/<id>/history` and `POST /api/machines/<id>/alerts` (ADR 0084). The id is a
 * machine's member id, matched as an opaque segment and only ever LOOKED UP in the roster, never
 * decoded into anything else. Not forwardable: the lead keeps every machine's history and rules
 * itself, so `bridge/crew/forward.ts` names neither and a `?host=` here addresses nothing.
 */
const MACHINE_ROUTE = /^\/api\/machines\/([^/]+)\/(history|alerts)$/;

/**
 * Header the web app sets on its own pane reads, and the ONLY thing that lets a read mark a pane
 * seen. See {@link marksPaneSeen} for why a header, of all things, is the check.
 */
export const SEEN_HEADER = "x-collie-seen";

/**
 * Whether this request proves it came from Collie's own page, and may therefore stamp the pane as
 * seen (bridge/activity.ts).
 *
 * This exists because marking-seen made a **read-level GET mutate server state**, which it never did
 * before. `checkAccess` deliberately does not demand an `Origin` on reads — browsers omit it on
 * same-origin GETs, so demanding one would reject the real client — and that exemption was safe only
 * while reads had no side effects. Without this check, a page the operator visits while on the
 * tailnet could fire `<img src="https://collie…/api/pane/w1:p1">` at guessable pane ids and silently
 * clear the "Ready · unseen" section: the response is opaque to the attacker, but the write lands,
 * and the operator simply stops being told their agents finished.
 *
 * A custom request header is the check because a no-cors cross-site request **cannot set one** —
 * doing so promotes it to a preflighted CORS request, and the bridge answers no preflight. Our own
 * same-origin `fetch` sets it freely.
 *
 * Write actions (reply/keys/upload/close/rename) need no header: they already cleared
 * `guard(…, "write")`, which requires an `Origin`. `history` and `changes` are reads despite being
 * action segments, so they need the header like any other read. The web app sends it on history
 * (reading the transcript is looking at the pane) and not on changes (a git view of the folder is
 * not the pane's conversation).
 */
export function marksPaneSeen(req: Request, action: string | undefined): boolean {
  // `seen` sets or clears the seen mark explicitly from its JSON body (`{ seen: boolean }`), so
  // the generic entry hook must not pre-stamp `noteSeen` before `{ seen: false }` runs.
  if (action === "seen") return false;
  // A person putting a session under another one (ADR 0205) is no look at the pane, with or without the header.
  if (action === "parent") return false;
  // Taking a program's copy (ADR 0206) is no look at the pane either.
  if (action === "clipboard") return false;
  if (req.headers.get(SEEN_HEADER) !== null) return true;
  // Pins are the operator's notes on a session, not a look at the pane: only the header says "seen".
  if (action === "pins") return false;
  return action !== undefined && !isPaneReadAction(action);
}

/**
 * The action segments that only READ: `history` reads the agent's log, `chat` reads what is new in
 * that same log (journal/live.ts), `changes` runs read-only git over the pane's folder (ADR 0065).
 * Every other segment types into or restructures a terminal. `bridge/crew/forward.ts` decides a
 * forwarded route's kind the same way.
 */
export function isPaneReadAction(action: string | undefined): boolean {
  return action === "history" || action === "chat" || action === "changes" || action === "files";
}

/**
 * Does this request write INPUT into a pane: typed text (`reply`) or keys (`keys`)? Those are the two
 * routes after which the operator watches the pane for an effect, so a landed one puts the engine
 * that owns the pane into its hot cadence (state-engine.ts § noteInput). Structural writes (close,
 * rename, focus, a new tab) settle their own topology and need no intent; an upload types nothing.
 * Settling starts the re-read and does not wait for it (see `settleTopology`).
 */
export function isPaneInput(pathname: string, method: string): boolean {
  if (method !== "POST") return false;
  const action = pathname.match(PANE_ROUTE)?.[2];
  return action === "reply" || action === "keys";
}

/**
 * Does this request change what a machine HAS: a launch, a new space, worktree or tab, or a pane or tab closed
 * or renamed? On the owning host each of those settles itself (`settleTopology`). Forwarded to a
 * member, the member settles and the lead does not: the lead sees the member only through its sweep,
 * which rides the primary engine's tick, so a pane launched on a member stayed a shell, or missing,
 * on the phone for up to one idle interval (12 s; workshop, 2026-10-14). The forward branch gives
 * these the same hot spell an input buys.
 */
const TOPOLOGY_CREATES: ReadonlySet<string> = new Set(["/api/launch", "/api/workspace", "/api/tab", "/api/worktree"]);
/**
 * Not topology, but the same wait: a walky talky switch set on a member shows on the phone only through the lead's
 * sweep (M89 spec 04), and so does a move (ADR 0202), which changes the order a member's rows come in.
 */
const SWEEP_WAITS: ReadonlySet<string> = new Set(["/api/walky/off", "/api/order"]);
export function isTopologyWrite(pathname: string, method: string): boolean {
  if (method !== "POST") return false;
  if (TOPOLOGY_CREATES.has(pathname)) return true;
  if (TAB_ACTION_ROUTE.test(pathname)) return true;
  if (SWEEP_WAITS.has(pathname)) return true;
  const action = pathname.match(PANE_ROUTE)?.[2];
  return action === "close" || action === "rename" || action === "seen" || action === "parent";
}

/**
 * Is this request the Cancel or Dismiss on a queued row, by the pane it sits on (`DELETE
 * /api/pane/:id/held?request=<id>`, issue 740)? Only a DELETE is: a GET or a POST at `held` is no cancel
 * and falls to the pane block's 405, so nothing but the person's tap ends a held send.
 */
export function isHeldCancel(pathname: string, method: string): boolean {
  return method === "DELETE" && pathname.match(PANE_ROUTE)?.[2] === "held";
}

/** Answer `res`, and when it landed, tell `engine` an input was written (§ isPaneInput). */
/**
 * The local door's rule for keys (ADR 0181, decision 3): keys from a door caller to a pane that shows a
 * dialog must name the dialog's prompt (`expected_prompt`), else `409 door.keys_unbound`, because a program's
 * unbound "1, Enter" on a permission menu is the accident the binding stops. Null for every request that did
 * not come through the door: the phone's path does not change. A durable agent's ask is answered by id
 * (`/answer`), and its pane refuses raw keys anyway (ADR 0101).
 */
export async function doorKeysUnbound(req: Request, engine: Pick<StateEngine, "current">, paneId: string): Promise<Response | null> {
  if (doorCallerOf(req) === null) return null;
  const fields = asJsonRecord(await req.clone().json().catch((): JsonValue => null)) ?? {};
  // An empty or whitespace binding is no binding on the door (doorBindingNamed).
  if (doorBindingNamed(fields.expected_prompt)) return null;
  const view = engine.current().agents.find((p) => p.paneId === paneId);
  return view !== undefined && isQuestionPane(view) ? doorRefusal("door.keys_unbound") : null;
}

export function afterPaneInput(engine: Pick<StateEngine, "noteInput">, res: Response): Response {
  if (res.ok) engine.noteInput();
  return res;
}

/**
 * The gate level a pane route asks at. A plain read for the pane itself and for `history`, `chat`
 * and `changes`; `device-read` for `files`, which is a read that needs an authorised device (ADR 0083:
 * it exposes every file under the root, which Changes does not); a write for everything that types
 * into or restructures a terminal. `pins` reads for a GET and writes otherwise (M90).
 *
 * No audit line is written for a Files or Changes read. The audit log records what reaches a
 * terminal, and a line per folder tap would bury the lines that matter.
 */
export function paneGateLevel(action: string | undefined, method?: string): GateLevel {
  if (action === "files") return "device-read";
  // The pins list is a read; pinning and unpinning write the machine's pins file (M90). Absent, a write.
  if (action === "pins") return method === "GET" ? "read" : "write";
  return !action || isPaneReadAction(action) ? "read" : "write";
}

/**
 * The `/api/config` body. Pure, and exported for that reason: the handler lives inside `Bun.serve`,
 * which `bun test` cannot stand up (CLAUDE.md), so the shape is asserted here instead.
 *
 * `mode` is present only when this collie is in a crew — see {@link modeForWire}. A solo instance's
 * body is byte-identical to the pre-federation one, which is the whole zero-tax point; a client
 * reads the mode as `mode ?? "solo"`.
 */
/**
 * Who is asking for a session-scoped route, and everything that differs between them.
 *
 * There are exactly two implementations and there must never be a third: the browser at this
 * collie's front door, and a lead over an admitted crew link (CREW_PROTOCOL.md §5). Each route
 * handler below is written once and consumes this — so the answer to "does a peer run the same code
 * my phone does?" is structural rather than a promise.
 */
interface RouteCaller {
  /**
   * `(host, session)` → the runtime to act on, or the Response refusing/answering it. For a browser
   * this may resolve to *another machine*, in which case the request is forwarded and the peer's own
   * response comes back here (§9.1). For a crew caller it is always local.
   *
   * `merge` is the one way a route changes a forwarded answer on the lead, and one route passes it:
   * `GET /api/launchers`, which adds the lead's rows to a member's answer (ADR 0127). `write` is the
   * one way a route changes a forwarded body: `POST /api/launch` and `POST /api/worktree`, which carry
   * a lead row to the member (ADR 0127 point 3). A local runtime and the crew caller ignore both.
   */
  resolve(merge?: LeadMerge, write?: LeadWrite): Promise<SessionRuntime | Response>;
  /**
   * The caller's own authorisation at this level, or `null` to proceed. `device-read` is a read that
   * needs the write level's device factors (ADR 0083) without the write level's `Origin` rule.
   */
  gate(level: GateLevel): Response | null;
  /** The device a write is attributed to. */
  device(): string | null;
  /** Where a write's audit line lands — the peer's is pre-stamped `via:"crew"` + originator (§12). */
  readonly audit: AuditLog;
  /**
   * `crew` on the crew caller: a phone-added launcher row then records that the lead forwarded it, so
   * a forget the lead sends later reaches it (ADR 0094). Absent on the browser caller.
   */
  readonly via?: "crew";
}

/**
 * One adapter's declaration, as the phone reads it (M10/06).
 *
 * Takes the two fields off {@link MuxAdapter} rather than the adapter itself, so this stays a pure
 * function `bun test` can call — and so it is obvious that publishing capabilities cannot reach into
 * a multiplexer.
 *
 * `notes` is filtered to the ABSENT capabilities. A note on a supported one explains nothing to an
 * operator (Herdr ships one, about how its scrollback depth is known), and shipping it would put
 * developer prose on the wire for every page load of the reference adapter.
 */
export function muxConfigBody(mux: MuxPublication): MuxConfig {
  const decl = mux.capabilities;
  const notes: Partial<Record<MuxCapability, string>> = {};
  for (const cap of MUX_CAPABILITIES) {
    if (decl.supports[cap]) continue;
    const note = decl.notes[cap];
    if (note !== undefined) notes[cap] = note;
  }
  const wire: MuxConfig = {
    name: mux.mux,
    capabilities: { ...decl.supports },
    unsupportedKeys: [...decl.unsupportedKeys],
    notes,
    // Unconditional, like `capabilities`: the declaration is total, so there is nothing to omit and
    // an absent key means "a bridge too old to know", which the phone already reads as `"many"`.
    spaces: decl.spaces,
  };
  // Assigned only when the adapter actually has a mark — the key's ABSENCE is what tells the phone
  // to render its text alone, so a bridge that published `logoUrl` unconditionally would point every
  // header at a 404.
  if (mux.logo !== undefined) wire.logoUrl = MUX_LOGO_PATH;
  // Unconditional, unlike the mark: every adapter answers this, and it is the whole point of the
  // field that the phone can tell "this bridge says push" from "this bridge is too old to say".
  wire.topologyLatency = decl.topologyLatency;
  // Unconditional too: an empty list is the answer "this multiplexer reports no pane signal", and an
  // absent key means a bridge too old to say, which the phone reads the same way (bridge/mux/pane-signals.ts).
  wire.paneSignals = [...decl.paneSignals];
  return wire;
}

/**
 * What `/api/config?session=` publishes for a LOCAL session (M55), given the runtime `registry.get`
 * answered: `"unknown"` for a named session the registry does not hold (the route's 404), `undefined`
 * for the primary (the route then builds the body it always built, byte for byte), else the named
 * session's own block, with its mark under `?session=`.
 */
export function sessionConfigMux(
  runtime: { readonly name: string; readonly isPrimary: boolean; readonly herdr: MuxPublication } | undefined,
  session: string | undefined,
): MuxConfig | undefined | "unknown" {
  if (runtime === undefined) return session === undefined ? undefined : "unknown";
  return runtime.isPrimary ? undefined : sessionMuxWire(runtime);
}

/**
 * A non-primary session's mux block (M55): the session's own declaration, with its mark served under
 * `?session=<name>`, because the bare logo path answers the primary's. The name is a registry key the
 * bridge chose, encoded for the query.
 */
export function sessionMuxWire(rt: { readonly name: string; readonly herdr: MuxPublication }): MuxConfig {
  const wire = muxConfigBody(rt.herdr);
  if (wire.logoUrl !== undefined) wire.logoUrl = `${MUX_LOGO_PATH}?session=${encodeURIComponent(rt.name)}`;
  return wire;
}

/**
 * What publishing an adapter needs off it — its name, its declaration, and its mark.
 *
 * The three FIELDS rather than the {@link MuxAdapter} itself, so this stays a pure shape `bun test`
 * can build by hand, and so it is structurally obvious that publishing a config cannot reach into a
 * multiplexer.
 */
interface MuxPublication {
  readonly mux: string;
  readonly capabilities: MuxCapabilityDeclaration;
  readonly logo?: string;
}

/**
 * `GET /api/mux/logo.svg` — the active adapter's mark, as the adapter wrote it.
 *
 * Pure + exported: the handler lives inside `Bun.serve`, which `bun test` cannot stand up, so the
 * headers are asserted against this instead.
 *
 * The two headers this adds beyond {@link secure}'s are the SVG-serving hardening, and they are not
 * decoration. An SVG is a document, not a picture: served same-origin it could in principle carry
 * script, so `Content-Security-Policy: sandbox` drops the whole response into an opaque origin with
 * scripting off. `nosniff` (already on every response) then keeps a browser from re-deciding what
 * these bytes are. Collie's own three logos contain no script — bridge/mux/logo.test.ts pins that
 * for each of them — but the bytes come from an ADAPTER, and the next adapter's author is not
 * necessarily in this repo.
 *
 * Caching follows the dist rule (see {@link cacheControlFor}): the path is not content-addressed and
 * its bytes change with a release, so `no-cache` + a strong ETag means a warm client spends a 304
 * and no body, while a rebuilt bridge is picked up on the next load rather than at the end of some
 * max-age.
 */
export function muxLogoResponse(svg: string, ifNoneMatch: string | null): Response {
  const etag = computeEtag(svg);
  const headers = {
    "content-type": "image/svg+xml; charset=utf-8",
    "cache-control": "no-cache",
    "content-security-policy": "sandbox",
    etag,
  };
  if (notModified(ifNoneMatch, etag)) {
    // RFC 7232 §4.1: a 304 echoes the validators and carries no body.
    return secure(new Response(null, { status: 304, headers }));
  }
  return secure(new Response(svg, { headers }));
}

/**
 * `GET /api/fonts/<basename>` — one operator-supplied font file, exactly as it sits on their disk.
 *
 * Pure + exported for the reason {@link muxLogoResponse} is: the handler lives inside `Bun.serve`,
 * which `bun test` cannot stand up, so the headers are asserted against this instead. The caching
 * shape is muxLogoResponse's, deliberately unchanged — `no-cache` + a strong ETag over the bytes, so
 * a warm client spends a 304 and no body, and an operator who replaces the file gets the new one on
 * the next load rather than at the end of some max-age they cannot clear from a phone.
 *
 * `content-type` is the literal `font/woff2` and is never derived from the name. The grammar only
 * ever admits a `.woff2`, so a sniffed or mapped type could only ever be a way to be wrong.
 */
export function operatorFontResponse(
  // `Uint8Array<ArrayBuffer>`, not the default `ArrayBufferLike`: a view over a SharedArrayBuffer is
  // not a `BodyInit`, and this is the type `Bun.file().bytes()` already hands back.
  bytes: Uint8Array<ArrayBuffer>,
  ifNoneMatch: string | null,
): Response {
  const etag = computeEtag(bytes);
  const headers = {
    "content-type": "font/woff2",
    "cache-control": "no-cache",
    etag,
  };
  if (notModified(ifNoneMatch, etag)) {
    // RFC 7232 §4.1: a 304 echoes the validators and carries no body.
    return secure(new Response(null, { status: 304, headers }));
  }
  return secure(new Response(bytes, { headers }));
}

/**
 * The ceiling on one blob the bridge will serve: 16 MiB.
 *
 * A blob is a screenshot an agent took, and a phone on a cellular link is the reader — so the number
 * is the point at which sending it costs more than it is worth, not a disk limit. It is also a bound
 * on what a single request can pull off this machine: the store is content-addressed, so a caller
 * who has a hash can ask for those bytes, and nothing else caps the size of a file an agent wrote
 * there. Above it the answer is a 413, which says "too big" rather than timing out mid-stream.
 */
export const BLOB_MAX_BYTES = 16 * 1024 * 1024;

/**
 * Magic bytes → content type, as a table.
 *
 * **`Bun.file(path).type` is useless here and that is not a Bun fault:** a blob's name IS its
 * sha-256 digest, so the file has no extension, and every extension-driven guess lands on
 * `application/octet-stream`. The bytes are the only evidence there is, so they are what is read.
 *
 * `offset` exists for the one format whose marker is not at the start: WebP writes `RIFF` at 0 and
 * `WEBP` at 8. An unmatched header stays `application/octet-stream` — the browser then declines to
 * render it, which is the right answer for a file that is not a picture.
 */
const BLOB_MAGIC: readonly { readonly type: string; readonly offset: number; readonly bytes: readonly number[] }[] = [
  { type: "image/png", offset: 0, bytes: [0x89, 0x50, 0x4e, 0x47] },
  { type: "image/jpeg", offset: 0, bytes: [0xff, 0xd8, 0xff] },
  { type: "image/gif", offset: 0, bytes: [0x47, 0x49, 0x46] },
  { type: "image/webp", offset: 0, bytes: [0x52, 0x49, 0x46, 0x46] },
  { type: "image/webp", offset: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
];

/** How many leading bytes {@link sniffBlobType} needs — the longest marker's end. */
const BLOB_SNIFF_BYTES = 12;

/** The content type of a blob, read off its leading bytes. Pure + exported so the table is tested. */
export function sniffBlobType(head: Uint8Array): string {
  const matches = (m: { offset: number; bytes: readonly number[] }): boolean =>
    m.bytes.every((b, i) => head[m.offset + i] === b);
  // WebP needs BOTH of its rows, so it is asked for as a pair rather than by the first row alone.
  if (BLOB_MAGIC.filter((m) => m.type === "image/webp").every(matches)) return "image/webp";
  const hit = BLOB_MAGIC.find((m) => m.type !== "image/webp" && matches(m));
  return hit?.type ?? "application/octet-stream";
}

/**
 * `GET /api/blobs/<hash>` — the bytes a pi/omp journal named, served back to the phone.
 *
 * Exported and taking its roots as an argument so every branch below is exercised under `bun test`
 * without standing up Bun.serve (CLAUDE.md): a refused hash, a hash nothing holds, a file over the
 * cap, and the content type of a png and a jpeg.
 *
 * **Nothing keeps it.** `private, no-store`, and no ETag: the browser's HTTP cache is not wiped when a
 * pairing ends (the phone's wipe clears what Collie stored, not what the browser cached), so a blob
 * kept there would outlive the device's access to it. The phone holds the bytes it fetched as an
 * object URL in memory for as long as it shows them, so a validator would buy nothing: with nothing
 * stored, no browser ever has one to send back. The body is `Bun.file(real)` rather than
 * `await file.bytes()` — the runtime streams it, and a 16 MiB screenshot is never held whole in this
 * process.
 */
export async function blobRoute(hash: string, sessionRoots: readonly string[]): Promise<Response> {
  if (!isBlobHash(hash)) return text("invalid blob hash", 400);
  const real = await resolveBlobPath(hash, sessionRoots);
  if (real === null) return text("blob not found", 404);
  const meta = await statFile(real);
  if (meta === null) return text("blob not found", 404); // vanished between resolve and stat
  if (meta.size > BLOB_MAX_BYTES) {
    return text(`blob too large (max ${String(Math.round(BLOB_MAX_BYTES / (1024 * 1024)))} MB)`, 413);
  }
  const headers = {
    "content-type": "application/octet-stream",
    // The operator's own pane output (images): no shared cache, and no cache on the phone either,
    // because the browser's cache survives the wipe that ends a pairing (see above).
    "cache-control": "private, no-store",
  };
  const file = Bun.file(real);
  headers["content-type"] = sniffBlobType(new Uint8Array(await file.slice(0, BLOB_SNIFF_BYTES).arrayBuffer()));
  return secure(new Response(file, { headers }));
}

export function bridgeConfigBody(opts: {
  push: boolean;
  vapidPublicKey: string;
  build: string;
  mode: CrewRuntime["mode"];
  /**
   * The active adapter, when there is one. Optional so the crew-mode assertions below (and any
   * caller that has no session registry) stay about the crew and nothing else; the real handler
   * always passes it.
   */
  mux?: MuxPublication;
  /**
   * A MEMBER's own block, already in wire shape, for `/api/config?host=<member>` (M22/03).
   *
   * When present it REPLACES what `mux` would have produced, in the same position, so a member's
   * answer differs from the lead's in the block's contents and in nothing else. Absent means "answer
   * for this host", which is both the solo body and the lead's own answer with no `host=` on it.
   */
  muxWire?: MuxConfig;
  /**
   * The operator's own palette rows. Omitted entirely when there are none, so an operator who never
   * wrote a `commands.toml` ships the same payload as before — the same reasoning `mode` follows.
   */
  operatorCommands?: readonly OperatorCommand[];
  /** The operator's own Keys-tray rows. Same omit-when-empty rule as `operatorCommands`. */
  operatorKeys?: readonly OperatorKeyRow[];
  /** The operator's own keyboard shortcuts. Omitted when `shortcuts.toml` holds no `[keys]` table. */
  operatorShortcuts?: OperatorShortcuts | null;
  /** The operator's own Quick-dock groups. Same omit-when-empty rule as `operatorCommands`. */
  operatorQuickReplies?: readonly OperatorQuickReplyRow[];
  /**
   * The operator's own UI typefaces. Same omit-when-empty rule as `operatorCommands` — and the same
   * live-by-mtime contract, so a `theme.toml` edit reaches a device on its next page load, never
   * mid-session (ADR 0033).
   */
  operatorFonts?: readonly OperatorFontRow[];
  /**
   * Speech-to-text, when a provider resolved. Omitted entirely otherwise — an operator who
   * configured none ships the same payload as before, the same rule `mode` follows.
   */
  stt?: SttCapability;
  /** The Whistle model and the host engine's switch (ADR 0096). Omitted when absent, like `stt`. */
  whistle?: WhistleStatus;
  /**
   * What this host accepts as an attachment. Optional here for the reason `mux` is — the crew-mode
   * assertions build this body by hand and are about the crew — and always passed by the real
   * handler, so an absent key on the wire means an older bridge and nothing else.
   */
  upload?: UploadCapability;
  /**
   * Whether this bridge masks secret shapes before text leaves the machine (`cfg.redact`). Optional
   * for the reason `upload` is, plus one more: a `?host=<member>` answer leaves it out, because the
   * member's own switch is not in the capability block the lead holds.
   */
  redact?: boolean;
  /** The API number (M102 spec 14). Optional for the reason `upload` is; the real handler passes it. */
  apiVersion?: number;
  /**
   * The `place` grammar this host's `POST /api/launch` reads (M110, `LAUNCH_PLACE_VERSION`). On a
   * `?host=<member>` answer, what that member announced in its last hello, and omitted when it announced
   * none. Optional for the reason `upload` is; the real handler passes it.
   */
  launchPlace?: number;
  /**
   * The suggested-prompts contract number of this host (ADR 0200, `SUGGESTIONS_VERSION`): its panes may carry
   * `suggestions`. On a `?host=<member>` answer, what that member announced in its last hello, capped at the
   * lead's own, and omitted when it announced none. Optional for the reason `upload` is.
   */
  suggestions?: number;
  /**
   * The file-mention contract number of this host (ADR 0203, `MENTION_VERSION`): its panes may carry `mention`
   * and its pane Files listing `cwdDir`. On a `?host=<member>` answer, by the rule `suggestions` follows.
   */
  mention?: number;
  /**
   * The seen route's number this host reads (ADR 0201, `bridge/pane-seen.ts`). On a `?host=<member>` answer, the
   * lower of what that member announced and this lead's own; omitted when it announced none. Optional for the
   * reason `upload` is; the real handler passes it.
   */
  paneSeen?: number;
  /**
   * The order route's number this host reads (ADR 0202, `bridge/order-store.ts`), per host as {@link launchPlace}
   * is. Optional for the reason `upload` is; the real handler passes it.
   */
  order?: number;
  /**
   * The relation contract's number this host serves (ADR 0204, `bridge/pane-relation.ts`), per host as
   * {@link launchPlace} is. Optional for the reason `upload` is; the real handler passes it.
   */
  paneRelation?: number;
  /**
   * The number of a client's tricks read this machine serves (`TRICKS_API_VERSION`, bridge/tricks/read.ts). Never
   * on a `?host=<member>` answer: a member's tricks are not read through its lead. Optional for the reason `upload` is.
   */
  tricks?: number;
}): BridgeConfig {
  const mode = modeForWire(opts.mode);
  const mine = opts.operatorCommands ?? [];
  const myKeys = opts.operatorKeys ?? [];
  const myReplies = opts.operatorQuickReplies ?? [];
  const myFonts = opts.operatorFonts ?? [];
  const wire: BridgeConfig = {
    push: opts.push,
    vapidPublicKey: opts.vapidPublicKey,
    build: opts.build,
  };
  // Assigned, never conditionally spread: a solo instance's body must carry NEITHER key, byte for
  // byte as before the crew existed (CREW_PROTOCOL.md §11).
  if (mode !== undefined) wire.mode = mode;
  if (mine.length > 0) wire.operatorCommands = [...mine];
  if (myKeys.length > 0) wire.operatorKeys = [...myKeys];
  if (opts.operatorShortcuts) wire.operatorShortcuts = { ...opts.operatorShortcuts };
  if (myReplies.length > 0) wire.operatorQuickReplies = [...myReplies];
  if (myFonts.length > 0) wire.operatorFonts = [...myFonts];
  // Appended last, and unconditional once an adapter is in hand: unlike `mode`, this is not
  // omit-when-default. There is no default to omit — "no mux key" already means something on the
  // phone (an older bridge, read as fully capable), so a Herdr bridge staying silent here would be
  // indistinguishable from one that cannot answer.
  if (opts.muxWire !== undefined) wire.mux = opts.muxWire;
  else if (opts.mux !== undefined) wire.mux = muxConfigBody(opts.mux);
  // Appended after the mux block, and omit-when-absent for the reason `mode` is: no key means no
  // microphone, which is precisely true of a collie with no provider configured.
  if (opts.stt !== undefined) wire.stt = opts.stt;
  // Right after `stt`, and omit-when-absent: no key is an older bridge or a crew member's own answer.
  if (opts.whistle !== undefined) wire.whistle = opts.whistle;
  // Same omit-when-absent rule, and the same reading on the other end: no key is an older bridge,
  // which the phone falls back to the pre-attachment contract for (images, 10 MB).
  if (opts.upload !== undefined) wire.upload = opts.upload;
  // Appended last and omit-when-absent: no key is an older bridge, or a member's scoped answer, and
  // the phone shows "unknown" for both rather than guessing "on".
  if (opts.redact !== undefined) wire.redact = opts.redact;
  // Appended last and omit-when-absent: no key is an older bridge, which the phone reads as no word at all.
  if (opts.apiVersion !== undefined) wire.apiVersion = opts.apiVersion;
  // Appended last and omit-when-absent: no key is an older bridge, or a member that announced no grammar,
  // and both read as "a launch here takes no `place`".
  if (opts.launchPlace !== undefined) wire.launchPlace = opts.launchPlace;
  // Appended last and omit-when-absent: no key is an older bridge, or a member that announced none, and both
  // read as "this host's panes carry no `suggestions`".
  if (opts.suggestions !== undefined) wire.suggestions = opts.suggestions;
  // Appended last and omit-when-absent, by the same reading: no key means "this host's panes carry no `mention`".
  if (opts.mention !== undefined) wire.mention = opts.mention;
  // Appended last and omit-when-absent: no key is an older bridge or member, which has no seen route, and the
  // phone hides its "Mark seen" row from that, never from a failed tap.
  if (opts.paneSeen !== undefined) wire.paneSeen = opts.paneSeen;
  // Appended last and omit-when-absent: no key is an older bridge or member, whose rows a client cannot move,
  // so it draws no Move entry and no drag there.
  if (opts.order !== undefined) wire.order = opts.order;
  // Appended last and omit-when-absent: no key is an older bridge or member, whose rows a client draws flat.
  if (opts.paneRelation !== undefined) wire.paneRelation = opts.paneRelation;
  // Appended last and omit-when-absent: no key means this machine serves no tricks read, which a client reads as no tricks.
  if (opts.tricks !== undefined) wire.tricks = opts.tricks;
  return wire;
}

/** A member's file-mention number as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberMentionVersion(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, MENTION_VERSION);
}

/** A member's suggested-prompts number as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberSuggestions(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, SUGGESTIONS_VERSION);
}

/** A member's `launchPlace` as the lead publishes it: the lower of the member's and the lead's own, or none. */
export function memberLaunchPlace(announced: number | null): number | undefined {
  return announced === null ? undefined : Math.min(announced, LAUNCH_PLACE_VERSION);
}

/**
 * What `POST /api/update` needs from the world, as three questions and one act.
 *
 * Every member is a SEAM index.ts fills, and the shape is what makes the route testable at all: the
 * handler lives inside `Bun.serve`, so the only thing `bun test` can hold is this interface and the
 * pure verdict behind it (`bridge/update-action.ts`).
 */
export interface UpdateActionDeps {
  /** The cached preflight report, or null when one could not be produced. `force` re-runs it now. */
  preflight: (force?: boolean) => Promise<PreflightReport | null>;
  /** Whether the updater's lock is held by a process that is still alive (spec 04's lock). */
  lockHeld: () => boolean;
  /**
   * Another instance of this install holding the per-install lock, as the sentence the phone shows
   * (`installLockSentence`), or null. Absent on a bridge with no such reader.
   */
  lockHolder?: () => string | null;
  /**
   * Start `collie update`, detached from this process. Never awaits the update itself. It may await
   * the LAUNCH decision (the bridge asks the service manager, patiently, before it picks a tier), and
   * it may refuse with a code of its own (`refusal`) when no tier is safe (`updateLaunchRefusal`).
   */
  start: (a: { major: boolean; runId: string }) => UpdateStartResult | Promise<UpdateStartResult>;
  /**
   * How long the start's answer waits for the record of the run it began (`awaitStartedRun`), in ms.
   * Absent: no wait, one read after the start. A heal ("nothing to take", the bridge restarted onto the
   * files) writes its record at once, and the answer then names it (R4).
   */
  startedRunWaitMs?: number;
  /**
   * Mint an opaque run id (M16/04). A seam because the source of randomness is index.ts's, exactly
   * as the two spawns above are — and because a test must be able to pin the id it asserts on.
   */
  newRunId: () => string;
  /**
   * Tell the crew a run has begun, so the lead starts granting turns and fires the first of §20's
   * three immediate sweeps. A no-op on a solo install and on a peer.
   */
  beginCrewRun?: (a: { runId: string; to: string }) => void;
  /**
   * Start `collie update --rollback --run-id <id>`, detached (M60 spec 01). Undefined disables
   * `POST /api/update/rollback`, which then answers 503 like the update route without its deps.
   */
  rollback?: (a: { runId: string }) => UpdateStartResult | Promise<UpdateStartResult>;
  /**
   * Start "Go back now" (M60 spec 01): `collie update --to-tag v<to> --downgrade --run-id <id>`,
   * detached. Undefined disables `POST /api/update/back`, which then answers 503.
   */
  back?: (a: { runId: string; to: string }) => UpdateStartResult | Promise<UpdateStartResult>;
}

/**
 * This machine's release line record (`update-line.json`, M60 spec 01), read and written by
 * `GET`/`POST /api/update/line`. A seam for the reason {@link UpdateActionDeps} is one: the file is
 * index.ts's, and a test holds the route by this interface. Undefined answers 503.
 */
export interface UpdateLineDeps {
  read: () => UpdateLineRecord;
  write: (record: UpdateLineRecord) => void;
  now: () => number;
}

/**
 * The anonymous install ping's state (M86 spec 01), read and changed by `GET`/`POST /api/telemetry`.
 * A seam like {@link UpdateLineDeps}: the clock, the disk and the `fetch` are index.ts's. Undefined
 * answers 503.
 */
export type TelemetryDeps = Pick<Telemetry, "view" | "choose" | "trouble">;

export function startServer(opts: {
  cfg: Config;
  /**
   * The local door (ADR 0181): the instance's name for the door's health read, and where the bridge hands
   * the door its handler once the routes exist. Absent: no door is wired (a test's server, `COLLIE_DOOR=off`).
   */
  door?: { readonly instance: string; ready(handler: DoorHandler): void };
  registry: SessionRegistry;
  push: Push;
  snooze: Snooze;
  notifyPrefs: NotifyPrefsStore;
  updateMonitor: UpdateMonitor;
  /**
   * The two effects `POST /api/update` needs and this file must not own: the cached preflight
   * (a `collie update --check --json` subprocess) and the detached `collie update` handoff itself
   * (M15/05). Both are spawns, and a spawn is index.ts's business — the same arrangement the mux
   * adapters, the STT provider and the front door already have.
   *
   * **Undefined disables the route**, which answers 503. That is the honest state for a bridge whose
   * own binary it cannot name: the phone learns the update must be run from the terminal instead of
   * tapping a button that quietly does nothing.
   */
  updateAction?: UpdateActionDeps;
  /** The release line record (M60 spec 01). See {@link UpdateLineDeps}. */
  updateLine?: UpdateLineDeps;
  /** The anonymous install ping (M86 spec 01). See {@link TelemetryDeps}. */
  telemetry?: TelemetryDeps;
  /** The doctor's send rows for Report a problem (M71 spec 05). See {@link ReportMachine.sendHealth}. */
  sendHealth?: () => readonly DoctorRowSource[];
  /**
   * The BARE version string this process answers with (`bridge/version.ts`'s `collieVersionBare`) —
   * `<semver>` or `<semver>+<short sha>`. Resolved once in index.ts, never re-read here: it is the
   * same string `/crew/v1/hello` carries, so one machine can never report two different versions.
   */
  version: string;
  audit: AuditLog;
  activity: ActivityLedger;
  /**
   * Collie's own order of the rows (ADR 0202, `order.json`). Absent (a test harness): no `order` in
   * `/api/config` and no `POST /api/order`, as on a 1.31 bridge. index.ts always passes it, and gives each
   * session's state engine the same store to apply.
   */
  order?: OrderStore;
  /**
   * A person's choice of a pane's parent (ADR 0205, `pane-parents.json`). Absent (a test harness): no
   * `POST /api/pane/<id>/parent` (`relation.unavailable`), and `paneRelation` is `1` in `/api/config` and the
   * crew hello, as on a 1.32 bridge before ADR 0205. index.ts always passes it, and gives each session's state
   * engine the same store to read.
   */
  parents?: PaneParentStore;
  /** Resolved once at startup in index.ts, before anything is wired. Solo is `SOLO_RUNTIME`. */
  crew: CrewRuntime;
  /**
   * The federated surface, supplied by index.ts **only** when a trust store exists. Undefined on
   * every solo instance, and the paths it owns are declared in `bridge/crew/router.ts` rather than
   * here — deliberately, so this file names no crew route and `solo-baseline.test.ts` can prove by
   * grep that solo registers nothing (CREW_PROTOCOL.md §11, "`/crew/v1/*`: not routed at all").
   *
   * A **factory**, not a handler, for one reason: a peer's `/crew/v1/*` must answer exactly what its
   * own `/api/*` would, and the only way to guarantee that is to hand the crew router the very
   * closures this file serves browsers from — the snapshot body, and the session-scoped route block.
   * Two assemblies that "agree" would be two assemblies that drift.
   */
  crewRouter?: (surface: CrewSurface) => CrewHandler;
  /**
   * The Surface counters' totals for the last seven days (M56 spec 09), for `GET /api/health`: `free`,
   * `unknown` and `manual`, numbers only. Absent, or answering null, on an instance that counts nothing.
   */
  surfaceTotals?: () => SurfaceTotals | null;
  /**
   * Walky talky (M62): the service the local socket also calls. Absent, the three `/api/walky` routes
   * answer 404: an instance built without it (a test) takes no message.
   */
  walky?: WalkyService;
  /**
   * The hill (M96): the decisions agents posted over the walky socket, and the phone's answers. Absent,
   * `GET /api/hill` and `POST /api/hill/answer` answer 404 and the snapshot carries no `hillRev`.
   */
  hill?: HillService;
  /**
   * Agent views: the screen an agent drew per (trick, session) (`collie trick view <trick> show`), the
   * person's per-session switch, and the `view` field of a send. Absent, `GET /api/trick-views` and
   * `POST /api/trick-views/switch` answer 404, a send with `view` is refused, and the snapshot carries no
   * `trickViewsRev`.
   */
  views?: AgentViewService;
  /**
   * Walky talky's crew half (CREW_PROTOCOL.md §21): on a member, the handler of the lead's
   * `POST /crew/v1/pane/<pane | all>/walky`, reached through the crew dispatch only. Absent (solo, a
   * test) ⇒ that POST answers 404, which the lead reads as an older member.
   */
  walkyCrew?: Pick<WalkyCrew, "fromLead">;
  /**
   * The **deposed** answer, when this collie has learned the crown has moved (CREW_PROTOCOL.md
   * §18.12). Returns a `Response` for every request it should swallow and `null` otherwise — so an
   * instance that has not been deposed passes `undefined` and this file's dispatch is byte-identical
   * to today's.
   *
   * A closure rather than a route, for the reason `crewRouter` is one: the paths it owns are declared
   * in `bridge/crew/deposed.ts`, so this file names none of them and `solo-baseline.test.ts` can keep
   * proving by grep that the route table here is exactly today's.
   */
  deposed?: (req: Request, url: URL) => Response | null;
  /**
   * The peer listener's pinned-mTLS options, supplied **only** by a peer that could build them
   * (`bridge/crew/transport.ts`). Absent on solo and on a lead, so this file's `Bun.serve` call is
   * byte-identical to today's for every instance that is not a peer (§11).
   */
  tls?: CrewTlsOptions;
  /**
   * The lead runtime, supplied **only** when this collie leads a crew with at least one enrolled
   * member. Its presence is exactly the condition under which `servers` goes on the wire and every
   * session and pane gains a `host` (CREW_PROTOCOL.md §9.2, §11) — undefined here means the snapshot
   * body that leaves this file is the object literal it has always been.
   */
  crewLead?: CrewLead;
  /**
   * The Crew overview body (`GET /api/crew`), or `null` when this collie is not a lead with a crew.
   *
   * A CLOSURE, and it is composed in index.ts rather than here, for the reason `crewRouter` is one:
   * this file may name no crew state. What it holds instead is a question it can ask on the request
   * path — the answer is assembled by `bridge/crew/status-wire.ts` from the trust store this process
   * already read and the per-peer beliefs the sweep already maintains, so asking it dials nobody and
   * opens no file (CREW_PROTOCOL.md §10.1, §11).
   *
   * `undefined` on every solo instance and on every peer, `null` from the closure whenever the mode
   * says the same thing at request time — both are the route's 404, and a lead that has just lost its
   * last member stops answering without this file learning why.
   */
  crewStatus?: () => CrewStatusResponse | null;
  /**
   * The lead's per-peer notification coordinators, supplied under the same condition as
   * {@link startServer} `crewLead`. The two notification-policy routes below fan across it exactly as
   * they fan across `registry.all()` — snooze and prefs are one crew-wide setting the lead owns
   * (CREW_PROTOCOL.md §5), and the lead being the only sender is what makes that fan complete.
   * Structurally typed, not the class: this file needs "fan a pref change, list the live slots".
   */
  peerNotifier?: { applyPrefs(): void; tags(): string[]; paneClears(): PushMessage[] };
  /**
   * Device pairing (bridge/pairing.ts). Always supplied by index.ts — it is not an opt-in feature
   * flag: the store reads its own registry off disk, and pairing is always on (ADR 0086), so an empty
   * registry refuses every `/api/*` route but health and pair. Optional here only so the existing
   * tests can build a server without it; a server without a store checks no token.
   *
   * It is deliberately NOT threaded into the crew surface. `/crew/v1/*` is admitted by pinned mutual
   * TLS plus the crew secret and shares nothing with a browser credential (CREW_PROTOCOL.md §6,
   * ADR 0013) — a lead does not hold one of this collie's pairing tokens and must never need one.
   *
   * **ONE EXCEPTION, added 2026-08-20, and the rule above survives verbatim** (RFC §16, decision 5;
   * CREW_PROTOCOL.md §18.14). `POST /crew/v1/pairing` carries a lead's registry — **hashes only** — to
   * the one member it has named DEPUTY, so that member's standby door can check a phone's bearer
   * credential when the lead is gone. What is unchanged: **no crew request is ever admitted by a
   * pairing token**, and that route is admitted by the crew's own two factors plus a role check like
   * every other one. What is new: a browser credential's hash rides a crew route and lands on a
   * peer's disk — in `standby-devices.json`, its own file, **never** merged into
   * `paired-devices.json` before takeover, because a merge would let the lead's phones into the
   * deputy's own front door for its own operator. The reasoning, at length, is in
   * `bridge/crew/standby-devices.ts`.
   */
  pairing?: PairingStore;
  /**
   * The crew's launcher rows as this machine keeps a copy of them (ADR 0127 point 5,
   * `bridge/crew/standby-launchers.ts`). Supplied by index.ts when a trust store exists. While this
   * machine leads in place of the lead it was deputy to, the copy joins its own rows, which win on the
   * same command. Absent, or serving nothing, the rows are this machine's own, exactly as before.
   */
  launcherCopy?: LauncherCopySeam;
  /**
   * The host's own read credential (bridge/local-secret.ts): the hash of the secret this process
   * wrote to `<stateDir>/local-secret` at start. Absent means no local credential is accepted, which
   * is every test and a bridge that could not write the file; the CLI then gets today's 403.
   */
  localCredential?: LocalCredential;
  /**
   * The named client tokens (M109 spec 01, bridge/client-tokens.ts): `<stateDir>/client-tokens.json`,
   * re-read per request. Absent (every test that does not name it): a `ct_` bearer is refused as an
   * unknown token, and nothing else changes.
   */
  clients?: ClientTokenStore;
  /** A program's message and its mailbox (M109 spec 04, bridge/walky/client-send.ts). Absent: both routes answer 503. */
  clientSend?: ClientSend;
  /** A program's ask on the person's phone (M109 spec 04, build 2, bridge/hill/client-ask.ts). Absent: its routes answer 503. */
  clientAsks?: ClientAsks;
  /**
   * The event bus's two reads, for `GET /api/events` (M109 spec 02, bridge/api/http-events.ts). Absent (every
   * test that does not name it): the route answers 503 `events unavailable`, and nothing else changes.
   */
  events?: Pick<EventBus, "since" | "waitFor">;
  /**
   * The operation table's world (bridge/api/world.ts), for the MCP endpoint's tools (M109 spec 03): the same
   * object the trick socket's table reads. Absent (every test that does not name it): `POST /api/mcp` answers
   * 503 `mcp unavailable` after the gates, and nothing else changes.
   */
  apiWorld?: ApiWorld;
  /**
   * Speech-to-text, asked for per request rather than resolved once.
   *
   * A FUNCTION, not a provider, because the settings behind it are re-read behind an mtime check
   * (`bridge/stt/config.ts`) — `collie stt setup` must go live without a `systemctl restart`, the
   * same posture `commands.toml` has. `null` from it is the feature being off, which is also the
   * whole of what makes this optional here: an instance that never calls it registers the route and
   * answers 503, and one that was never given it does the same.
   */
  stt?: () => Promise<SttProvider | null>;
  /**
   * The Whistle model on this host (ADR 0096). Absent means this function builds the store over
   * `cfg.stateDir`, which is what the real bridge does; a test passes one with a fake fetch.
   */
  whistle?: WhistleModelStore;
  /**
   * The math pack on this host (ADR 0132). Absent means this function builds the store over
   * `cfg.stateDir` and the served `web/dist`, which is what the real bridge does; a test passes one
   * with a fake fetch.
   */
  mathPack?: MathPackStore;
  /** The community theme registry (M59 spec 06). Tests pass one over an injected fetch. */
  themeRegistry?: ThemeRegistryStore;
  /**
   * The journal registry, built once by the caller. Absent means this function builds its own, which
   * is what every test does; `bridge/index.ts` passes one so the cache tracker and the history route
   * share the adapters' memoised path caches.
   */
  journals?: Record<string, JournalAdapter>;
  /**
   * The prompt-cache ledger, read synchronously at serialise time exactly as `activity` is. Absent
   * means no pane carries a `cache` key — which is every test, and every install with
   * `COLLIE_TRANSCRIPT` off.
   */
  cache?: {
    get(sessionKey: string): PaneCache | undefined;
    model?(sessionKey: string): string | undefined;
    /** The model with the time the log named it; the label weighs it against the start hook's. */
    modelReading?(sessionKey: string): ModelReading | undefined;
    effort?(sessionKey: string): string | undefined;
  };
  /**
   * Each pane's active todo list (bridge/todos.ts), read synchronously at serialise time like
   * `cache`. Absent means no pane carries a `todos` key.
   */
  todos?: { get(pane: AgentView): AgentView["todos"] };
  /**
   * Each pane's running subagents (bridge/subagents.ts), read synchronously at serialise time like
   * `todos`. Where it answers nothing for a pane whose journal has no subagent files, the live
   * windows' ongoing task cards answer instead (bridge/subagents-journal.ts).
   */
  subagents?: { get(pane: AgentView): AgentView["subagents"] };
  /**
   * Each pane's context use and subscription windows (bridge/usage.ts), read synchronously at
   * serialise time like `todos`. Absent means no pane carries a `usage` key.
   */
  usage?: { get(pane: AgentView, scope?: string): AgentView["usage"] };
  /**
   * Which branch each pane's folder is on (bridge/git-head.ts), read synchronously at serialise time
   * like `cache`: it answers from memory and reads the disk in the background. Absent means no pane
   * carries a `gitHead` key, which is every test that builds this server by hand.
   */
  gitHeads?: GitHeadSurface;
  /**
   * Each pane folder's project picture (bridge/project-picture.ts, ADR 0160), read at serialise time
   * like `gitHeads`, and the source the picture route reads. Absent means no pane carries `picture` and
   * the route answers 404, which is every test that builds this server by hand.
   */
  projectPictures?: ProjectPictureSurface & ProjectPictureSource;
  /**
   * Each pane's walky talky instance token (bridge/walky/instances.ts), read at serialise time like
   * `gitHeads`: it answers from memory, minting a token for a pane it has not seen yet. Every pane on
   * the wire then carries `instance`, the solo snapshot and the one a member serves its lead alike.
   * Absent means no pane carries the key, which is every test that builds this server by hand.
   */
  walkyInstance?: (session: string, paneId: string) => string;
  /** Whether the pane's session turned its walky talky off (M89), read at serialise time like the token. True adds `walkyOff` to the pane. */
  walkyPaneOff?: (session: string, paneId: string) => boolean;
  /**
   * Whether the pane is linked (M99 spec 15, `bridge/surface/path.ts` `isLinked`): the inside wire is on
   * and a live part of the pane declares what a send needs. True adds `linked` to the pane, read at
   * serialise time like the off switch. Absent: no pane carries the key.
   */
  paneLinked?: (session: string, paneId: string) => boolean;
  /**
   * The pins of every session this machine keeps (M90, bridge/pins/store.ts), on disk under the state
   * folder in `bridge/index.ts`. Absent keeps them in memory only, which is every test that builds this
   * server by hand.
   */
  pins?: PinStore;
  /**
   * The prompt-cache watch list — which panes the operator asked to be warned about (ADR 0042).
   *
   * Absent means the three `cache-watch` routes answer 404, which is every caller that builds this
   * server by hand in a test. `bridge/index.ts` always passes one: the store writes no file until an
   * operator toggles something, so a bridge nobody asks still writes exactly today's four entries.
   */
  cacheWatch?: CacheWatchSurface;
  /**
   * This machine's folder list for the new-space sheet (#289, `bridge/folders.ts`).
   *
   * Absent means the two folder routes answer 404 and a space create records nothing, which is every
   * caller that builds this server by hand in a test — and exactly what a phone reads from a peer
   * that predates the list. `bridge/index.ts` always passes one: the store writes no file until a
   * space is created with a folder or a folder is starred, so a bridge nobody asks still writes
   * exactly today's four entries.
   */
  folders?: FolderSurface;
  /**
   * One receipt per worktree create the phone tagged with a `requestId` (ADR 0089,
   * `bridge/worktree-receipts.ts`), so a retried create replays instead of making a second worktree.
   *
   * Absent means an in-memory store, which is every caller that builds this server by hand in a test:
   * replays then work for the life of the process. `bridge/index.ts` passes the file-backed one, which
   * writes nothing until a create succeeds.
   */
  worktreeReceipts?: WorktreeReceiptSurface;
  /**
   * The ref each new worktree was cut from (ADR 0089, amended, `bridge/worktree-bases.ts`). Absent
   * means an in-memory store, which is every caller that builds this server by hand in a test.
   * `bridge/index.ts` passes the file-backed one, which writes nothing until a create that named a
   * starting point succeeds.
   */
  worktreeBases?: WorktreeBaseSurface;
  /**
   * One receipt per launch the phone tagged with a `requestId` (ADR 0091, `bridge/launch-receipts.ts`).
   * Absent means an in-memory store; `bridge/index.ts` passes the file-backed one.
   */
  launchReceipts?: LaunchReceiptSurface;
  /** The launch window (bridge/launch-window.ts), shared with each session's Send Protocol. Absent: no pane is marked. */
  launchWindow?: Pick<LaunchWindow, "mark"> | undefined;
  /**
   * One receipt per starter run (ADR 0102, `bridge/starter-launch.ts`). Absent means an in-memory
   * store; `bridge/index.ts` passes the file-backed one, which writes nothing until a starter runs.
   */
  starterReceipts?: StarterReceiptSurface;

  /**
   * One receipt per answer to an ask (ADR 0100, `bridge/durable/answer.ts`), written before the
   * answer leaves. Absent means an in-memory store; `bridge/index.ts` passes the file-backed one,
   * which writes nothing until the first answer.
   */
  answerReceipts?: AnswerReceiptSurface;
  /**
   * One receipt per send or abort on a pane that takes guarded controls (ADR 0101,
   * `bridge/durable/control.ts`), written before the control leaves. Absent means an in-memory store;
   * `bridge/index.ts` passes the file-backed one, which writes nothing until the first control.
   */
  controlReceipts?: ControlReceiptSurface;
  /**
   * The launcher rows phones added on this machine (ADR 0094, `bridge/launchers-added.ts`). Absent
   * means an in-memory store; `bridge/index.ts` passes the file-backed one, which writes nothing until
   * the first add.
   */
  addedLaunchers?: AddedLauncherSurface;
  /**
   * The one-off lines a phone ran on this machine (ADR 0095, `bridge/recent-runs.ts`). Absent means an
   * in-memory history; `bridge/index.ts` passes the file-backed one, which writes nothing until the
   * first run that works.
   */
  recentRuns?: RecentRunSurface;
  /**
   * Sent, the shell lines a person sent through Collie on this machine (ADR 0107, `bridge/sent.ts`).
   * Absent means an in-memory record; `bridge/index.ts` passes the file-backed one, which writes
   * nothing until the first line is kept.
   */
  sent?: SentSurface;
  /** The name Sent gives this machine. Absent: `local`, labelled with the host name. */
  sentSelf?: () => SentSelf;
  /**
   * The agents this host can start by id, with their found flags (ADR 0091). Absent builds the real
   * probe, which asks nothing until the first `GET /api/launchers`.
   */
  harnesses?: HarnessProbe;
  /**
   * The New sheet's last branch choices per repo (M48, `bridge/worktree-choices.ts`). Absent means an
   * in-memory store; `bridge/index.ts` passes the file-backed one.
   */
  worktreeChoices?: WorktreeChoiceSurface;
  /**
   * This machine's "Worktree folder" setting (`bridge/worktree-folder-setting.ts`, ADR 0093 note of
   * 2026-11-13). Absent means an in-memory, unset one; `bridge/index.ts` passes the file-backed one.
   */
  worktreeFolderSetting?: WorktreeFolderSettingSurface;
  /**
   * This machine's accounts (M101, ADR 0141). Absent: `GET /api/accounts` answers
   * `accounts.unavailable`, a launch that names an account is refused, and no pane carries a tag.
   */
  accounts?: Accounts;
  /**
   * Every machine's load, the day of minutes behind it and the alert rules (ADR 0084).
   *
   * Supplied on a lead and on a solo collie, and **absent on a peer**, which answers the three
   * `/api/machines*` routes with `crew.not_lead` exactly as it answers `/api/crew`: a peer is not a
   * front door (ADR 0013), and its own load already reaches the lead beside its snapshot.
   */
  machines?: MachineSurface;
  /**
   * Collie tricks (M94 slice 01, `bridge/tricks/service.ts`): the runner's rev for the snapshot, the watch
   * stamp, and the two tricks routes. Absent means no `tricksRev` on any snapshot and both routes answer
   * 404, which is every test that builds this server by hand. `bridge/index.ts` always passes one; it
   * reads nothing but a missing folder until the operator makes `<configDir>/tricks/`.
   */
  tricks?: TricksSurface;
  /**
   * The official list (bridge/tricks/official-install.ts): `GET /api/tricks/official` and the add and
   * update writes. Absent: both answer 404.
   */
  officialTricks?: OfficialTricksSurface;
  /** A repository's index (bridge/tricks/repo-index.ts): `POST /api/tricks/repo/list` and `/add`. 404 when absent. */
  repoTricks?: RepoIndexSurface;
}) {
  const { cfg, registry, push, snooze, notifyPrefs, updateMonitor, audit, activity, crew } = opts;
  // The prompt-cache ledger, built in bridge/index.ts beside the journal registry it probes through,
  // because the state engine's poll is what drives it and that poll is wired there. Undefined when
  // `COLLIE_TRANSCRIPT` is off: no journal, no probe, and every pane reads exactly as it did in 1.8.2.
  const cache = opts.cache;
  const gitHeads = opts.gitHeads;
  const projectPictures = opts.projectPictures;
  const walkyInstance = opts.walkyInstance;
  const walkyPaneOff = opts.walkyPaneOff;
  const paneLinked = opts.paneLinked;
  const pins = opts.pins ?? new PinStore(null);
  // The key a pane's pins are filed under, for the snapshot's badge. The route's own resolver
  // (`resolvePinSession`) is the one key function; this cache stores what it answered (bridge/pins/keys.ts).
  const pinKeys = new PinKeys();
  // The pane instance and every input of the resolver, so a reused pane id, a `/clear` that moved the
  // reported ref, or a pane that changed folder drops its entry.
  const pinFingerprint = (runtime: string, pane: AgentView): string =>
    [walkyInstance?.(runtime, pane.paneId) ?? "", journalAgentOf(pane), pane.cwd, pane.agentSession?.kind ?? "", pane.agentSession?.value ?? ""].join("\u0000");
  const pinCountOf = (from: SessionRuntime, pane: AgentView): number => {
    const adapter = adapterFor(journals ?? {}, journalAgentOf(pane));
    if (adapter === undefined) return 0;
    // `journalRefOf` answers the reported ref itself unless the adapter reconciles it or the pane reports none.
    const reported = pane.agentSession;
    const derived = reported !== undefined && adapter.reconcile === undefined ? pinSessionKey(adapter.agent, reported) : undefined;
    const key = pinKeys.keyOf(pinPaneKey(from.name, pane), pinFingerprint(from.name, pane), derived, async () => {
      const found = await resolvePinSession(cfg, journals, from.engine, from.herdr, pane.paneId);
      return found === null ? null : found.key;
    });
    return key === null ? 0 : pins.count(key);
  };
  const walky = opts.walky;
  const hill = opts.hill;
  const views = opts.views;
  const pairing = opts.pairing;
  const localCredential = opts.localCredential;
  /**
   * What every gate on the browser surface asks: the pairing store, plus the host's local read
   * credential from a peer on this host. The peer is the kernel's (`server.requestIP`), never a header.
   * `server` is the listener below; this closure only runs for a request it accepted. `cfg.host` is
   * the address that listener binds, passed in so the gate knows whether this host's own interface
   * addresses count at all ({@link browserPairingGate}).
   */
  // The bad-bearer brake (M109 spec 01): ten unknown bearers a minute from one source, then 429. The
  // pairing limiter's form and its source key; a bearer that resolves is never counted and always passes.
  const bearerLimiter = createPairLimiter();
  const clients = opts.clients;
  // `GET /api/events` runs the operation table's own `events` row (M109 spec 02): the same code the plugin
  // socket's `events` runs, over this bus. The open waits of each token are counted here, four at most.
  const eventsRow = opts.events === undefined ? undefined : buildTable({ version: () => opts.version, bus: opts.events }).get("events");
  const eventWaits = new HttpWaitLedger();
  // The MCP endpoint's tools (M109 spec 03) see the bridge through the operation table's world, the Chat
  // route's window and the events row above, with the same ledger, so a `wait_for` is one of the token's four.
  const apiWorld = opts.apiWorld;
  const mcpWorld =
    apiWorld === undefined
      ? undefined
      : (client: ClientPrincipal, stillValid: () => boolean): McpWorld => ({
          world: apiWorld,
          // The two send tools (M109 spec 04) for a token at level `send` only, bound to that token: its id and
          // stored name, never an argument. The owner's client writes as the person, so it gets none.
          client: mcpClientDoor(client, opts.clientSend, () => eventWaits.claim(`token:${client.id}`), opts.clientAsks),
          // The three control tools (M109 spec 05) for a token at level `control` only, bound to that token likewise.
          control: mcpControlDoor(client, clientControl),
          chat: (muxSession, paneId, last) => mcpChat(muxSession, paneId, last),
          wait: async (after, wait, signal): Promise<WaitPage> => {
            if (eventsRow === undefined) return { ok: false, status: 503, text: "events unavailable" };
            const query = new URLSearchParams();
            if (after !== undefined) query.set("after", after);
            query.set("wait", String(wait));
            const answer = await answerEvents(eventsRow, eventWaits, { url: new URL(`http://collie/api/events?${query.toString()}`), signal, key: `token:${client.id}`, stillValid });
            if (answer.status !== 200) return { ok: false, status: answer.status, text: answer.text };
            const events = Array.isArray(answer.body.events)
              ? answer.body.events.flatMap((event) => {
                  const one = asJsonObject(event);
                  return one === undefined ? [] : [one];
                })
              : [];
            return { ok: true, events, next: asJsonString(answer.body.next) ?? after ?? "" };
          },
        });
  const pairingGate: PairingGate | undefined =
    pairing === undefined
      ? undefined
      : {
          ...browserPairingGate(pairing, localCredential, (req) => server.requestIP(req)?.address, cfg.host),
          // No store: `client` answers every client token as unknown, the closed reading.
          client: (token: string): ClientVerdict => (clients === undefined ? { kind: "unknown" } : clients.resolve(token)),
          clientUsed: (id: string) => clients?.noteUsed(id),
          badBearer: (req: Request, token: string) => {
            const peer = server.requestIP(req)?.address;
            const source = pairSourceKey(peer, isLoopbackPeer(peer), req.headers.get("x-forwarded-for"));
            const limited = bearerLimiter.hit(source);
            if (limited.allowed) return null;
            if (limited.first) {
              const id = clientIdOf(token);
              audit.record({ action: "bearer.limited", detail: id === null ? { source } : { source, client: id } });
            }
            return badBearerLimited(limited.retryAfterMs);
          },
        };
  const folders = opts.folders;
  const worktreeReceipts = opts.worktreeReceipts ?? memoryWorktreeReceipts();
  const worktreeBases = opts.worktreeBases ?? memoryWorktreeBases();
  const launchReceipts = opts.launchReceipts ?? memoryLaunchReceipts();
  // The receipts of the owner's client's starts, closes, stops, keys and raw replies (spec 04a), in memory.
  const ownerWrites = new OwnerWrites();
  const starterReceipts = opts.starterReceipts ?? memoryStarterReceipts();
  const answerReceipts = opts.answerReceipts ?? memoryAnswerReceipts();
  const controlReceipts = opts.controlReceipts ?? memoryControlReceipts();
  const harnesses = opts.harnesses ?? createHarnessProbe();
  const worktreeChoices = opts.worktreeChoices ?? memoryWorktreeChoices();
  const worktreeFolderSetting = opts.worktreeFolderSetting ?? memoryWorktreeFolderSetting();
  const machines = opts.machines;
  const stt = opts.stt ?? (async () => null);
  // One gate per Bun server, not per request: two slow uploads and their two provider calls share
  // the same bounded process-local capacity (bridge/stt/http.ts).
  const sttAdmission = createSttAdmission();
  // The Whistle routes' world (ADR 0096): the model store, and where `stt.json` is. Never forwarded,
  // like `/api/stt`: no whistle route reads `?host=` or is in the crew's FORWARDABLE list. A crew
  // member answers its own whistle routes about its own model and `stt.json`, as it answers its own
  // `/api/stt`; the one difference on a peer is that `/api/config` leaves `whistle` out.
  const whistleDeps: WhistleRouteDeps = {
    store: opts.whistle ?? createWhistleModelStore({ stateDir: cfg.stateDir, version: opts.version }),
    stateDir: cfg.stateDir,
    env: process.env,
  };
  // The math pack (ADR 0132): fetched only on a tap, from the running version's release manifest on
  // the update repo; never forwarded, like the Whistle routes.
  const mathPack =
    opts.mathPack ??
    createMathPackStore({
      stateDir: cfg.stateDir,
      webDist: WEB_DIR,
      repo: process.env.COLLIE_UPDATE_REPO?.trim() || "AltanS/collie",
      env: process.env,
    });
  // The community theme registry (M59 spec 06): fetched only on a tap, from one fixed address on
  // colliepwa.dev; never forwarded, like the math pack. `COLLIE_THEME_REGISTRY_URL` replaces the
  // address for a test against a staged copy of the site; a value Collie refuses is said once here.
  const themeRegistry = opts.themeRegistry ?? createThemeRegistryStore({
    stateDir: cfg.stateDir,
    version: opts.version,
    url: registryUrlFromEnv(process.env[THEME_REGISTRY_URL_ENV], (line) => console.warn(line)),
  });
  // The host's speech provider (ADR 0097): the same `stt.json` and model store, the gate's provider for
  // what the microphone gets, one switch at a time.
  const sttHostDeps: SttHostRouteDeps = {
    stateDir: cfg.stateDir,
    env: process.env,
    stt,
    store: whistleDeps.store,
    gate: { busy: false },
  };
  /** Who the requester is, across both device gates — see {@link requestDevice}. */
  const whois = (req: Request): DeviceAuth => requestDevice(req, cfg, pairingGate);
  // The composer diagnostic's file (bridge/diag-composer.ts): nothing touches the disk until a phone reports one.
  const composerDiag = new ComposerDiagStore(diagFileIo(cfg.stateDir), { version: opts.version });
  const pushPictureDiag = new PushPictureDiagLimit();
  const crewLead = opts.crewLead;
  const crewStatus = opts.crewStatus;
  const peerNotifier = opts.peerNotifier;
  // One journal registry + store for the process. The store's cache is keyed by absolute path, so
  // sharing it across herdr sessions AND across harnesses is correct — two sessions can front panes
  // whose agents write into the same root. Which harnesses have journals at all is decided in
  // journal/registry.ts, never here.
  // One reader per process; it owns the mtime cache that keeps commands.toml off the hot path.
  const operatorCommands = createOperatorCommands(cfg.commandsFile);
  // Its sibling, on the same contract: one reader, one mtime cache, keys.toml off the hot path.
  const operatorKeys = createOperatorKeys(cfg.keysFile);
  const operatorShortcuts = createOperatorShortcuts(cfg.shortcutsFile);
  // The third on that contract: the Quick dock's groups, quick-replies.toml off the hot path.
  const operatorQuickReplies = createOperatorQuickReplies(cfg.quickRepliesFile);
  // The fourth on that contract: the operator's own UI typefaces, theme.toml off the hot path.
  const operatorFonts = createOperatorFonts(cfg.themeFile);
  // Its sibling too, on the same contract: one reader, one mtime cache, launchers.toml off the hot path.
  const operatorLaunchers = createOperatorLaunchers(cfg.launchersFile);
  // The rows phones added here, and the operator's `[phone]` switches over them (ADR 0094). The launch
  // allowlist is the MERGE of the operator's rows and these, read fresh each time (bridge/launcher-adds.ts).
  const addedLaunchers = opts.addedLaunchers ?? memoryAddedLaunchers();
  const launcherSources: LauncherSources = {
    operator: operatorLaunchers,
    added: addedLaunchers,
    switches: createLauncherSwitches(cfg.launchersFile),
  };
  /** This machine's paired labels, or `null` when there is no registry to ask or it cannot be read. */
  const pairedLabels = (): Set<string> | null => {
    if (pairing === undefined) return null;
    try {
      return new Set(pairing.registry().devices.map((d) => d.label));
    } catch {
      return null;
    }
  };
  /**
   * The launch allowlist: the operator's rows, then the added rows the switches allow (operator wins
   * on the same line). The read-time sweep runs first, so a row whose device was revoked behind this
   * process's back is gone before it can be offered or started.
   */
  /**
   * THE ONE SEAM for "this machine's rows" (ADR 0127 point 5): its own merged rows, then, while it leads
   * in place of the lead it was deputy to, the copy it holds of that lead's rows, its own winning on the
   * same command. The launch allowlist, the New screen's list, and the lead rows spec 02 and 03 offer
   * and carry to members all read through here. The copy is never written into either own list.
   */
  const crewMerged = async (): Promise<MergedLaunchers> =>
    withCopyRows(await readMerged(launcherSources), opts.launcherCopy?.served() ?? null, homedir());
  const allowedLaunchers = async (): Promise<Launcher[]> => {
    // A label gone from the registry since the last look takes its rows with it, here and on every
    // member (ADR 0094); then the sweep catches anything this process never saw go.
    await noticeRevokes();
    await sweepRevokedRows(addedLaunchers, pairedLabels(), audit);
    return (await crewMerged()).rows;
  };
  // The deputy's copy is the list a launch here matches (ADR 0127 point 5).
  opts.launcherCopy?.source(allowedLaunchers);
  // The one-off lines run here (ADR 0095): recorded by a run that worked, listed beside the rows.
  const recentRuns = opts.recentRuns ?? memoryRecentRuns();
  // Sent (ADR 0107): kept by a shell pane's blind send (wired in index.ts) and by a one-off run.
  const sent = opts.sent ?? memorySent({ off: cfg.sent === "off", home: homedir() });
  const sentSelf = opts.sentSelf ?? ((): SentSelf => ({ id: "local", name: hostname() }));
  const launchersAdding = {
    merged: crewMerged,
    file: cfg.launchersFile,
    recent: () => recentRuns.list(),
  };
  // A label that disappears from the registry (a revoke from the phone, from `collie devices revoke`,
  // or a re-pair over an expired device) takes its rows with it: here, and on every crew member,
  // which cannot see this registry and so is told (ADR 0094).
  const revokeWatch = createRevokeWatch();
  // Seeded now, so a `collie devices revoke` before the first launcher call is still seen.
  revokeWatch(pairedLabels());
  const forgetDevice = async (label: string, reason: string): Promise<void> => {
    await forgetDeviceRows(addedLaunchers, label, "local", audit, reason);
    if (crewLead !== undefined) void forgetOnMembers(label);
  };
  /**
   * What follows a revoke, whoever made it: one `device.revoke` audit line, the rows the device added go
   * (here and on the crew), and the watch learns the label is gone, so it does not report it again. The
   * device list's revoke and a pairing request's never-collected device both come through here.
   */
  const deviceRevoked = async (label: string, by: string | null | undefined, reason?: string): Promise<void> => {
    audit.record({ action: "device.revoke", device: by, detail: reason === undefined ? { label } : { label, reason } });
    await forgetDevice(label, "device-revoked");
    revokeWatch(pairedLabels());
  };
  const noticeRevokes = async (): Promise<void> => {
    for (const label of revokeWatch(pairedLabels())) await forgetDevice(label, "device-revoked");
  };
  /** Best-effort: each reachable member drops the rows this label added through the crew link. */
  const forgetOnMembers = async (label: string): Promise<void> => {
    const lead = crewLead;
    if (lead === undefined) return;
    await Promise.all(
      lead.contributions().map(async ({ state }) => {
        const resolved = lead.resolve({ kind: "member", id: state.memberId });
        if (resolved === undefined || resolved.kind !== "peer") return;
        const url = new URL(`http://collie.invalid${FORGET_DEVICE_PATH}`);
        url.searchParams.set("host", state.memberId);
        const req = new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ device: label }),
        });
        try {
          const res = await lead.forward(req, url, resolved, {
            device: null,
            audit: (entry) => audit.record({ action: entry.action, host: entry.host, device: null, detail: forwardAuditDetail(entry) }),
          });
          await res.body?.cancel();
        } catch (err) {
          console.warn(`[launchers] could not tell ${state.memberId} to forget ${label}'s rows: ${errorText(err)}`);
        }
      }),
    );
  };
  // The sixth on that contract: the operator's own prompt-cache TTLs, cache-rules.toml off the hot path.
  const operatorCacheRules = createCacheRulesReader(cfg.cacheRulesFile);
  // The seventh: the operator's display labels for their sessions, spaces.toml. `localSnapshot` is
  // synchronous, so the reader holds the labels and each snapshot refreshes them behind its answer:
  // an edit shows on the next poll, browser and crew sweep alike. The first read starts here.
  const sessionLabels = createSessionLabels(cfg.spacesFile ?? null);
  void sessionLabels.refresh();
  // The same file's `[folders]`: where a launch or a new space in a session opens when nothing named
  // a folder. Read per launch, and only a folder that is there on disk is used; else home, as before.
  const sessionFolders = createSessionFolders(cfg.spacesFile ?? null);
  const sessionFolderOf = (name: string) => resolveSessionFolder(sessionFolders, name, diskFolderFs);
  // A control token's start and stop (M109 spec 05, build 1, experimental): bridge/client-control.ts, on this
  // machine's primary session. The start meets `launch()` with a body built from checked values only, the rows of
  // launchers.toml alone, and no harness, account, sign-in, run, folder history or Sent; the stop is the close path.
  // Absent without the token store, the operation table's world or the instance tokens: the routes answer 503.
  const clientControl =
    clients === undefined || apiWorld === undefined || walkyInstance === undefined
      ? undefined
      : new ClientControl({
          rows: () => operatorLaunchers(),
          launch: async (body, actor) => {
            const rt = registry.get(undefined);
            if (rt === undefined) return { ok: false, status: 503, code: "session.unknown", error: "this machine has no session to start in" };
            return clientLaunch({
              rt,
              body,
              actor,
              // Only the rows marked `token = true` reach the launch, so the launch's own match holds the same line.
              rows: async () => (await operatorLaunchers()).filter(tokenMay),
              deps: { receipts: launchReceipts, launchWindow: opts.launchWindow, sessionFolder: await sessionFolderOf(rt.name) },
            });
          },
          sessionIdOf: (muxSession, paneId) => idOf(apiWorld.machine(), paneId, walkyInstance(muxSession, paneId)),
          sessions: {
            machine: () => apiWorld.machine(),
            panes: () =>
              registry.all().flatMap((rt) => {
                const now = rt.engine.current();
                return [...now.agents, ...now.shellPanes].map((pane) => ({ muxSession: rt.name, paneId: pane.paneId }));
              }),
            instanceOf: (muxSession, paneId) => apiWorld.instanceOf(muxSession, paneId),
          },
          close: async (muxSession, paneId, actor) => {
            const rt = registry.all().find((one) => one.name === muxSession);
            if (rt === undefined) return { ok: false, error: "the session's multiplexer session is gone" };
            const closed = await clientClose(rt, paneId, actor, audit);
            const now = rt.engine.current();
            opts.accounts?.keep(rt.name, [...now.agents, ...now.shellPanes].map((p) => p.paneId));
            return closed;
          },
          live: (tokenId) => clients.liveById(tokenId, "control"),
          // Each poll of that session's engine: a record goes as soon as its pane is not in the live list.
          watch: (muxSession, seen) => {
            registry
              .all()
              .find((one) => one.name === muxSession)
              ?.engine.onUpdate((now) => seen([...now.agents, ...now.shellPanes].map((pane) => pane.paneId)));
          },
          audit: (entry) => {
            const line: AuditEntry = { action: entry.action, device: entry.actor, detail: entry.detail };
            if (entry.paneId !== undefined) line.paneId = entry.paneId;
            if (entry.muxSession !== undefined) line.session = entry.muxSession;
            audit.record(line);
          },
        });
  // ONE registry for the process, built by the caller so the cache tracker probes through the same
  // adapters (and therefore the same memoised path caches) the history route reads.
  const journals = cfg.transcript ? (opts.journals ?? buildJournalRegistry(cfg.journalRoots, cfg.modelCatalogs)) : null;
  const transcripts = cfg.transcript ? new TranscriptStore() : null;
  // The live half of the same reading, over the same store: a `?before=` page IS a History page with
  // the live window's numbering put back on it, so the two must share one cache or a "load older" tap
  // would re-read a 32 MB log the History view already holds.
  const live = transcripts === null ? null : new LiveWindows(transcripts);
  // `read_session` with view chat (M109 spec 03): the Chat route's own window, masked always (a program is not
  // the person's phone, as the operation table's `read` masks always), read with no ETag and no "seen" stamp.
  const mcpChat = async (muxSession: string, paneId: string, last: number): Promise<ChatRead> => {
    const rt = registry.all().find((one) => one.name === muxSession);
    if (rt === undefined) return { ok: false, reason: "This session is gone. List the sessions again with the sessions tool." };
    const chatUrl = new URL(`http://collie/api/pane/${encodeURIComponent(paneId)}/chat?limit=${String(last)}`);
    const res = await paneChat({ ...cfg, redact: true }, journals, live, rt.engine, rt.herdr, paneId, chatUrl, new Request(chatUrl));
    if (!res.ok) return { ok: false, reason: "The chat of this session could not be read now. Try again." };
    const body = parseJsonObject(await res.text());
    if (body === undefined || body.available !== true) return { ok: false, reason: "Collie has no chat to read for this session. Read its screen with view screen." };
    const items: ChatLine[] = chatLinesOf(body, last);
    return { ok: true, items };
  };
  // The agents pill's second source: Oh My Pi's and Gentle Shell's ongoing task cards, read from the
  // live windows above. Only for a pane whose journal has no subagent files (bridge/subagents-journal.ts).
  const journalSubagents = live === null || journals === null ? null : new JournalSubagents(journals, live, () => Date.now());
  // The Tasks mark's third source: a plan call in the same live windows, for a harness that has neither
  // a tailed nor a loaded todo source (bridge/todos.ts, `JournalTodos`). Any journal that yields plan calls.
  const journalTodos = live === null || journals === null ? null : new JournalTodos(journals, live, () => Date.now());
  // The Jobs mark's one source: the background commands in the same live windows, running or ended in
  // the last ten minutes (bridge/jobs-journal.ts, ADR 0128). Any journal whose calls carry the facts.
  const journalJobs = live === null || journals === null ? null : new JournalJobs(journals, live, () => Date.now());
  /** Does this agent have a journal at all — the snapshot's History-affordance gate. */
  const hasJournal = (agent: string) => adapterFor(journals ?? {}, agent) !== undefined;
  const discoversSessions = (agent: string) =>
    adapterFor(journals ?? {}, agent)?.discover !== undefined;

  /** One in-flight "look now" per session — see bridge/refresh.ts for why it coalesces. */
  const refreshes = new RefreshCoalescer();

  /**
   * Take a fresh look at one session's multiplexer, then make the bridge re-read it.
   *
   * TWO STEPS AND BOTH ARE NEEDED. `mux.refresh()` moves the ADAPTER's own clock — the census that
   * would otherwise discover an out-of-band change up to its declared bound later. `pokeNow()` moves
   * the BRIDGE's: the snapshot the phone polls is the state engine's, and an adapter that is now
   * up to date changes nothing the phone can see until the engine has polled it.
   *
   * Never throws. A multiplexer that did not answer leaves the herd exactly as stale as it already
   * was, which the disconnected banner is already saying — a refresh failing is not news.
   */
  const lookNow = async (rt: SessionRuntime): Promise<void> => {
    try {
      await rt.herdr.refresh();
    } catch (err) {
      console.warn(`[refresh] ${rt.name}: ${errorText(err)}`);
    }
    rt.engine.pokeNow();
  };

  /**
   * This collie's own snapshot body — the whole of what `/api/snapshot` answered before crews
   * existed, and (with `device` omitted) exactly what a peer serves its lead on `/crew/v1/snapshot`.
   *
   * `undefined` means the session name is unknown, which every caller turns into the same 404 it
   * always did. Nothing federated happens in here: the host tag and the `servers` array are added
   * afterwards, by the lead and only by a lead, so a solo instance's bytes are untouched (§11).
   */
  const localSnapshot = (
    sessionName: string | undefined,
    device: DeviceAuth | null,
    widen = false,
    // The body a LEAD reads of this member (`/crew/v1/snapshot`): no tricks at all. See below.
    forCrew = false,
  ): SnapshotResponse | undefined => {
    const rt = registry.get(sessionName);
    if (!rt) return undefined;
    void sessionLabels.refresh();
    const { workspaces, tabs, bridge, muxFault } = rt.engine.current();
    // A launch note (M101) lives only as long as its pane: the panes of every session read here prune it.
    for (const from of widen ? registry.ordered() : [rt]) {
      const now = from.engine.current();
      opts.accounts?.keep(from.name, [...now.agents, ...now.shellPanes].map((p) => p.paneId));
    }
    // Attach each pane's activity timestamps. Done here rather than in the state engine so the
    // engine stays a pure Herdr-poller with no knowledge of the ledger — and so the two numbers
    // are read at serialise time, i.e. as fresh as the request. The ledger is keyed by SESSION, so
    // the runtime whose panes are being serialised is the one that has to be asked — which is why
    // this takes the runtime rather than closing over the ambient one.
    // The prompt-cache reading rides the same way and for the same reason: the tracker's map is read
    // HERE, at serialise time, because `localSnapshot` is synchronous and a probe touches disk (the
    // probe runs on the state engine's poll instead — bridge/cache/tracker.ts). Keyed by the harness
    // SESSION id rather than the pane id, because pane ids churn and a renumbered pane must inherit
    // nothing. No entry means no key at all, which renders as nothing.
    const withActivity = (from: SessionRuntime, p: AgentView): AgentView => {
      const a = activity.get(from.name, p.paneId);
      // The title is the one string here a program in the pane writes, so it is masked like the
      // mirror (bridge/redact.ts) before it reaches the phone and the phone's cache.
      const titled = cfg.redact ? maskTerminalTitle(p) : p;
      const withTimes = withPaneActivity(titled, a);
      const key = p.agentSession?.value;
      const reading = key === undefined ? undefined : cache?.get(key);
      const read = reading === undefined ? withTimes : { ...withTimes, cache: reading };
      // The model label rides beside it, from the same probe's memo (bridge/cache/tracker.ts), or from
      // the start hook's edge where the log has not named one yet or named it before the start
      // (bridge/pane-model.ts): a fresh session has no log until its first message.
      const journalModel = key === undefined ? undefined : journalModelOf(cache, key);
      const hookModel = from.hookModel?.(p.paneId);
      const model = paneModel(journalModel, hookModel);
      const withModel = model === undefined ? read : { ...read, model };
      // The effort rides with the log's model, and only with it: an effort alone names nothing (#463).
      const effort = key === undefined || !journalModelShown(journalModel, hookModel) ? undefined : cache?.effort?.(key);
      const withCache = effort === undefined ? withModel : { ...withModel, effort };
      // The tasks are words the agent wrote, so they take the mirror's mask like the title above.
      const readTodos = opts.todos?.get(p) ?? journalTodos?.get(p);
      const todos = readTodos !== undefined && cfg.redact ? maskTodoList(readTodos) : readTodos;
      const withTodos = todos === undefined ? withCache : { ...withCache, todos };
      // The running subagents' descriptions are words the agent wrote too, so they take the same mask.
      const readSubagents = opts.subagents?.get(p) ?? journalSubagents?.get(p);
      const subagents = readSubagents !== undefined && cfg.redact ? maskSubagentList(readSubagents) : readSubagents;
      const withSubagents = subagents === undefined ? withTodos : { ...withTodos, subagents };
      // The background jobs' commands are lines the agent ran, the likeliest place for a key, so the same mask.
      const readJobs = journalJobs?.get(p);
      const jobs = readJobs !== undefined && cfg.redact ? maskJobList(readJobs) : readJobs;
      const withJobs = jobs === undefined ? withSubagents : { ...withSubagents, jobs };
      // The usage dots: numbers only, the session's context and the account's windows (ADR 0118).
      const readUsage = opts.usage?.get(p, from.name);
      const withUsage = readUsage === undefined ? withJobs : { ...withJobs, usage: readUsage };
      // The added account the pane runs under (M101): from memory, a label and an id, never a folder.
      const account = opts.accounts?.paneAccount(from.name, p);
      const withAccount = account === undefined ? withUsage : { ...withUsage, account };
      // The branch rides the same way: from memory, never a wait, and no key when there is none.
      const gitHead = gitHeads?.get(p.cwd);
      const withHead = gitHead === undefined ? withAccount : { ...withAccount, gitHead };
      // The project picture's version rides the same way (ADR 0160): from memory, no key when there is none.
      const picture = projectPictures?.get(p.cwd);
      return picture === undefined ? withHead : { ...withHead, picture };
    };
    // The one place a pane leaves the bridge: the session ref is stripped to a presence flag here,
    // so an agent-reported filesystem path never reaches a browser (see toPaneWire). The flag is
    // computed against the registry, so a harness Herdr detects but Collie has no journal for
    // doesn't advertise a History button that can only ever come back empty. withActivity runs
    // FIRST: it returns an AgentView, which is what toPaneWire consumes, and the two timestamps
    // then ride through its rest-spread onto the wire shape.
    //
    // WIDENING (`?sessions=all`) IS A READ, AND ONLY OF THE PANE LISTS. Herdr can run several named
    // sessions on this machine, each its own server; until now the phone could look at exactly one
    // of them at a time, which made "what needs me?" a question you had to ask once per session.
    // Widened, the two pane lists hold every local session's panes, each tagged with the session it
    // came from so the phone can address it (types.ts states why ALL of them are tagged, never just
    // the non-primary ones).
    //
    // NOTHING ELSE IN THE BODY WIDENS, and that is the same shape the crew merge already has rather
    // than a shortcut: a peer contributes its `agents` and `shellPanes` and nothing more
    // (crew/merge.ts `PeerSnapshotBody`), because `workspaces`, `tabs` and `bridge` are statements
    // about one link the phone reads one at a time. `bridge`, `workspaces` and `tabs` here stay the
    // AMBIENT session's — the one `?s=` named — exactly as they are today. So the triage lists
    // widen and the navigation tree does not, one dimension down from a crew, where the same is
    // already true of every peer.
    //
    // The ORDER is the registry's own — primary first, then alphabetical — so it matches the
    // `sessions` array below and does not depend on which runtime happened to be spawned first.
    // Surface shadow mode (M56 spec 04): an agent pane carries its newest Surface when the shadow has
    // read it; every other pane, and every pane with the mode off, comes back as the same object. The
    // ask's option labels are screen text, so they take the mirror's mask like a title does.
    // With the Send Protocol on (M56 spec 05) every terminal pane also says so, a bare shell and an
    // agent pane not read yet included (M56 spec 06), and the phone's composer then sends through it;
    // with the protocol off the field is absent and the composer offers the keys only.
    // A pane that carries a Surface on a session that takes hook edges (M56 spec 11) also says whether
    // its hook source is live, for the pane info: `hooks: "live"` or `"none"`.
    // A program session's panes take their Surface from the structured driver (M56 spec 14), the
    // one driver of that session, and say `sendProtocol` the same way.
    const withSurface = (wire: PaneWire, from: SessionRuntime): PaneWire => {
      // Picked by the session kind: a program session has the driver and no screen fold (makeSession refuses both).
      const surface = from.driver !== undefined ? from.driver.surfaceOf(wire.paneId) : from.surface?.surfaceOf(wire.paneId);
      const masked = surface === undefined ? wire : { ...wire, surface: cfg.redact ? maskSurface(surface) : surface };
      const surfaced = surface === undefined || from.hooks === undefined ? masked : { ...masked, hooks: from.hooks(wire.paneId) };
      // A pane with a screen says whether Stop (M68) has a key to press: its profile names an interrupt
      // key and is not revoked. The phone draws its Stop button from this word, never from a harness name.
      // Only a `true` rides; absent reads as "no Stop here".
      const stoppable = surface !== undefined && from.driver === undefined && from.surface?.canStopOf(wire.paneId) === true ? { ...surfaced, canStop: true as const } : surfaced;
      // ADR 0203: a pane read under a profile that names a file mention carries its form, so a client offers
      // files from the harness's own word, never from a harness name. Absent reads as "offer no files here".
      const mentionBlock = surface !== undefined && from.driver === undefined ? (from.surface?.mentionOf(wire.paneId) ?? null) : null;
      const mentioned = mentionBlock === null ? stoppable : { ...stoppable, mention: mentionWire(mentionBlock) };
      // A hook-held permission (M56 spec 12) carries its note: the tool, the input shown, the state.
      // The input is a command line, so it takes the mirror's mask like the ask's labels do. A program
      // pane (M56 spec 14) takes its asks from its driver, so it never carries a hold.
      const note = surface === undefined || from.driver !== undefined ? null : (from.hold?.(wire.paneId) ?? null);
      // The option labels are screen text too. The hash stays: the hold card's tap carries it.
      const withHold = note === null ? mentioned : { ...mentioned, hold: cfg.redact ? { ...note, input: redactText(note.input), options: note.options.map(redactText) } : note };
      if (from.send === undefined && from.driver === undefined) return withHold;
      // The pane's held sends (M56 spec 15), only when there is one; the text takes the mirror's mask.
      // A held send is the send queue's, a hold is a permission's (spec 12): both may stand at once.
      const held = from.send?.heldOf(from.name, wire.paneId) ?? [];
      const shown = cfg.redact ? held.map((row) => ({ ...row, text: redactText(row.text) })) : held;
      // M69: a pane the phone may steer says so (paneCanSteer).
      const steered: PaneWire = paneCanSteer(from, wire.paneId) ? { ...withHold, sendProtocol: true as const, canSteer: true as const } : { ...withHold, sendProtocol: true as const };
      // M102 spec 14: a terminal pane whose ask book answers a screen card's tap by id says so, so a lead
      // sends this member's card taps by the ask route, with this bridge's checks and record, not raw keys.
      const marked: PaneWire = paneTakesAskRoute(from) ? { ...steered, askRoute: true as const } : steered;
      return held.length === 0 ? marked : { ...marked, held: shown };
    };
    // M99 spec 15: a linked pane says so. Only a `true` rides; an unlinked pane and every older body carry no key.
    const withLinked = (wire: PaneWire, from: SessionRuntime): PaneWire => (paneLinked?.(from.name, wire.paneId) === true ? { ...wire, linked: true as const } : wire);
    const sources = widen ? registry.ordered() : [rt];
    const paneList = (pick: (rtx: SessionRuntime) => AgentView[]): PaneWire[] => {
      const wired = sources.map((from) => ({
        name: from.name,
        // A pane whose adapter raises asks as data carries them, capped at five (ADR 0100), and one
        // whose adapter names turns carries its newest `turnId` (ADR 0101); every other pane comes
        // back from `withOpenAsks` and `withTurn` as the same object. One whose program lists belt actions
        // carries them (M53 spec 07), the same way.
        panes: pick(from).map((p) =>
          // A pane whose hook source knows that no prompt has reached its session yet says so. Only a `true` rides;
          // no Collie hooks, a prompted session, an unknown one and every older body carry no key.
          withNoPromptYet(
            withLinked(
              withSurface(
                withActions(withTurn(withOpenAsks(toPaneWire(withActivity(from, p), hasJournal, discoversSessions, walkyInstance?.(from.name, p.paneId), walkyPaneOff?.(from.name, p.paneId), pinCountOf(from, p)), from.herdr), from.herdr), from.herdr),
                from,
              ),
              from,
            ),
            from.noPromptYet?.(p.paneId) === true,
          ),
        ),
      }));
      // Not widened is not "widened with one source": an unwidened body must carry NO `session` key
      // at all, which is the whole backward-compatibility claim (solo-baseline.test.ts).
      return widen ? widenedPanes(wired) : wired.flatMap((w) => w.panes);
    };
    // `device` is ASSIGNED below, never conditionally spread: an off deployment sends no such key.
    const body: SnapshotResponse = {
      bridge,
      agents: paneList((from) => from.engine.current().agents),
      shellPanes: paneList((from) => from.engine.current().shellPanes),
      // A space's branch and, for a worktree, the base it was cut from: from memory, like a pane's head.
      workspaces: withSpacesContext(workspaces, { gitHeads, bases: worktreeBases }),
      tabs,
      // A label is display-only: `name` stays the identity the phone sends back as `?session=`.
      // A pane that stopped on an error counts as needing you until it is seen, the phone's own rule.
      // In the person's own order (ADR 0202), when they moved one; else primary first, then by name.
      sessions: orderedGroups(
        withSessionLabels(
          registry.list((session, pane) => {
            const a = activity.get(session, pane.paneId);
            return a !== undefined && (a.activeAt > a.seenAt || (a.bellAt ?? 0) > a.seenAt);
          }),
          sessionLabels.labelOf,
        ),
        opts.order?.groups(),
      ),
      notifications: { snoozedUntil: snooze.until() },
      update: updateStatusWithPeers(),
      ts: Date.now(),
    };
    // Parents and children (ADR 0204): the one resolver over every pane of this answer, so a tag that
    // names a parent in another session of a widened body joins it too. Each engine already resolved its
    // own session; this is the same rule over the wider answer, and a no-op on a herd with no claim.
    const [relAgents, relShells] = resolveRelations([body.agents, body.shellPanes]);
    body.agents = relAgents ?? body.agents;
    body.shellPanes = relShells ?? body.shellPanes;
    // Only report device state when the feature is on, so an off deployment sends nothing new.
    if (device !== null) body.device = device;
    // Only while the mux is down for a cause the phone words (a refused token), like `device`.
    if (muxFault !== undefined) body.muxFault = muxFault;
    // CREW HONESTY (M94 review row 12): tricks are not merged across the crew yet. The lead's phone could
    // not tap a member's trick (its routes are this bridge's own, and a foreign host is 404), so a member
    // tells its lead nothing about its tricks: no `tricksRev`, no Tricks Space, no trick tab, no trick
    // pane. Dropped HERE, on the member, so no lead of any version can merge, push or count one. The lead's
    // own body and a solo body are unchanged.
    if (forCrew) return body;
    // Only when a tricks folder exists (M94), or the official list offers a trick on a bridge that runs
    // tricks (service.ts `rev`): an install with neither sends the bytes it always sent.
    const tricksRev = opts.tricks?.rev();
    if (tricksRev !== undefined) body.tricksRev = tricksRev;
    // The switch for tricks as a whole (bridge/tricks/feature-switch.ts), as `hillOff` carries the Hill's: every
    // phone draws the switch and the off state from it, so a second phone sees a change on its next poll.
    if (opts.tricks !== undefined && !opts.tricks.switchedOn()) body.tricksOff = true;
    // The trick sessions (M94 slice 03, bridge/tricks/panes.ts): the Tricks Space after the real Spaces, a
    // tab per trick, a pane per session part. Added AFTER `sessions` took its counts and outside every
    // state engine, so no count, triage or push ever sees one. None without a trick session.
    const trickSessions = opts.tricks?.sessionPanes();
    if (trickSessions !== undefined) {
      const placed = placeTrickSessions(trickSessions, {
        numbers: body.workspaces.map((w) => w.number),
        // A widened body tags every pane with its session (types.ts says why); a trick pane takes the primary's.
        session: widen ? registry.primary : undefined,
      });
      body.workspaces = [...body.workspaces, placed.workspace];
      body.tabs = [...body.tabs, ...placed.tabs];
      body.agents = [...body.agents, ...placed.panes];
    }
    return body;
  };

  /**
   * Every watchable pane in sight, by watch key, with the pane id it currently answers to.
   *
   * Built per request and thrown away: it is read by the list route only, which a phone opens when it
   * is looking at Settings. A watched pane that is in NO snapshot is simply absent from the map, which
   * is what makes its row list without a link rather than disappear (ADR 0042).
   */
  const watchedPaneIds = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const rt of registry.all()) {
      for (const view of rt.engine.current().agents) {
        const pane = localWatchPane(view, rt.isPrimary ? undefined : rt.name);
        if (pane !== undefined) out.set(pane.key, pane.paneId);
      }
    }
    for (const contribution of crewLead?.contributions() ?? []) {
      for (const wire of contribution.body?.agents ?? []) {
        const pane = peerWatchPane(wire, contribution.state.memberId);
        if (pane !== undefined) out.set(pane.key, pane.paneId);
      }
    }
    return out;
  };

  /** One pane's place in the list, as the sheet reads it. */
  const cacheWatchBody = (watch: CacheWatchSurface, pane: CacheWarnPane): CacheWatchResponse => ({
    on: watch.has(pane.key),
    global: notifyPrefs.current().cache,
    watchable: cacheWatchable(pane),
    warnSeconds: cfg.cacheWarnSeconds,
  });

  /** The whole bridge's list, with a pane id on every row whose pane is in sight. */
  const cacheWatchListBody = (watch: CacheWatchSurface): CacheWatchListResponse => {
    const ids = watchedPaneIds();
    return { entries: watch.list((entry) => ids.get(watchKeyOf(entry))) };
  };

  /**
   * This collie's own `(session)` resolution: the identical `registry.get` call the bridge made
   * before crews existed, plus the 404 it always answered. Named once so that BOTH the browser's host
   * gate and the peer's crew dispatch reach a local runtime through the same expression — two
   * spellings of "the primary session, or 404" would be two chances to disagree about what `?session=`
   * means, and §5 says a peer resolves it with today's exact semantics.
   */
  /**
   * THE RECEIPTS OF A MOVE (ADR 0202, X3: once per request id). A move names a `requestId`; the first answer
   * is kept for ten minutes and answers a retry with the same id and the same request without moving again.
   * The same id with another request is `409 order.id_reused`. One list per caller (the token's id, the
   * paired device's id, else the device name; an owner token's call also passes the owner client's own store first, bridge/owner-client.ts). In
   * memory: a restart forgets them, and a retry after it moves to the same place again, which changes nothing.
   */
  // The one predicate: this machine announces `order` (in `/api/config` and in the crew hello) exactly when the route can serve it.
  const orderServed = opts.order !== undefined;
  const orderAnswer = (result: OrderResult): Response => json(result.body, null, result.status);
  const orderReceipts = new DoorKeyReceipts(Date.now, KEY_RECEIPT_MAX, () => orderAnswer(orderRefusal("order.id_reused")));
  // One lane for every move of this bridge: one at a time, each over the order the moves before it left.
  const orderLane = new OrderLane();
  // The list a caller's receipts live in: the token's id for a client token, the pairing's id for a paired device, else the
  // device name the audit line records. Two callers never share a list, so two clients that count their request ids from 1
  // never meet `409 order.id_reused` for each other's ids.
  const orderCallerKey = (req: Request, device: string | null): string => {
    const client = clientOf(req, pairingGate);
    if (client !== null) return `order:ct:${client.id}`;
    const paired = pairedDeviceId(req, pairingGate);
    if (paired !== null) return `order:dev:${paired}`;
    return `order:device:${device ?? ""}`;
  };
  const orderRoute = async (rt: SessionRuntime, req: Request, url: URL, caller: RouteCaller): Promise<Response> => {
    const store = opts.order;
    // A bridge built without a store (a test harness) has no order: its own code, and `/api/config` and the crew hello omit `order`.
    if (store === undefined) return orderAnswer(orderRefusal("order.unavailable"));
    const raw = await req.text();
    const parsed = parseOrderBody(parseJson(raw));
    if ("status" in parsed) return orderAnswer(parsed);
    const device = caller.device();
    return orderReceipts.once({ uid: orderCallerKey(req, device), paneId: rt.name, id: parsed.requestId, body: `${url.search}\n${raw}` }, async () => {
      const result = await orderMove(parsed, {
        session: rt.name,
        rows: () => rt.engine.current(),
        groups: () => orderedGroups(registry.list(() => false), store.groups()).map((one) => one.name),
        mux: rt.herdr,
        store,
        lane: orderLane,
        poke: () => rt.engine.pokeNow(),
        placeNow: () => rt.engine.applyOrderNow(),
        audit: (detail) => caller.audit.record({ action: "order.move", session: rt.name, device, detail: { ...detail } }),
      });
      return orderAnswer(result);
    });
  };

  /**
   * A PERSON'S PARENT CHOICE (ADR 0205, bridge/pane-parent-route.ts), once per request id like a move: the first
   * 2xx answer is kept for ten minutes per caller (the same caller key as a move, in its own list), and the same
   * id with another request is `409 relation.id_reused`. One lane for every choice of this bridge.
   */
  // The one predicate: this machine announces `paneRelation: 2` exactly when the route can serve it.
  const parentsServed = opts.parents !== undefined;
  const parentAnswer = (result: ParentResult): Response => json(result.body, null, result.status);
  const parentReceipts = new DoorKeyReceipts(Date.now, KEY_RECEIPT_MAX, () => parentAnswer(parentRefusal("relation.id_reused")));
  const parentLane = new ParentLane();
  const parentRoute = async (rt: SessionRuntime, paneId: string, req: Request, url: URL, auditLog: AuditLog, device: string | null): Promise<Response> => {
    const store = opts.parents;
    if (store === undefined) return parentAnswer(parentRefusal("relation.unavailable"));
    const raw = await req.text();
    const parsed = parseParentBody(parseJson(raw));
    if ("status" in parsed) return parentAnswer(parsed);
    // The caller's own list, as a move's, under its own name: a move and a parent choice never share an id space.
    const uid = `parent:${orderCallerKey(req, device)}`;
    return parentReceipts.once({ uid, paneId: `${rt.name}\u0000${paneId}`, id: parsed.requestId, body: `${url.pathname}${url.search}\n${raw}` }, async () => {
      const result = await setParent(paneId, parsed, {
        session: rt.name,
        rows: () => rt.engine.current(),
        elsewhere: (id) =>
          registry.all().some((other) => {
            if (other.name === rt.name) return false;
            const now = other.engine.current();
            return [...now.agents, ...now.shellPanes].some((p) => p.paneId === id);
          }),
        store,
        lane: parentLane,
        applyNow: () => rt.engine.applyRelationsNow(),
        poke: () => rt.engine.pokeNow(),
        audit: (detail) => auditLog.record({ action: "pane.parent", session: rt.name, device, paneId: detail.paneId, detail: { parent: detail.parent, outcome: detail.outcome, stored: detail.stored } }),
      });
      return parentAnswer(result);
    });
  };

  const localRuntime = (session: string | undefined, acceptEncoding: string | null): SessionRuntime | Response =>
    registry.get(session) ??
    jsonError(apiError("session.unknown", { session: session ?? "" }), 404, acceptEncoding);

  /**
   * A paired device's page read a pane and so closed its own notification for it
   * (`web/src/lib/pane-notifications.ts`); tell push the slot is shut on that device (rule 2).
   * Only the read the page itself marks as seen, which is the read it pairs with the close (a
   * prefetch carries no seen header and closes nothing), and only one that succeeded.
   */
  const noteSeenSlot = (
    device: string,
    req: Request,
    res: Response,
    url: URL,
    paneId: string,
    rt: SessionRuntime | null,
  ): void => {
    if (req.headers.get(SEEN_HEADER) === null) return;
    if (!res.ok && res.status !== 304) return;
    const tag = seenSlotTag(url, paneId, rt);
    if (tag !== null) push.noteSeen(device, tag);
  };

  /**
   * Everything session-scoped: the pane family, tab create/rename/close, workspace create.
   *
   * ── ONE BLOCK, TWO CALLERS, NO SECOND HANDLER SET ────────────────────────────
   * A browser reaches it through `Bun.serve`'s dispatch below; a LEAD reaches it through this
   * collie's `/crew/v1/*` surface, which hands over this very closure (CREW_PROTOCOL.md §5: "a 1:1
   * re-exposure of the routes the phone already calls, dispatched into the same handlers"). Not a
   * copy that agrees — the same code, so `reply` cannot acquire a crew-only behaviour and `history`
   * cannot acquire a host parameter.
   *
   * What differs between the two callers is *only* who is asking, which is exactly the
   * {@link RouteCaller} it takes: how the caller's request resolves to a runtime (a browser's may
   * resolve to another machine and be forwarded), how the caller is authorised (a browser by
   * `guard()`, a lead by the crew link plus the peer's own device policy — §12), and which audit log
   * the write lands in (the peer's is stamped `via:"crew"`).
   *
   * `null` ⇒ not a session-scoped path; the caller carries on with its own routing.
   */
  const serveSessionRoute = async (
    req: Request,
    url: URL,
    caller: RouteCaller,
  ): Promise<Response | null> => {
    const { pathname } = url;

    // ── "Look now" ────────────────────────────────────────────────────────
    // A READ, and gated as one. It changes nothing — `mux.refresh()` takes a listing and moves a
    // timer (mux/types.ts) — so gating it behind a device would refuse the one thing a read-only
    // phone most obviously may do: ask for a fresh screen. Coalesced so a burst (foreground +
    // visibility + a pull, one operator act) costs one listing.
    if (pathname === "/api/refresh" && req.method === "POST") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      // A refresh is a phone asking to be shown something, which is attention by any reading.
      rt.engine.noteAttention();
      await refreshes.run(rt.name, () => lookNow(rt));
      return json({ ok: true } satisfies ActionResponse, req.headers.get("accept-encoding"));
    }

    // ── Ask v1 (M56 spec 08) ─────────────────────────────────────────────
    // `POST /api/ask/<id>?session=<name>`: a tap on a dialog card, as one Answer to a single-use ask id.
    // Write-gated through the caller's own gate. A `?host=<member>` answer is forwarded to the member
    // whose ask book minted the id (the hook hold card on a member's pane, spec 12), refused before it
    // is tried when that member takes no writes; the member answers it here, through its crew caller.
    const askMatch = pathname.match(ASK_ROUTE);
    if (askMatch && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let body: JsonValue | undefined;
      try {
        // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseAnswerBody` checks every field.
        body = (await req.json()) as JsonValue;
      } catch {
        body = undefined;
      }
      const personTurn = (paneId: string): void => {
        const pane = walky?.paneAt(rt.name, paneId) ?? null;
        if (walky !== undefined && pane !== null && pane.agent) views?.notePersonTurn(walky.addressOf(pane.paneId, pane.instance));
      };
      return askRoute(rt, askMatch[1]!, body, { audit: caller.audit, device: caller.device(), redact: cfg.redact, acceptEncoding: req.headers.get("accept-encoding"), personTurn });
    }

    // ── Walky talky off for one session (M89 spec 04) ─────────────────────
    // The phone's switch in a pane's Messages sheet. Session-scoped, so a `?host=` set is forwarded to
    // the member that owns the pane (§21) and lands on its own `off.json`: the owner enforces the flag.
    // An idempotent set of one value, so a retry is safe and carries no request id.
    if (pathname === "/api/walky/off" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let body: JsonValue | undefined;
      try {
        // SAFETY: `Request.json()` output IS a JsonValue by construction; `walkyOffRoute` checks every field.
        body = (await req.json()) as JsonValue;
      } catch {
        body = undefined;
      }
      return walkyOffRoute(walky, rt.name, body, { audit: caller.audit, device: caller.device(), acceptEncoding: req.headers.get("accept-encoding") });
    }

    // ── Structural creates: new tab / new space (each opens a fresh shell pane) ──
    if (pathname === "/api/tab" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      return createTab(rt.herdr, rt.engine, req, caller.audit, caller.device(), rt.name, { receipts: launchReceipts });
    }
    if (pathname === "/api/workspace" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      return createWorkspace(rt.herdr, rt.engine, req, caller.audit, caller.device(), rt.name, folders, await sessionFolderOf(rt.name), { receipts: launchReceipts });
    }
    // A launch is a `/api/workspace` create the operator pre-declared: the client names a row in
    // `launchers.toml` and the bridge, never the client, supplies the command line. It sits here
    // rather than beside it in the browser dispatch so a crew lead reaches the same handler (§5).
    if (pathname === "/api/launch" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      // Forwarded to a member, a lead row rides along as `row` (ADR 0127 point 3); the member takes it
      // only from this link (`viaCrew`) with the lead's `X-Collie-Lead-Row` mark, and a phone that
      // sends one itself is refused.
      const rt = await caller.resolve(undefined, leadRowCarry(allowedLaunchers, homedir()));
      if (rt instanceof Response) return rt;
      return launch(rt.herdr, rt.engine, req, caller.audit, caller.device(), rt.name, allowedLaunchers, {}, {
        viaCrew: caller.via === "crew",
        harnesses,
        receipts: launchReceipts,
        launchWindow: opts.launchWindow,
        accounts: opts.accounts,
        starterReceipts,
        folders,
        switches: launcherSources.switches,
        recentRuns,
        sent,
        sessionFolder: await sessionFolderOf(rt.name),
        stateDir: cfg.stateDir,
      });
    }
    // Session-scoped like `/api/launch` beside it, so a `?host=` read is forwarded (§5) and the
    // member answers with its own agents, home, rows and history. `home` rides along so the client
    // can shorten a pinned `cwd` with a leading `~` without knowing which machine answered. Since ADR
    // 0127 the lead's rows are the crew's: the lead asks the member whether each pinned folder is
    // there and adds its own rows to the member's answer (`crew/launcher-rows.ts`).
    if (pathname === "/api/launchers" && req.method === "GET") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const acceptEncoding = req.headers.get("accept-encoding");
      const leadRows = leadRowsRead(
        async () => ({ merged: await launchersAdding.merged(), file: launchersAdding.file, home: homedir() }),
        (body) => json(body, acceptEncoding),
      );
      const rt = await caller.resolve(leadRows);
      if (rt instanceof Response) return rt;
      // The lead's folder questions are answered to the lead alone: a phone's `?cwd=` asks nothing.
      const asked = caller.via === "crew" ? url.searchParams.getAll(CWD_PARAM) : undefined;
      // A durable program's starters ride the same list (ADR 0102); every other multiplexer has none.
      return launchersRoute(allowedLaunchers, acceptEncoding, harnesses, launchersAdding, rt.herdr.listStarters?.bind(rt.herdr), asked);
    }
    // Add, remove or rename a row a phone added (ADR 0094). Writes, on the write gate. Since ADR 0127
    // they are answered by THIS machine's store whatever `?host=` says (the browser caller's resolver
    // does not forward them), so a lead's phone adds for the whole crew.
    const addedAnswer = await serveAddedLauncherRoute(req, pathname, caller, launcherSources);
    if (addedAnswer !== null) return addedAnswer;
    // Remove one line from this machine's one-off history, or clear it (ADR 0095). Writes, and
    // session-scoped for the same reason: `?host=` reaches that member's own history.
    const recentAnswer = await serveRecentRunRoute(req, pathname, caller, recentRuns);
    if (recentAnswer !== null) return recentAnswer;
    // Check one typed line before it runs (ADR 0095, amendment): a READ that runs and stores nothing,
    // forwarded with `?host=` so the peer's own scan answers for the machine that would run it.
    const checkAnswer = await serveLaunchCheckRoute(req, pathname, caller);
    if (checkAnswer !== null) return checkAnswer;
    // Sent (ADR 0107): this machine's record of shell lines, read and changed per machine. Session-scoped
    // for `/api/launchers`' reason: `?host=` reaches that member's own file. A lead's `scope=all` asks
    // every member itself and merges; a crew caller is a lead asking this machine, so it answers alone.
    const sentAnswer = await serveSentRoute(req, url, caller, {
      sent,
      self: sentSelf,
      redact: cfg.redact,
      home: homedir(),
      members: caller.via === "crew" || crewLead === undefined ? null : () => sentMembersOf(crewLead, caller.device(), cfg.redact),
    });
    if (sentAnswer !== null) return sentAnswer;
    // This machine's folder list for the new-space sheet, and a star on one of its folders. A list
    // per MACHINE, but session-scoped for `/api/launchers`' reason: the same `?host=` forward reaches
    // the peer whose folders they are, and a list from the lead would name folders on the wrong disk.
    // The folder browser (#467) reads under home with the Files view's private folders denied.
    const folderBrowse: FolderBrowseContext = { home: homedir(), privateFolders: filesPrivateFolders(cfg) };
    const folderAnswer = await serveFolderRoute(req, pathname, caller, folders, folderBrowse);
    if (folderAnswer !== null) return folderAnswer;
    // This machine's "Worktree folder" setting: session-scoped for the folder list's reason, so a
    // `?host=` call reads and writes the member's own value, never the lead's.
    const worktreeFolderAnswerRes = await serveWorktreeFolderRoute(req, pathname, caller, worktreeFolderSetting);
    if (worktreeFolderAnswerRes !== null) return worktreeFolderAnswerRes;
    // Accounts (M101): this machine's, read and changed per machine. Session-scoped for the folder
    // setting's reason: `?host=` reaches the member whose folders they are.
    const accountsAnswer = await serveAccountsRoute(req, pathname, caller, opts.accounts);
    if (accountsAnswer !== null) return accountsAnswer;
    // ── Blobs: the bytes a pi/omp journal named (`resolveImageUrl` in journal/pi.ts) ──
    //
    // A READ, and gated as one: it hands back a picture an agent already put in its own log, so a
    // read-only device may see it exactly as it may see the pane text that mentions it. Like that
    // text it needs the pairing token (ADR 0086), so the phone fetches it and shows an object URL. It is session-scoped so `caller.resolve()` forwards a `?host=` call to the
    // member whose disk holds the file — the lead has no copy of a peer's blob (§9.1).
    const blobMatch = pathname.match(BLOB_ROUTE);
    if (blobMatch && req.method === "GET") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) {
        // A member's blob, forwarded: the lead states the cache rule itself rather than relaying the
        // member's, because a member one release behind still says `max-age=3600` with an ETag, and
        // the phone's cache must not keep it whoever served it (`blobRoute`).
        rt.headers.set("cache-control", "private, no-store");
        rt.headers.delete("etag");
        return rt;
      }
      let hash: string;
      try {
        hash = decodeURIComponent(blobMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      return blobRoute(hash, cfg.journalRoots.pi);
    }

    // ── The project picture (ADR 0160): a picture a pane's `collie.toml` names, by version ──
    //
    // A READ, gated like a blob: the phone fetches it with the pairing token and keeps its own copy by
    // version. Forwarded with `?host=` to the member whose disk holds it. The lead believes nothing the
    // member sends: it reads at most the picture cap, checks the picture's rules and the version itself,
    // types the bytes from the bytes, and states the cache rule; anything else is the same 404 as a miss.
    const pictureMatch = pathname.match(PROJECT_PICTURE_ROUTE);
    if (pictureMatch && req.method === "GET") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return await forwardedPictureRoute(pictureMatch[1] ?? "", rt);
      return await projectPictureRoute(pictureMatch[1] ?? "", opts.projectPictures);
    }

    // ── Changes, asked by workspace (ADR 0065): the list every pane of the space shows ──
    const workspaceChangesMatch = pathname.match(WORKSPACE_CHANGES_ROUTE);
    if (workspaceChangesMatch && req.method === "GET") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(workspaceChangesMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      return workspaceChanges(rt.engine, workspaceId, url, req, changesScope(cfg, caller), cfg.redact);
    }

    // ── Files, asked by workspace (ADR 0083): one folder or one file under the same root ──
    const workspaceFilesMatch = pathname.match(WORKSPACE_FILES_ROUTE);
    if (workspaceFilesMatch && req.method === "GET") {
      const denied = caller.gate("device-read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(workspaceFilesMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      return workspaceFiles(rt.engine, workspaceId, url, req, filesPrivateFolders(cfg), homedir(), cfg.redact);
    }

    // ── Files, which paths exist (ADR 0088): the pane view's links, asked in one batch ──
    const paneExistMatch = pathname.match(PANE_FILES_EXIST_ROUTE);
    const workspaceExistMatch = paneExistMatch ? null : pathname.match(WORKSPACE_FILES_EXIST_ROUTE);
    const existMatch = paneExistMatch ?? workspaceExistMatch;
    if (existMatch) {
      const denied = caller.gate("device-read");
      if (denied) return denied;
      if (req.method !== "POST") return text("method not allowed", 405);
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let id: string;
      try {
        id = decodeURIComponent(existMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      const subject = paneExistMatch ? ({ kind: "pane", paneId: id } as const) : ({ kind: "workspace", workspaceId: id } as const);
      return filesExist(rt.engine, subject, req, filesPrivateFolders(cfg), homedir());
    }

    const subagentMatch = pathname.match(PANE_SUBAGENT_ROUTE);
    if (subagentMatch) {
      const denied = caller.gate("device-read");
      if (denied) return denied;
      if (req.method !== "GET") return text("method not allowed", 405);
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let paneId: string;
      let agentId: string;
      try {
        paneId = decodeURIComponent(subagentMatch[1]!);
        agentId = decodeURIComponent(subagentMatch[2]!);
      } catch {
        return text("malformed URL", 400);
      }
      return paneSubagent(cfg, journals, rt.engine, rt.herdr, paneId, agentId, req);
    }

    // ── Files, one picture as bytes (ADR 0090): the image the text read called binary ──
    const paneImageMatch = pathname.match(PANE_FILES_IMAGE_ROUTE);
    const workspaceImageMatch = paneImageMatch ? null : pathname.match(WORKSPACE_FILES_IMAGE_ROUTE);
    const imageMatch = paneImageMatch ?? workspaceImageMatch;
    if (imageMatch) {
      const denied = caller.gate("device-read");
      if (denied) return denied;
      if (req.method !== "GET") return text("method not allowed", 405);
      const rt = await caller.resolve();
      // A member's picture, forwarded: the lead states the picture's headers itself, because the
      // proxy keeps only a few of the member's (`proxiedResponse`), and a member one release behind
      // answers a 404 that must not be cached either.
      if (rt instanceof Response) return forwardedFilesImage(rt);
      let id: string;
      try {
        id = decodeURIComponent(imageMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      const subject = paneImageMatch ? ({ kind: "pane", paneId: id } as const) : ({ kind: "workspace", workspaceId: id } as const);
      return filesImage(rt.engine, subject, url, filesPrivateFolders(cfg), homedir());
    }

    const claudeCommandsMatch = pathname.match(PANE_CLAUDE_COMMANDS_ROUTE);
    if (claudeCommandsMatch) {
      const denied = caller.gate("device-read");
      if (denied) return denied;
      if (req.method !== "GET") return text("method not allowed", 405);
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let paneId: string;
      try {
        paneId = decodeURIComponent(claudeCommandsMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      const pane = rt.engine.current().agents.find((p) => p.paneId === paneId);
      if (pane === undefined) {
        return json({ commands: [] }, req.headers.get("accept-encoding"));
      }
      const home = homedir();
      const cwd = pane.cwd === "" ? null : pane.cwd;
      // Fail closed: a fault anywhere in the scan is an empty list, never a 500 that names a path.
      let commands: ClaudeCommand[] = [];
      try {
        if (canonicalAgent(pane.agent?.toLowerCase().trim() ?? "") !== "claude") {
          const family = canonicalAgent(pane.agent?.toLowerCase().trim() ?? "");
          const skillAgent = skillAgentFor(family);
          if (skillAgent !== undefined) {
            // An added account's agent reads its own folder (M101): the scan reads the same one.
            commands = await discoverAgentSkills(skillAgent, { home, cwd, env: opts.accounts?.envOf(rt.name, pane) ?? process.env });
          }
        } else {
          commands = await discoverClaudeCommands({
            home,
            cwd,
            configDir: opts.accounts?.folderOf(rt.name, pane) ?? claudeConfigDir(cfg.journalRoots.claude, home),
          });
        }
      } catch (err) {
        console.warn(`[claude-commands] the scan failed, answering an empty list: ${String(err)}`);
      }
      return json({ commands }, req.headers.get("accept-encoding"));
    }

    // ── Worktrees: a branch from a folder (ADR 0093) ──
    // A branch made from a FOLDER (M48, ADR 0093): the New sheet's Where field names the repo by its
    // folder. Both go to the addressed host (ADR 0126 point 6): a `?host=` call is forwarded by
    // `caller.resolve()` and the member runs these same two handlers with its own receipts.
    if (pathname === "/api/worktree/plan" && req.method === "GET") {
      const denied = caller.gate("read");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      return planWorktree(req, worktreeChoices, { folderSetting: worktreeFolderSetting });
    }
    if (pathname === "/api/worktree" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      // Before `resolve`: on a lead that forwards the create to a member, the forward itself is the
      // long wait (WORKTREE_WRITE_BUDGET_MS, bridge/crew/peer-client.ts), and it happens inside it.
      server.timeout(req, WORKTREE_ROUTE_BUDGET_S);
      // A lead row rides along as `launch`'s does (ADR 0127 point 3).
      const rt = await caller.resolve(undefined, leadRowCarry(allowedLaunchers, homedir()));
      if (rt instanceof Response) return rt;
      return createWorktreeAt(rt.herdr, rt.engine, req, caller.audit, caller.device(), rt.name, allowedLaunchers, {
        viaCrew: caller.via === "crew",
        receipts: worktreeReceipts,
        bases: worktreeBases,
        choices: worktreeChoices,
        folderSetting: worktreeFolderSetting,
        harnesses,
        folders,
        accounts: opts.accounts,
      });
    }
    // ── The order of the rows (ADR 0202): move a group, a space, a tab or a pane in its list ──
    if (pathname === "/api/order" && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      return orderRoute(rt, req, url, caller);
    }

    // ── Tab actions: rename (set its label) / close (kill it + every pane in it) ──
    const tabMatch = pathname.match(TAB_ACTION_ROUTE);
    if (tabMatch && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      const tabId = decodeURIComponent(tabMatch[1]!);
      const action = tabMatch[2];
      const device = caller.device();
      if (action === "close") return closeTab(rt.herdr, rt.engine, tabId, req, caller.audit, device, rt.name);
      return renameTab(rt.herdr, rt.engine, tabId, req, caller.audit, device, rt.name);
    }

    // ── Space rename: set its name, where the multiplexer (a durable program) declares `renameSpace` ──
    const spaceMatch = pathname.match(SPACE_ACTION_ROUTE);
    if (spaceMatch && req.method === "POST") {
      const denied = caller.gate("write");
      if (denied) return denied;
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      const spaceId = decodeURIComponent(spaceMatch[1]!);
      return renameSpace(rt.herdr, rt.engine, spaceId, req, caller.audit, caller.device(), rt.name);
    }

    // ── A durable program's history (M53 spec 11): the list, the items of one, a reopen ──
    if (DURABLE_CONVERSATIONS_ROUTE.test(pathname)) {
      const denied = caller.gate("read");
      if (denied) return denied;
      if (req.method !== "GET") return text("method not allowed", 405);
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      return durableConversations(rt.herdr, url, req, cfg.redact);
    }
    const conversationMatch = pathname.match(DURABLE_CONVERSATION_ROUTE);
    if (conversationMatch) {
      const reopen = conversationMatch[2] === "reopen";
      const denied = caller.gate(reopen ? "write" : "read");
      if (denied) return denied;
      if (req.method !== (reopen ? "POST" : "GET")) return text("method not allowed", 405);
      const rt = await caller.resolve();
      if (rt instanceof Response) return rt;
      let id: string;
      try {
        id = decodeURIComponent(conversationMatch[1]!);
      } catch {
        return text("malformed URL", 400);
      }
      if (reopen) return reopenConversation(rt.herdr, rt.engine, id, req, caller.audit, caller.device(), rt.name);
      return durableConversationItems(rt.herdr, id, url, req, cfg.redact);
    }

    // ── Per-pane read / send ─────────────────────────────────────────────
    const paneMatch = pathname.match(PANE_ROUTE);
    if (paneMatch) {
      const paneId = decodeURIComponent(paneMatch[1]!);
      const action = paneMatch[2];
      // Reading a pane is allowed for any access-gated client; every action (reply/keys/upload/
      // close) types into or restructures a terminal, so it additionally needs an authorised device.
      // `history` and `changes` are READS despite being action segments — one reads a log off disk,
      // the other runs read-only git over the pane's folder.
      const isRead = !action || isPaneReadAction(action) || (action === "pins" && req.method === "GET");
      // `files` is a read that still needs an authorised device (ADR 0083); see paneGateLevel.
      const denied = caller.gate(paneGateLevel(action, req.method));
      if (denied) return denied;
      // The mirror's own poll, from a paired device: stamped here, before a peer's pane is forwarded,
      // because the push it governs is sent by this collie (bridge/push.ts, rules 1 and 2).
      const viewer = !action && req.method === "GET" ? pairedLabel(req, pairingGate) : null;
      if (viewer !== null) push.notePoll(viewer);
      const rt = await caller.resolve();
      if (rt instanceof Response) {
        if (viewer !== null) noteSeenSlot(viewer, req, rt, url, paneId, null);
        return rt;
      }
      const { herdr, name: session } = rt;
      // You are in this pane: reading it, replying, sending keys, browsing its history. That is
      // the whole definition of "seen" (.adr/0003), and this is the one place every such request
      // passes through. It cannot false-positive from background polling — the dashboard loader
      // only ever fetches /api/snapshot; paneLoader is the sole reader of pane text — nor from a
      // cross-site request forged at a guessed pane id (see marksPaneSeen).
      //
      // Gated on the request actually being ROUTED below. PANE_ROUTE constrains `action` to the
      // known set, so the only way to reach here unrouted is a method mismatch (a GET at /reply, a
      // POST at /history) — which 405s. Without this a malformed request still marked the pane seen.
      //
      // ── AND IT IS RECORDED EXACTLY ONCE, ON THE OWNING HOST ────────────────
      // A pane on a peer never reaches this line on the LEAD: `caller.resolve()` returned the peer's
      // forwarded response above. It reaches it on the PEER, through the crew dispatch, against the
      // peer's own ledger — which is what makes "seen" one shared fact (.adr/0003) rather than two
      // machines' guesses, and why the `x-collie-seen` header is forwarded verbatim.
      const routed = isRead ? req.method === "GET" : req.method === "POST" || (action === "pins" && req.method === "DELETE");
      // A read marks a pane seen, except one a person marked unseen by hand: only a write clears that mark
      // (activity.ts `noteLooked`, ADR 0201), so a client that reads its focused pane on every poll keeps it.
      if (routed && marksPaneSeen(req, action)) {
        if (isRead) activity.noteLooked(session, paneId);
        else activity.noteSeen(session, paneId);
      }
      // A pane request means a phone is looking at this collie — the second of the two routes that
      // stamp attention (state-engine.ts § noteAttention). It is stamped HERE rather than at the
      // browser's dispatch so that a pane the lead FORWARDED to a peer counts on the peer, where
      // the census that attention tightens actually runs.
      if (routed) rt.engine.noteAttention();
      // Every action is a write; attribute it to the authorised device for the audit trail.
      // `history` is a read, so it gets no device attribution (nothing is written to attribute).
      const device = isRead ? null : caller.device();
      const audit_ = caller.audit;

      if (!action && req.method === "GET") {
        const read = await readPane(herdr, cfg, paneId, url, req, paneReadHint(rt.engine, paneId));
        if (viewer !== null) noteSeenSlot(viewer, req, read, url, paneId, rt);
        return read;
      }
      if (action === "history" && req.method === "GET")
        return paneHistory(cfg, journals, transcripts, rt.engine, herdr, paneId, url, req);
      if (action === "chat" && req.method === "GET")
        return paneChat(cfg, journals, live, rt.engine, herdr, paneId, url, req, rt.send === undefined ? undefined : (pane) => rt.send!.queuedOf(rt.name, pane));
      if (action === "pins" && (req.method === "GET" || req.method === "POST" || req.method === "DELETE")) {
        let body: JsonValue | undefined;
        if (req.method === "POST") {
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction; `pinsRoute` checks every field.
            body = (await req.json()) as JsonValue;
          } catch {
            body = undefined;
          }
        }
        const answer = await pinsRoute(
          {
            store: pins,
            journal: await pinsJournal(cfg, journals, transcripts, rt.engine, herdr, paneId, (pane, key) => pinKeys.remember(pinPaneKey(session, pane), pinFingerprint(session, pane), key)),
            redact: cfg.redact,
            audit: audit_,
            device,
            session,
            paneId,
          },
          { method: req.method, pin: url.searchParams.get("pin"), body },
        );
        return pinsResponse(answer, req.headers.get("accept-encoding"));
      }
      // `DELETE /api/pane/:id/held?request=<id>`: the Cancel or Dismiss on a queued row, by the pane it
      // sits on, so the crew link carries it to the member that holds the row (issue 740). The same
      // answer as `DELETE /api/send/<id>?pane=<id>`, which stays for this collie's own panes.
      if (isHeldCancel(pathname, req.method)) {
        return heldCancelRoute(rt, url.searchParams.get("request") ?? "", paneId, { audit: audit_, device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // The person's "It arrived" on an `unknown` send (M102 spec 01), by the pane the receipt sits on, so the
      // crew link carries it to the member whose store keeps the receipt.
      if (action === "arrived" && req.method === "POST") {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `arrivedRoute` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return arrivedRoute(rt, paneId, body, { audit: audit_, device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      if (action === "changes" && req.method === "GET") return paneChanges(rt.engine, paneId, url, req, changesScope(cfg, caller), cfg.redact);
      if (action === "files" && req.method === "GET")
        return paneFiles(rt.engine, paneId, url, req, filesPrivateFolders(cfg), homedir(), cfg.redact);
      // A pane that takes guarded controls has no screen to type into and no read-back to guard a
      // send, so it refuses both raw routes and takes `send` and `abort` instead (ADR 0101).
      if ((action === "reply" || action === "keys") && req.method === "POST") {
        const refusal = rawInputRefusal(herdr);
        if (refusal !== null) return json(refusal.body, req.headers.get("accept-encoding"), refusal.status);
      }
      // A landed input makes the engine hot for a few polls (§ isPaneInput). On a member this runs
      // through the crew dispatch, so the member that owns the pane is the one that goes hot.
      // A reply that submits text runs this session's Send Protocol (M56 spec 06), on any terminal
      // pane: an agent's (its string picks the profile) or a bare shell's (no profile, typed and Entered blind).
      if (action === "reply" && req.method === "POST")
        return afterPaneInput(rt.engine, await replyPane(herdr, cfg, paneId, req, audit_, device, session, { ...replySendOf(rt), readHint: paneReadHint(rt.engine, paneId) }));
      if (action === "keys" && req.method === "POST") {
        const unbound = await doorKeysUnbound(req, rt.engine, paneId);
        if (unbound !== null) return unbound;
        return afterPaneInput(rt.engine, await keysPane(herdr, cfg, paneId, req, audit_, device, session, paneReadHint(rt.engine, paneId), rt.engine.current().agents.find((agent) => agent.paneId === paneId)?.agent));
      }
      if (action === "upload" && req.method === "POST") return uploadPane(cfg, paneId, req, audit_, device, session);
      if (action === "close" && req.method === "POST") {
        const closed = await closePane(herdr, rt.engine, paneId, req, audit_, device, session);
        // A closed sign-in session's account (M101, Change login) is read again at the next list read,
        // not at the next snapshot: the phone that ended it reads the list right after this answer.
        const now = rt.engine.current();
        opts.accounts?.keep(rt.name, [...now.agents, ...now.shellPanes].map((p) => p.paneId));
        return closed;
      }
      if (action === "rename" && req.method === "POST") return renamePane(herdr, rt.engine, paneId, req, audit_, device, session);
      if (action === "focus" && req.method === "POST") return focusPane(herdr, rt.engine, paneId, req, audit_, device, session);
      if (action === "seen" && req.method === "POST") return seenPane(activity, rt.engine, paneId, req, audit_, device, session);
      // The text of a program's copy (ADR 0206): a write-gated device only, cleaned and masked as the screen is.
      if (action === "clipboard" && req.method === "POST") {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `clipboardAnswer` checks the one field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = clipboardAnswer({ signals: rt.signals, audit: audit_, redact: cfg.redact }, { paneId, session, device, body });
        if (answer.status === 403) return text(answer.refusal, answer.status);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      // A person puts this session under another one, or out again (ADR 0205): the gate of a move, ids only.
      if (action === "parent" && req.method === "POST") return parentRoute(rt, paneId, req, url, audit_, device);
      // An answer to an ask, by id, from a person's tap (ADR 0100). The receipt is written before
      // the answer leaves; on a crew it lives on the member that owns the pane.
      if (action === "answer" && req.method === "POST") {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `answerPane` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answered = await answerPane(paneId, body, {
          // A local program's writes take the structured driver's lock, so they never run beside a send.
          adapter: rt.driver?.lockedWrites(herdr) ?? herdr,
          receipts: answerReceipts,
          audit: audit_,
          device,
          session,
          settled: () => rt.engine.pokeNow(),
        });
        return "text" in answered ? text(answered.text, answered.status) : json(answered.body, req.headers.get("accept-encoding"), answered.status);
      }
      // A Stop on a pane with a screen (M68 spec 01): a person's tap presses the profile's interrupt key
      // and answers a receipt. A pane that takes guarded controls (a program) keeps the abort below.
      if (action === "abort" && req.method === "POST" && rt.stop !== undefined && rawInputRefusal(herdr) === null) {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `stopRoute` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return stopRoute(rt, paneId, body, { audit: audit_, device, session, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // A Clear on a pane with a screen (ADR 0116, the Clear paragraph): a person's tap empties the harness's
      // box with the profile's clear key and answers a receipt. A pane that takes guarded controls (a program) has no box.
      if (action === "clear" && req.method === "POST" && rt.clear !== undefined && rawInputRefusal(herdr) === null) {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `clearRoute` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return clearRoute(rt, paneId, body, { audit: audit_, device, session, acceptEncoding: req.headers.get("accept-encoding"), redact: cfg.redact });
      }
      // Edit on the chat's waiting card (ADR 0122, the 2026-11-22 addendum): a person's tap takes the agent's
      // whole queue back into the phone's composer, with the harness's own dequeue key and the journal's proof.
      if (action === "dequeue" && req.method === "POST" && rt.dequeue !== undefined && rawInputRefusal(herdr) === null) {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `dequeueRoute` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const ask = await paneDequeueAsk(cfg, journals, live, rt.engine, herdr, paneId);
        return dequeueRoute(rt, paneId, body, ask, { audit: audit_, device, session, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // A send or an abort that names the turn or ask the phone saw (ADR 0101), or a tap on one of the
      // program's belt buttons (M53 spec 07, the turn optional). The receipt is written before the control
      // leaves; on a crew it lives on the member that owns the pane.
      if ((action === "send" || action === "abort" || action === "action") && req.method === "POST") {
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `controlPane` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const controlled = await controlPane(action, paneId, body, {
          adapter: rt.driver?.lockedWrites(herdr) ?? herdr,
          receipts: controlReceipts,
          audit: audit_,
          device,
          session,
          // The program took it: the turn moves or stops, so look now and keep looking for a while.
          settled: () => {
            rt.engine.noteInput();
            rt.engine.pokeNow();
          },
        });
        return "text" in controlled ? text(controlled.text, controlled.status) : json(controlled.body, req.headers.get("accept-encoding"), controlled.status);
      }
      return text("method not allowed", 405);
    }

    return null;
  };

  // A peer answers its lead with its OWN view and never a merged one — a crew link never forwards a
  // `host=` because a peer has no peers (§4). Hence `localSnapshot`, not the merged body below.
  //
  // The second closure is the per-pane half of the same idea (§5): the lead's request is dispatched
  // into the block above, authorised by the PEER's own gate (bridge/crew/peer-gate.ts) and audited in
  // the PEER's own log with `via:"crew"` and the originating member (§12). The lead's verdict is not
  // an input — it never crosses the wire.
  const crewHandler = opts.crewRouter?.({
    // The view comes off the LEAD's request (`bridge/crew/router.ts` reads it with the same
    // `selectView` the browser route uses), never from a literal here: this line used to hard-code a
    // narrow answer, which made a member's second session unreachable no matter what the phone asked
    // (M22/06). `?sessions=all` is additive and optional under §7.1, so CREW_PROTOCOL_VERSION does
    // not move, and a lead that does not send it still gets the primary session. A crew request may
    // still not name a host — widening is a second dimension of ONE machine, and a peer has no
    // peers (§4).
    snapshot: (view) => localSnapshot(view.session, null, view.widen, true),
    // M22/03: this collie's own capability declaration, for `hello`. The SAME expression the
    // `/api/config` route below publishes to a browser — the primary session's adapter — so a peer
    // cannot report capabilities that differ from the ones it serves its own operator.
    mux: () => {
      const active = registry.get();
      return active === undefined ? null : muxConfigBody(active.herdr);
    },
    // M76 spec 04: the agent panes this machine serves, for its `snapshot` answer. `null` until the
    // primary session's engine has read its multiplexer once (`bridge` is `disconnected` before the
    // first good poll and while the multiplexer is down): a count it cannot make is not zero.
    panes: () => {
      const runtimes = registry.ordered();
      if (runtimes.find((rt) => rt.isPrimary)?.engine.current().bridge !== "connected") return null;
      return runtimes
        .map((rt) => rt.engine.current())
        .filter((snap) => snap.bridge === "connected")
        .reduce((sum, snap) => sum + snap.agents.length, 0);
    },
    // M77 spec 01: this machine's own host name, for its `snapshot` answer, so a lead can tell which
    // members share a machine.
    host: machineHost,
    // M55: every session's card, so the lead can answer `/api/config?host=&session=` for a program
    // session on this machine. Null on a machine that runs no program, so its `hello` is unchanged.
    sessions: () => registry.cards(),
    // M56 spec 09: the Surface reader version, on a build that computes a Surface.
    surfaceVersion: cfg.sendProtocol || cfg.surfaceShadow ? SURFACE_VERSION : undefined,
    // ADR 0202: the same predicate as `/api/config`'s `order`.
    orderServed,
    // ADR 0205: the same predicate as `/api/config`'s `paneRelation: 2`.
    parentsServed,
    dispatch: async (req, url, from, client) => {
      const session = url.searchParams.get("session") ?? undefined;
      const device = crewDeviceOf(req);
      // A client token's write that the lead's rights table allowed (M109 spec 04b, the client path,
      // bridge/crew/forward.ts): the route runs on the lead's word, inside the client's context, so the audit
      // line, the send record and the ask record name the client as the lead named it. The gate then passes at
      // every level, whatever this member's device allowlist holds (the owner's decision of 2026-11-26). A
      // paired phone's forward keeps this member's own device policy.
      const byLead = client !== undefined;
      const run = async (): Promise<Response> => {
      // The lead's forget for a device it revoked (ADR 0094). Crew-only by construction: the browser
      // path refuses this path before routing, so only an admitted lead's request reaches it. Admitted
      // as a READ: the link's two factors are the authority, and the revoked device is, by definition,
      // not one this machine's device policy would still name.
      if (url.pathname === FORGET_DEVICE_PATH && req.method === "POST") {
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; only one string is read.
          body = (await req.json()) as JsonValue;
        } catch {
          return text("bad body", 400);
        }
        const forgotten = asJsonRecord(body)?.device;
        if (typeof forgotten !== "string" || forgotten.trim() === "") return text("bad body", 400);
        const gone = await forgetDeviceRows(addedLaunchers, forgotten.trim(), "crew", audit.scoped({ via: "crew", from }), "device-revoked");
        return json({ ok: true, removed: gone.length }, req.headers.get("accept-encoding"));
      }
      // A walky talky message the lead routed here (§21). Crew-only by construction: the browser path
      // answers only the GET on this path. Not behind the device gate: no phone stands behind it, and
      // the lead's attestation in the body is what admits it (bridge/walky/crew.ts checks it).
      const walkyPane = url.pathname.match(WALKY_PANE_ROUTE);
      // The pane's list, which the lead forwards for a phone's `?host=` read (§21, added 2026-10-18):
      // answered from this machine's own log, under this machine's own read gate, like `chat`.
      if (walkyPane && req.method === "GET") {
        const verdict = crewGate("read", cfg, device);
        if (!verdict.ok) return text(verdict.reason, 403);
        const rt = localRuntime(session, null);
        if (rt instanceof Response) return rt;
        let paneId: string;
        try {
          paneId = decodeURIComponent(walkyPane[1]!);
        } catch {
          return text("malformed URL", 400);
        }
        // Never audited (CREW_PROTOCOL §21): the member merges its siblings' rows as its phone route does, and writes no line.
        return walkyPaneRoute(walky, rt.name, paneId, url.searchParams.get("limit"), req.headers.get("accept-encoding"));
      }
      if (walkyPane && req.method === "POST") {
        const handler = opts.walkyCrew;
        if (handler === undefined) return jsonError({ error: "not found" }, 404, null);
        let segment: string;
        let body: JsonValue | undefined;
        try {
          segment = decodeURIComponent(walkyPane[1]!);
        } catch {
          return text("malformed URL", 400);
        }
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `checkFromLead` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await handler.fromLead(segment, body, from);
        return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json; charset=utf-8" } });
      }
      // A program's message to one of this machine's sessions, from the lead (M109 spec 04, client path version 2).
      // Only on the client path, so only from this machine's own lead (the router refuses any other caller
      // there), and only for a client that is no owner. The sender is built from the label the lead sent and
      // the lead's member id, never from the body: the body gives the message id, the session, the text and
      // the subject. The route runs inside the client's context, so the audit line names the lead and the client.
      const fromLead = await clientMessageFromLead(req, url.pathname, from, client, opts.clientSend);
      if (fromLead !== null) return fromLead;
      const routed = await serveSessionRoute(req, url, {
        resolve: async () => localRuntime(session, null),
        gate: (level) => {
          if (byLead) return null;
          const verdict = crewGate(level, cfg, device);
          return verdict.ok ? null : text(verdict.reason, 403);
        },
        device: () => device,
        audit: audit.scoped({ via: "crew", from }),
        via: "crew",
      });
      // Deliberately UNCODED. This is the crew link's own 404, answered to a LEAD and never to a
      // browser, and `/crew/v1/*` is a separately-versioned surface (CREW_PROTOCOL.md, ADR 0025) —
      // it keeps today's body in this release. Error codes are the phone's vocabulary, not the
      // crew's.
      return routed ?? jsonError({ error: "not found" }, 404, null);
      };
      return client === undefined ? run() : runAsClient({ ...client, namedBy: "lead" }, run);
    },
  });
  // Per-session background notifications live in each session's runtime (built by the factory in
  // index.ts, wired to its StateEngine transitions). The routes here only fan preference changes and
  // snooze-clears across every live session's coordinator.

  // Present ONLY on a peer that pins its lead; ASSIGNED below rather than conditionally spread, so
  // solo and lead keep the zero-tax shape — an absent key, not a disabled one.
  // `ca` is copied out of its readonly array because Bun's `TLSOptions` wants a mutable one.
  const listenerTls = opts.tls === undefined ? undefined : { ...opts.tls, ca: [...opts.tls.ca] };

  /**
   * The update status, with the peer LEGS of the run this lead is driving folded into its run record
   * (M16/04).
   *
   * One composer for both surfaces the phone reads — the snapshot's `update` and the card's own
   * `GET /api/update/check` — because the band reads the first and the Updates page reads the
   * second, and two compositions would be two objects that could disagree about the same run.
   *
   * It **dials nobody**: `updatePeers()` is a read of what the sweep banked, exactly as
   * `updateRows()` is. Absent legs are omitted rather than sent empty, so a solo install and a
   * bridge with no run in flight send precisely today's object.
   */
  function updateStatusWithPeers() {
    const status = withStagingTail(updateMonitor.status());
    const legs = opts.crewLead?.updatePeers() ?? [];
    if (legs.length === 0) return status;
    // §20's one clock (M20/01). Omitted while the run is still moving, so "absent" keeps meaning
    // "not settled" on a phone talking to a bridge that predates the field.
    const settledAt = opts.crewLead?.updateSettledAt() ?? null;
    const crewState = settledAt === null ? { peers: legs } : { peers: legs, settledAt };
    // A PEERS-ONLY RUN IS STILL A RUN (M20/09). "Retry crew update" never calls the updater on this
    // machine — it begins the turn queue and re-sweeps — so nothing is written to `update.json` and
    // `status.run` is null for the whole run. The old guard dropped the live legs on exactly that
    // path, and the phone then had no way to learn the run had started, let alone finished.
    //
    // The legs ride the RUN when there is one and the STATUS when there is not. Two positions, one
    // reader: `peerLegsOf` in `web/src/lib/update-ribbon.ts` is where both surfaces ask. Sending
    // them at the top level unconditionally would be a second copy of a field already shipped on
    // `run`, and a phone older than this change would then have two places to disagree about.
    //
    // AND WHERE THEY RIDE THE STATUS, THEY SAY WHERE THEY ARE GOING (M32). `peersTo` is the version
    // the run levels the members to. A peers-only run levels them to this lead's own version, which
    // is how the phone knows the lead is not part of the run and says so on its rows; a full run
    // begins its queue before its own record lands, and there the target is the release above
    // `current`. Additive and optional: absent from a bridge that predates it, and never on the run
    // record, whose own `to` already says it.
    const legsTo = opts.crewLead?.updateLegsTo() ?? null;
    const statusState = legsTo === null ? crewState : { ...crewState, peersTo: legsTo };
    if (status.run === undefined || status.run === null) return { ...status, ...statusState };
    // AND THEY RIDE THEIR OWN RUN, NEVER THE NEXT ONE. The legs outlive the run that made them, so
    // the outcome stays on the screen the operator confirmed on — which means a later run would
    // otherwise carry the previous run's peer rows, and its failures, as if they were its own.
    //
    // They are not DROPPED when they belong to a different run, they fall to the top level, which is
    // the position for legs this machine's record does not own. Dropping them was the first shape of
    // this guard and it re-opened spec 09 on the commonest path there is: a local update leaves a
    // `done` record behind, the operator then taps "Retry crew update", and that peers-only run has
    // a different run id and no record of its own. The legs would be discarded for the whole run and
    // the phone would learn nothing, which is the very bug this composer exists to fix.
    if (opts.crewLead?.updateLegsRun() !== status.run.runId) return { ...status, ...statusState };
    return { ...status, run: { ...status.run, ...crewState } };
  }

  /**
   * The staging progress file, folded into the run record it belongs to (M20/10).
   *
   * ONE OBJECT ON THE WIRE. The client is given no second channel to poll and no route to tail: a
   * second client-visible source about one run is a second thing that can disagree with the run
   * record, which is the fault the composer above was written to avoid. So the tail rides `logTail`,
   * the field the card already renders under "Log tail".
   *
   * Only while STAGING, and only when the run carries no tail of its own. A failure's tail is the
   * service log, which is the more useful document at that point and must not be overwritten by the
   * build output that preceded it.
   */
  function withStagingTail(status: UpdateStatus): UpdateStatus {
    const run = status.run;
    if (run === undefined || run.state !== "staging" || run.logTail !== undefined) return status;
    if (run.runId === undefined) return status;
    const tail = readStagingLog(cfg.stateDir, run.runId);
    return tail === null ? status : { ...status, run: { ...run, logTail: tail } };
  }

  // Cloudflare Access, verified rather than assumed (#341, ADR 0081). Null unless configured.
  const accessGate = createAccessGate(cfg);
  accessGate?.start();

  // Ten attempts per source address per minute on POST /api/pair, in memory (bridge/pair-limit.ts).
  const pairLimiter = createPairLimiter();

  // Requests a paired phone approves (ADR 0139), in memory: a restart drops them all. A crew member
  // serves no browser door, so it makes none. The sweep runs before every route and on a timer, so a
  // token nobody collected is revoked within its window plus one tick.
  const pairRequestDeps: PairRequestDeps = {
    book: new PairRequestBook(),
    pairing,
    // By the token's hash, never by label, and through the device list's own revoke effects.
    revoke: async (tokenHash) => {
      const label = pairing === undefined ? null : await pairing.revokeByTokenHash(tokenHash);
      if (label !== null) await deviceRevoked(label, undefined, "never-collected");
    },
    audit: (entry) => audit.record(entry),
    isPeer: crew.mode === "peer",
  };
  setInterval(() => void settlePairRequests(pairRequestDeps), 15_000).unref();
  // The kernel's peer address for a pairing request. Typed here, outside `fetch`, so the handlers that
  // read it do not make `server`'s type depend on itself.
  const peerAddress = (req: Request): string | undefined => server.requestIP(req)?.address;

  const server = Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    // Runtime cap on any request body — a chunked/lying client is cut off here even if its
    // Content-Length is absent or false. The upload handler still does its own precise check.
    maxRequestBodySize: requestBodyCap(cfg),
    // Above the page's own longest wait for an answer (MUTATION_TIMEOUT_MS, 20 s, web/src/lib/api.ts). Bun's
    // default of 10 s cut a slow send's connection while the send still ran, and the phone read a lost
    // connection where there was only a busy machine.
    idleTimeout: 30,
    // When TLS is present the handshake itself is the first factor: an unpinned or absent client
    // certificate never reaches `fetch` at all, so nothing below has to defend against it.
    tls: listenerTls,

    fetch: withHsts(withClientMark(pairingGate, async (req: Request) => {
      const url = new URL(req.url);
      // A mounted collie (`COLLIE_BASE_PATH`, ADR 0052) is normally reached through a proxy that
      // strips the mount before it forwards — `tailscale serve` does, `http.StripPrefix` on the
      // mount point. One that does not would otherwise be answered with the app shell for
      // `/collie/api/health`, so an inbound path that still carries the mount is read as if it had
      // been stripped. Before the crew surface and every gate, because all of them read the path.
      if (cfg.basePath !== "/") url.pathname = stripMount(url.pathname, cfg.basePath);
      const { pathname } = url;

      // The federated surface, before anything else. It answers only the prefix it owns and returns
      // null otherwise, so this is not a branch a browser request can take. Its admission is two
      // independent factors and shares nothing with `checkAccess()` below — a crew credential never
      // admits an `/api/*` request and a browser credential never admits a crew one
      // (CREW_PROTOCOL.md §6, ADR 0013).
      if (crewHandler) {
        const packed = await crewHandler(req, url);
        if (packed) return secure(packed);
      }

      // The peer-address check, and it sits HERE — after the federated surface, before the front
      // door — so that the exemption is granted by the surface that has its own admission rather
      // than by a path literal this file must never carry (solo-baseline.test.ts).
      //
      // Everything below trusts headers a client writes (`Tailscale-User-Login`,
      // COLLIE_DEVICE_HEADER, Origin/Host), which are only untamperable while the sole client is the
      // local front door. A crew request is not that, and does not need to be: it was already
      // admitted by pinned mutual TLS plus the crew secret and answered above (CREW_PROTOCOL.md §6,
      // ADR 0013). A crew path the handler DECLINED falls through to here and is refused like any
      // other remote caller. `COLLIE_ALLOW_NON_LOOPBACK_BIND=1` turns the check off wholesale, which
      // is what that flag has always meant.
      if (!cfg.allowNonLoopbackBind && !isLoopbackPeer(server.requestIP(req)?.address)) {
        return text("non-loopback peer rejected", 403);
      }

      // The Access gate: after the crew surface (its own admission) and the peer check, before the
      // deposed page and every route. `/api/health` and local callers are exempt inside it.
      if (accessGate) {
        const denied = await accessGate.admit(req, pathname);
        if (denied) return denied;
      }

      // A DEPOSED collie serves one page and fails its health check (§18.12). It sits AFTER the
      // federated surface on purpose: the machine that just deposed this one must still be able to
      // reach `/crew/v1/*` here — that is how it was told, and how it will be told again — while the
      // app, the PWA and `/api/*` are gone. Everything below this line is the front door, and a
      // deposed collie has none.
      const deposedAnswer = opts.deposed?.(req, url);
      if (deposedAnswer) return secure(deposedAnswer);

      // ── The health check (M15/04) ────────────────────────────────────────
      // `GET /api/health`: is this collie up, and WHICH BUILD is answering? The detached updater
      // polls it after a restart, and the version is the whole point — a service that came back on
      // the OLD code answers fine, and a gate that only asked "did it answer" would call that a
      // successful update.
      //
      // UNGATED, and deliberately the only `/api/*` route that is. The prober is a local process
      // holding no pairing credential and no device header — it is the updater, running as the same
      // user, before anybody has a browser open. What it discloses is the version, to a caller that
      // has already reached a loopback-bound listener behind the operator's own front door; the same
      // string is on every response as `X-Collie-Build`. It grants nothing, mutates nothing and
      // reads no session.
      //
      // It sits AFTER the deposed answer on purpose: a DEPOSED collie must FAIL this check
      // (`bridge/crew/deposed.ts`), and it does so by answering its one page here instead. That is
      // why a deposed peer can never be mistaken for a successful update.
      if (pathname === "/api/health") {
        if (req.method !== "GET" && req.method !== "HEAD") return text("method not allowed", 405);
        return json(healthBody(opts.version, crew.mode, opts.surfaceTotals?.() ?? null), req.headers.get("accept-encoding"));
      }

      // ── OAuth discovery: not here (M109) ─────────────────────────────────
      // An MCP client given no bearer probes `/.well-known/oauth-*` and parses the answer as JSON; the
      // app's shell would answer 200 HTML there. It sits after the peer check, the Access gate and the
      // deposed page above, and asks the Host and Origin check itself (a request that check refuses is not
      // answered here and carries on to the routes as before). Before the front gate and the routes, any
      // method; no route and no service-worker asset lives under that prefix.
      if (pathname.startsWith(OAUTH_DISCOVERY_PREFIX) && checkAccess(req, cfg, "read").ok) return oauthDiscoveryNotFound();

      // ── DENY BY DEFAULT (ADR 0086) ───────────────────────────────────────
      // One pairing check in front of every `/api/` route but `OPEN_API_ROUTES` (`/api/health`
      // above, `POST /api/pair` below), before any route is matched, so a route that forgets its own
      // `guard` call is still gated. The routes keep their own calls for their own levels.
      const frontDenied = apiFrontGate(req, pathname, cfg, pairingGate);
      if (frontDenied) return frontDenied;

      // A client token's request runs with its name in the async context, so every audit line it writes
      // names it (bridge/client-mark.ts). Attribution only: `apiFrontGate` above admitted it.
      // The owner's client (spec 04a) meets its write rules first: local only, the door's ids, a request id
      // on a start, a close and a stop, and no `run` or `signIn` (bridge/owner-client.ts).
      const client = clientOf(req, pairingGate);
      if (client === null) return routes(req, url);
      const run = () => routes(req, url);
      return runAsClient(clientRecordOf(client, req), () => (client.owner === true ? ownerWrites.handle(req, url, client.id, run) : run()));
    })),
  });

  // Every route after the front door's gates: the session parameter, the host selector, the routes,
  // the reserved `/auth/` path, the math packs and the static PWA. Moved out of the inline `fetch`
  // above with no change, and with its indentation kept, so the source tests that read it see the
  // same text: the gates it ran behind (the crew surface, the peer check, the Access gate, the
  // deposed page, the health route and `apiFrontGate`) still run first, in the `fetch`, and call this.
  const routes = async (req: Request, url: URL) => {
      const { pathname } = url;

      // Session-scoped routes accept an optional `?session=<name>`; absent → the primary session
      // (identical to pre-multi-session behaviour). The name is only ever a registry Map lookup — it
      // never builds a path. An unknown name is a 404. Global routes below ignore the param entirely.
      const sessionName = url.searchParams.get("session") ?? undefined;
      const unknownSession = () =>
        jsonError(
          apiError("session.unknown", { session: sessionName ?? "" }),
          404,
          req.headers.get("accept-encoding"),
        );

      // The host dimension of the `(host, session, paneId)` address (§4), read exactly where the
      // session name is and by the same rule: a client-supplied value that is ONLY ever a registry
      // key. Parsed only when this collie has a trust store — the same predicate the crew surface
      // mounts on — so a solo instance never applies the grammar to a URL and `?h=` stays a
      // parameter that provably does not exist there (§11).
      const host = crewHandler ? selectHostFrom(url) : LOCAL_HOST;
      // A program's message and ask routes read `?host=` even with no crew: a host other than this machine
      // is then refused there (`send.no_crew`, `ask.no_host`), never silently served from this machine.
      const clientHost = crewHandler ? host : selectHostFrom(url);

      /**
       * The watch identity behind `(host, session, paneId)`, or the reason there is none.
       *
       * THE BRIDGE IS THE ONLY PARTY THAT CAN DO THIS, which is the whole reason the routes speak an
       * address rather than a key: a phone can only ever name `(host, session, paneId)`, and the ref a
       * watch is keyed by is server-side only (`bridge/types.ts` § agentSession).
       *
       * It resolves WITHOUT FORWARDING. A peer's pane is read out of the body the lead's own sweep
       * last parsed (`CrewLead.contributions`), exactly as `bridge/crew/notify.ts` reads it, because
       * the preference belongs on the machine holding the subscription and a forward would store it on
       * the machine that cannot send.
       */
      const watchTargetFor = (
        paneId: string,
        selector: HostSelector,
        session: string | undefined,
      ): { pane: CacheWarnPane; error?: undefined } | { pane?: undefined; error: ErrorCode } => {
        if (selector.kind === "member") {
          const body = crewLead?.contributions().find((c) => c.state.memberId === selector.id)?.body;
          const wire = body?.agents.find((p) => p.paneId === paneId);
          if (wire === undefined) return { error: "cache.pane_unknown" };
          // A peer's pane carries no ref, so `hasSession` is what "names a session" means here — the
          // same flag the History affordance is gated on.
          if (wire.hasSession !== true) return { error: "cache.no_session" };
          const pane = peerWatchPane(wire, selector.id);
          return pane === undefined ? { error: "cache.no_session" } : { pane };
        }
        if (selector.kind !== "local") return { error: "cache.pane_unknown" };
        const rt = registry.get(session);
        if (!rt) return { error: "cache.pane_unknown" };
        const view = rt.engine.current().agents.find((p) => p.paneId === paneId);
        if (view === undefined) return { error: "cache.pane_unknown" };
        // The session is omitted for the primary, the omitted-not-null rule the push payload follows —
        // and it is read off the REGISTRY rather than off the query, so one pane has one key however
        // the caller spelled its address.
        const pane = localWatchPane(view, rt.isPrimary ? undefined : rt.name, (key) => cache?.get(key));
        return pane === undefined ? { error: "cache.no_session" } : { pane };
      };

      /**
       * The `(host, session)` target of a session-scoped route, or the Response refusing it.
       *
       * An unknown host is a 404, mirroring `unknownSession()` exactly (§4) — and so is an
       * ill-formed one, which is the shape a probe takes (a path, a URL, an IP). A *known* peer is
       * FORWARDED, and the peer's own answer is what comes back (§5, §9.1): the load-bearing part is
       * that it is never silently served from the LEAD's registry, because pane ids collide across
       * machines and `?h=laptop` + `w1:p1` must never type into the desk's `w1:p1`.
       *
       * The forward is the only asynchrony this adds, and it is why `target()` is async: a local
       * request does not await a thing it did not do — `registry.get` is still one Map lookup.
       */
      const target = async (merge?: LeadMerge, write?: LeadWrite): Promise<SessionRuntime | Response> => {
        if (host.kind !== "local") {
          const resolved = crewLead?.resolve(host, sessionName);
          if (resolved === undefined) {
            return jsonError(
              apiError("host.unknown", { host: host.kind === "member" ? host.id : host.raw }),
              404,
              req.headers.get("accept-encoding"),
            );
          }
          if (resolved.kind === "peer") {
            // An input forwarded to a member makes the member's engine hot there, and the LEAD's
            // too: the lead sees the member's panes only through its sweep, which rides this
            // engine's tick (CREW_PROTOCOL.md §10.1), so a cold lead would show the member's answer
            // up to one idle interval late. A topology write is the same case (§ isTopologyWrite).
            // An ask answer is an input too: the hold it ends must leave the phone on the next sweep.
            const input = isPaneInput(pathname, req.method) || isTopologyWrite(pathname, req.method) || (ASK_ROUTE.test(pathname) && req.method === "POST");
            // A merged read (ADR 0127) asks with the route's own query and no phone headers, so the
            // member's answer comes back as plain bytes the lead can read.
            const askUrl = merge === undefined ? url : await merge.ask(url);
            // A launch of a lead row carries the row (ADR 0127 point 3): only here, on a forward. The
            // forward marks it `X-Collie-Lead-Row` only when the carry itself set the row.
            const carried = write === undefined ? { request: req, leadRow: false } : await write.request(req);
            // A merged ask is a new request; it keeps the phone's signal, so a phone that goes away aborts it.
            const askReq = merge === undefined ? carried.request : mergeAskRequest(askUrl, req);
            // The lead's own record of the forward (§12): one line, the same `action` the peer will
            // write, plus the target host — two independent logs of one event, neither depending on
            // the other machine's disk.
            const forwarded = secure(
              await crewLead!.forward(askReq, askUrl, resolved, {
                device: whois(req).device,
                leadRow: carried.leadRow,
                // A client token's request (M109 spec 04b): the rights table admitted it, so a write takes the
                // client path, with the client named as this lead names it.
                client: clientNow(),
                // A member's text is masked here too, by the lead's own switch, so a member one
                // release behind cannot send a key to the phone in clear (CREW_PROTOCOL.md §9.1).
                mask: cfg.redact ? maskForwardedAnswer : undefined,
                audit: (entry) => {
                  // Assigned, never conditionally spread: an entry without a pane or session must
                  // carry NO such key rather than record it as `undefined`.
                  const row: AuditEntry = {
                    action: entry.action,
                    host: entry.host,
                    device: whois(req).device,
                    detail: forwardAuditDetail(entry),
                  };
                  if (entry.paneId !== undefined) row.paneId = entry.paneId;
                  if (entry.session !== undefined) row.session = entry.session;
                  audit.record(row);
                },
              }),
            );
            if (merge !== undefined) return merge.answer(forwarded);
            // The PRIMARY engine, because that is the one whose tick the sweep rides (index.ts).
            const own = registry.get()?.engine;
            return input && own !== undefined ? afterPaneInput(own, forwarded) : forwarded;
          }
          return resolved.runtime;
        }
        return localRuntime(sessionName, req.headers.get("accept-encoding"));
      };

      // ── The events (M109 spec 02) ────────────────────────────────────────
      // A thin HTTP face of the operation table's `events` row: the cursor, the shapes and the wait are the
      // socket's own (bridge/api/http-events.ts). Level `see` for a client token; a paired device reads it
      // through the read gate, and the local key is refused before it gets here (it is not a LOCAL_KEY_ROUTE).
      // Events are per machine in this build: it never forwards, and `?host=` is refused.
      if (pathname === "/api/events" && req.method === "GET") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        if (eventsRow === undefined) return text("events unavailable", 503);
        const client = clientOf(req, pairingGate);
        const key = client !== null ? `token:${client.id}` : `device:${whois(req).device ?? "unknown"}`;
        const answer = await answerEvents(eventsRow, eventWaits, {
          url,
          signal: req.signal,
          key,
          stillValid: () => (client === null ? true : clientOf(req, pairingGate)?.id === client.id),
        });
        if (answer.status === 200) return json(answer.body, req.headers.get("accept-encoding"));
        const refusal = text(answer.text, answer.status);
        if (answer.retryAfterSeconds !== undefined) refusal.headers.set("retry-after", String(answer.retryAfterSeconds));
        return refusal;
      }

      // ── The MCP endpoint (M109 spec 03) ──────────────────────────────────
      // A face of the rights table for a client token (bridge/api/mcp.ts): `apiFrontGate` admitted it at
      // level `see` and refused a device and the local key; each tool checks the level again. Per machine.
      if (pathname === MCP_PATH) {
        if (req.method !== "POST") {
          const refusal = text("method not allowed: the MCP endpoint takes POST only", 405);
          refusal.headers.set("allow", "POST");
          return refusal;
        }
        if (url.searchParams.has("host")) return text("the MCP endpoint is per machine in this build: ?host= is not supported", 400);
        const client = clientOf(req, pairingGate);
        if (client === null) return text("this endpoint is for client tokens", 403);
        if (mcpWorld === undefined) return text("mcp unavailable", 503);
        const declared = Number(req.headers.get("content-length") ?? "0");
        if (Number.isFinite(declared) && declared > MCP_BODY_MAX) return text("request too large", 413);
        const raw = await req.arrayBuffer();
        if (raw.byteLength > MCP_BODY_MAX) return text("request too large", 413);
        const record = clientRecordOf(client, req);
        const answer = await answerMcp(
          { headers: req.headers, body: new TextDecoder().decode(raw), signal: req.signal },
          { level: client.level },
          {
            version: opts.version,
            mcp: mcpWorld(client, () => clientOf(req, pairingGate)?.id === client.id),
            withClaims: (claims, work) => (claims === undefined ? work() : runAsClient({ name: record.name, id: record.id, claims }, work)),
          },
        );
        if (answer.body === null) return secure(new Response(null, { status: answer.status }));
        return secure(new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
      }

      // ── A program's message and its mailbox (M109 spec 04) ───────────────
      // Only a client token at level `send` (both gates read the rights table's `send` rows); a paired device,
      // the owner's client and the local key are refused. The work is bridge/walky/client-send.ts.
      const clientMessage = req.method === "POST" ? CLIENT_MESSAGE_ROUTE.exec(pathname) : null;
      if (clientMessage !== null || (pathname === "/api/client/inbox" && req.method === "GET")) {
        const denied = guard(req, cfg, clientMessage !== null ? "write" : "read", pairingGate);
        if (denied) return denied;
        const client = clientOf(req, pairingGate);
        if (client === null || client.owner === true || !holds(client.level, "send")) return text("this route is for a client token at level send", 403);
        if (opts.clientSend === undefined) return text("a program's messages are unavailable on this bridge", 503);
        // No crew here: a host other than this machine is refused before the body is read or an id is kept.
        if (clientMessage !== null && !crewHandler && clientHost.kind !== "local") return clientAnswerResponse(clientRefusal("send.no_crew"));
        const answer =
          clientMessage !== null
            ? await clientMessageOf(req, client, clientMessage[1] ?? "", clientHost, opts.clientSend)
            : await opts.clientSend.inbox({
                client,
                after: url.searchParams.get("after"),
                wait: url.searchParams.get("wait"),
                limit: url.searchParams.get("limit"),
                signal: req.signal,
                claimWait: () => eventWaits.claim(`token:${client.id}`),
              });
        return clientAnswerResponse(answer);
      }

      // ── A program's ask on the person's phone (M109 spec 04, build 2) ────
      // Only a client token at level `send`, as above. It reaches no pane and types nothing; the person's answer
      // comes back as data. No route here answers: every answer route stays a paired device's.
      const clientAskId = CLIENT_ASK_ROUTE.exec(pathname);
      if ((pathname === "/api/client/ask" && req.method === "POST") || (clientAskId !== null && (req.method === "GET" || req.method === "DELETE"))) {
        const denied = guard(req, cfg, req.method === "GET" ? "read" : "write", pairingGate);
        if (denied) return denied;
        const client = clientOf(req, pairingGate);
        if (client === null || client.owner === true || !holds(client.level, "send")) return text("this route is for a client token at level send", 403);
        if (opts.clientAsks === undefined) return text("a program's asks are unavailable on this bridge", 503);
        if (clientHost.kind !== "local") return clientAnswerResponse(askRefusal("ask.no_host"));
        const who = { id: client.id, name: client.name };
        if (clientAskId === null) return clientAnswerResponse(await clientAskOf(req, who, opts.clientAsks));
        const id = clientAskId[1] ?? "";
        if (req.method === "DELETE") return clientAnswerResponse(opts.clientAsks.withdraw({ client: who, id }));
        return clientAnswerResponse(await opts.clientAsks.status({ client: who, id, wait: url.searchParams.get("wait"), signal: req.signal, claimWait: () => eventWaits.claim(`token:${client.id}`) }));
      }

      // ── A program's start and stop (M109 spec 05, build 1, experimental) ─
      // Only a client token at level `control` (both gates read the rights table's `control` rows); a paired
      // device, the owner's client and the local key are refused. This machine only: `?host=` is refused, and so
      // is any other query. The work is bridge/client-control.ts.
      const clientStop = req.method === "POST" ? CLIENT_STOP_ROUTE.exec(pathname) : null;
      const clientStart = pathname === "/api/client/session" && req.method === "POST";
      const clientRows = pathname === "/api/client/launchers" && req.method === "GET";
      if (clientStop !== null || clientStart || clientRows) {
        const denied = guard(req, cfg, clientRows ? "read" : "write", pairingGate);
        if (denied) return denied;
        const client = clientOf(req, pairingGate);
        if (client === null || client.owner === true || !holds(client.level, "control")) return text("this route is for a client token at level control", 403);
        if (clientControl === undefined) return text("starting and stopping a session is unavailable on this bridge", 503);
        if (url.searchParams.has(HOST_PARAM)) return controlResponse(controlRefusal("control.no_host"));
        if ([...url.searchParams.keys()].length > 0) return controlResponse(controlRefusal("control.bad_query"));
        const who: ControllingClient = { id: client.id, name: client.name };
        if (clientRows) return controlResponse(await clientControl.launchers());
        if (clientStart) return controlResponse(await clientStartOf(req, who, clientControl));
        let session: string;
        try {
          session = decodeURIComponent(clientStop?.[1] ?? "");
        } catch {
          return controlResponse(controlRefusal("control.not_found"));
        }
        return controlResponse(await clientControl.stop({ client: who, session }));
      }

      // ── Live state (polled by the client) ────────────────────────────────
      if (pathname === "/api/snapshot") {
        // Through `guard` like every other read since reads need the pairing token (ADR 0086). It
        // was a bare `checkAccess` while reads were open, and a bare one here would be the one read
        // an unpaired browser could still make.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const device = whois(req);
        // A BROWSER poll is a phone looking; the lead's own sweep of a peer is not, which is why
        // this stamp sits here rather than inside `localSnapshot` (that closure also serves
        // `/crew/v1/snapshot`, and a lead sweeps on its own clock whether or not anybody is reading
        // it — stamping there would pin every peer at `watched` for the life of the crew).
        registry.get(sessionName)?.engine.noteAttention();
        // The same fact, per device, for push: a device whose page polls is looking (bridge/push.ts,
        // rule 1). By pairing label only, so the host's CLI and an unpaired caller stamp nothing.
        const poller = pairedLabel(req, pairingGate);
        if (poller !== null) push.notePoll(poller);
        // And for the tricks runner (M94): timers run only while a paired phone has looked lately.
        if (poller !== null) opts.tricks?.noteWatched();
        // `?sessions=all` WIDENS the pane lists to every session on ONE machine (see localSnapshot).
        // One exact spelling and nothing else is accepted: the parameter is a switch, not a list, and
        // a typo must read as "no" rather than as some third behaviour. It does NOT replace
        // `?session=` — the named session still decides `bridge`, `workspaces`, `tabs` and the 404
        // below, so a widened view of an unknown session is still an unknown session.
        //
        // WHICH MACHINE is the other half, and the two compose (M22/06). `?host=` was resolved above
        // for every session-scoped route; this route is the one that answers from the lead's own
        // registry plus its CACHE of every member, so it never forwards and it reads the host here
        // rather than through the gate. No host, or the lead, and the view lands on this collie's own
        // registry exactly as it always has — which is the only body a solo install can get, because
        // it cannot emit the parameter at all (§11). A member, and the view lands on that member's
        // cached body at the merge instead, where `narrowPeerBody` applies it.
        const plan = snapshotPlan(host.kind === "member" ? host.id : null, selectView(url));
        const body = localSnapshot(plan.local.session, device.enforced ? device : null, plan.local.widen);
        if (!body) return unknownSession();
        // The ONE place the lead re-serialises (§9.2). With no crew this is the identity function's
        // absence: `body` goes out as assembled, same keys, same order, same bytes, same ETag.
        // The merged body's ETag is then the lead's own assertion about its own merged view — a
        // peer's ETag is never recomputed here, because no peer body is re-hashed on this path.
        // Tag every snapshot poll with the on-disk build id so an open client notices a live rebuild
        // between polls — the no-service-worker self-update path (web/src/lib/self-update.ts).
        // A member's panes arrive as the member sent them, and one release behind it sent each
        // program-set title in clear, so the lead masks the merged titles by its own switch. Its own
        // titles are already masked, and the mask leaves a masked title as it is.
        // The merge does not carry a member's `hillRev` yet: the hill is not merged across the crew (M96),
        // and a member refuses posts (`not_on_lead`). The revision below is this bridge's own store.
        // The raw relation claims ride the crew wire only (ADR 0204): stripped here, after the merge resolved them.
        const merged = withoutRelationClaims(crewLead ? crewLead.merge(body, plan) : body);
        const out = crewLead && cfg.redact ? maskSnapshotTitles(merged) : merged;
        // The bridge's own local key gets the CLI's fields and no screen or message text (bridge/local-key.ts).
        if (isLocalRequest(req, pairingGate) || clientLocalView(req, pathname, pairingGate)) {
          return withBuildHeader(json(localSnapshotView(parseJsonObject(JSON.stringify(out)) ?? {}), req.headers.get("accept-encoding")), await buildId());
        }
        // The pane fields no client reads at any level (bridge/api/pane-reach.ts, ADR 0206) go out only to a request
        // that is POSITIVELY a paired device: the label the pairing gate names for its token (`pairedLabel`, the
        // same function the device-level routes credit by). Every other caller, a client token at `read` or above,
        // the local door, a caller nobody can name, gets the body less those fields.
        // The agent views' revision rides beside the hill's (or its off switch), this bridge's own, lead-local as the hill.
        const full = withTrickViewsRev(withHill(out, hill), views?.rev());
        const deviceOnly = pairedLabel(req, pairingGate) !== null;
        const shown = deviceOnly ? full : clientSnapshotBody(parseJsonObject(JSON.stringify(full)) ?? {});
        return withBuildHeader(json(shown, req.headers.get("accept-encoding")), await buildId());
      }

      // ── Surface shadow mode's debug route (M56 spec 04) ──────────────────
      // `GET /api/surface?pane=<id>` answers one pane's Surface with its harness's counters, and with
      // no `pane` every pane and every counter, for the session `?session=` names. Gated like every
      // read. With the mode off the route is not there: a 404 that says why.
      if (pathname === "/api/surface" && req.method === "GET") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // This collie's own sessions only, like `/api/config`: the shadow is a local debugging aid and
        // has no `?host=` branch to fall through.
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        return surfaceRoute(rt.surface, url.searchParams.get("pane"), cfg.redact, req.headers.get("accept-encoding"));
      }

      // ── Collie tricks (M94 slice 01) ───────────────────────────────────────
      // The parts and the list since a rev, and a tap. Both are this bridge's own, gated like the
      // snapshot (a tap as a write, since it runs the program), and both answer 404 without a runner.
      // `?host=` plays no part: the trick's host is in the tap's path, and a foreign one is 404 until
      // the crew merge (a later slice).
      if (pathname === "/api/tricks" && req.method === "GET") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.reply, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        if (pairedLabel(req, pairingGate) !== null) tricks.noteWatched();
        // The runner's PATH is for `collie doctor` and `collie trick list` only: the host's own CLI, never a phone.
        const forCli = isLocalRequest(req, pairingGate);
        const reply = await tricks.reply(parseSince(url.searchParams.get("since")), { bound: asksBound(url.searchParams), forCli });
        // The local key gets each trick's row and the PATH, and no part, About or rule (bridge/local-key.ts).
        if (forCli) return json(localTricksView(parseJsonObject(JSON.stringify(reply)) ?? {}), req.headers.get("accept-encoding"));
        // A client token, at every level, gets the same rows without the error line, which is program text.
        if (clientLocalView(req, pathname, pairingGate)) return json(clientTricksView(parseJsonObject(JSON.stringify(reply)) ?? {}), req.headers.get("accept-encoding"));
        return json(reply, req.headers.get("accept-encoding"));
      }
      // A client's read of the parts (bridge/tricks/read.ts): a token at `read` and above (the rights table), a
      // paired device too. This machine's only: `?host=` is refused, never forwarded. No refusal names a trick,
      // a part or the token, and the one log line (a failed read) names none. A look counts only when the client says so.
      if (pathname === TRICKS_PARTS_ROUTE && req.method === "GET") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.clientRead, pairingGate);
        if (denied) return denied;
        const parsed = parseTrickReadQuery(url.searchParams);
        if (!parsed.ok) return trickReadRefusal(parsed.refusal.code, parsed.refusal.code === "trick.bad_query" ? parsed.refusal.field : undefined);
        const read = clientTricksRead(opts.tricks);
        if (read === undefined) return trickReadRefusal("trick.unavailable");
        let answer: ReturnType<typeof trickReadAnswer>;
        try {
          answer = trickReadAnswer(await read(), parsed.query, Date.now());
        } catch {
          // A read or a copy that failed is a 500 with its code, never an `ok` answer of nothing. The line
          // names no trick, part or token.
          console.warn("[tricks] a client's tricks read failed");
          return trickReadRefusal("trick.read_failed");
        }
        // A look only for a read that came back whole: a failed read counts none.
        if (parsed.query.looks) opts.tricks?.noteWatched();
        return json(answer, req.headers.get("accept-encoding"));
      }
      // The official list: the read is gated like the list, the add and the update like the switch,
      // since they bring code onto the machine. Only a paired phone with the write right gets past the
      // write gate; the host's own read credential and a request with no token do not.
      if (pathname === "/api/tricks/official" && req.method === "GET") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.official, pairingGate);
        if (denied) return denied;
        const official = opts.officialTricks;
        if (official === undefined) return jsonError({ error: "not found" }, 404, null);
        return json(await official.reply(), req.headers.get("accept-encoding"));
      }
      const tricksOfficial = TRICKS_OFFICIAL_ROUTE.exec(pathname);
      if (tricksOfficial !== null && req.method === "POST") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.officialAdd, pairingGate);
        if (denied) return denied;
        const official = opts.officialTricks;
        if (official === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `tricksOfficialRoute` takes `{}` only.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await tricksOfficialRoute(official, tricksOfficial, body);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      // A repository's index: both verbs make the bridge fetch from a host the person pasted, so both are gated
      // like the official add. The host rule, the request id and the receipt are repo-index.ts's.
      const tricksRepo = TRICKS_REPO_ROUTE.exec(pathname);
      if (tricksRepo !== null && req.method === "POST") {
        const denied = guard(req, cfg, tricksRepo[1] === "add" ? TRICKS_ROUTE_RIGHTS.repoAdd : TRICKS_ROUTE_RIGHTS.repoList, pairingGate);
        if (denied) return denied;
        const repo = opts.repoTricks;
        if (repo === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; repo-index.ts checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = tricksRepo[1] === "add" ? await repo.add(body) : await repo.list(body);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      const tricksTap = TRICKS_TAP_ROUTE.exec(pathname);
      if (tricksTap !== null && req.method === "POST") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.tap, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseTapRequest` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await tricksTapRoute(tricks, tricksTap, body, url.searchParams);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      // The switch for tricks as a whole: read by any paired device, moved with the write right, as the Hill's
      // switch and a trick's own switch are, because it decides whether any trick's program runs. The value
      // also rides on the snapshot as `tricksOff`, which is what the phone draws from.
      if (pathname === TRICKS_FEATURE_ROUTE && (req.method === "GET" || req.method === "POST")) {
        const denied = guard(req, cfg, req.method === "GET" ? TRICKS_ROUTE_RIGHTS.reply : TRICKS_ROUTE_RIGHTS.feature, pairingGate);
        if (denied) return denied;
        // This machine's switch only, as the Hill's: a `?h=<member>` would read as if it moved the member's.
        if (host.kind === "member") return text(TRICKS_SWITCH_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        if (req.method === "POST") {
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction; `tricksFeatureRoute` checks the one field.
            body = (await req.json()) as JsonValue;
          } catch {
            body = undefined;
          }
        }
        return tricksFeatureRoute(opts.tricks, req.method === "POST" ? { body } : null, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      const tricksSwitch = TRICKS_SWITCH_ROUTE.exec(pathname);
      if (tricksSwitch !== null && req.method === "POST") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.switch, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `tricksSwitchRoute` checks the shape.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await tricksSwitchRoute(tricks, tricksSwitch, body);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      const tricksVersion = TRICKS_AUTO_ROUTE.exec(pathname) ?? TRICKS_UNDO_ROUTE.exec(pathname);
      if (tricksVersion !== null && req.method === "POST") {
        const auto = pathname.endsWith("/auto");
        const denied = guard(req, cfg, auto ? TRICKS_ROUTE_RIGHTS.auto : TRICKS_ROUTE_RIGHTS.undo, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; the route reads every field it takes.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = auto ? await tricksAutoRoute(tricks, tricksVersion, body) : await tricksUndoRoute(tricks, tricksVersion, body);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      const tricksCode = TRICKS_CODE_ROUTE.exec(pathname);
      if (tricksCode !== null && req.method === "GET") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.code, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        const answer = await tricksCodeRoute(tricks, tricksCode, url.searchParams);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      const tricksValue = TRICKS_VALUE_ROUTE.exec(pathname);
      if (tricksValue !== null && req.method === "POST") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.value, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `tricksValueRoute` checks the shape.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await tricksValueRoute(tricks, tricksValue, body);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      // Removing a trick (ADR 0168): the write right, a request id, a receipt on disk, POST only. This machine's own,
      // as the other trick writes: a `?h=<member>` would read as if it removed the member's trick.
      const tricksRemove = TRICKS_REMOVE_ROUTE.exec(pathname);
      if (tricksRemove !== null && req.method === "POST") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.remove, pairingGate);
        if (denied) return denied;
        if (host.kind === "member") return text(TRICKS_REMOVE_LOCAL_TEXT, 400);
        const tricks = opts.tricks;
        if (tricks === undefined) return jsonError({ error: "not found" }, 404, null);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `tricksRemoveRoute` checks the shape.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const answer = await tricksRemoveRoute(tricks, tricksRemove, body, whois(req).device);
        return json(answer.body, req.headers.get("accept-encoding"), answer.status);
      }
      const tricksMedia = TRICKS_MEDIA_ROUTE.exec(pathname);
      if (tricksMedia !== null && req.method === "GET") {
        const denied = guard(req, cfg, TRICKS_ROUTE_RIGHTS.media, pairingGate);
        if (denied) return denied;
        const tricks = opts.tricks;
        if (tricks === undefined) return text(HILL_MEDIA_MISSING, 404);
        const file = await tricksMediaRoute(tricks, tricksMedia);
        if (file === null) return text(HILL_MEDIA_MISSING, 404);
        // The hill image's headers: no-store, a sandboxed CSP and inline, beside `secure`'s nosniff.
        return secure(new Response(file.bytes, { headers: { "content-type": file.mime, ...HILL_MEDIA_HEADERS } }));
      }

      // ── Session-scoped routes: the pane family, tabs, workspaces ─────────
      // The block itself lives above, shared with the crew surface (§5). What a browser supplies is
      // its own gate (`guard`), its own device attribution, this collie's audit log, and the host
      // gate — which is the one thing a crew caller never has, because a peer has no peers (§4).
      //
      // ── ONE GATE EXPRESSION, SHARED BY NAME ──────────────────────────────
      // `browserGate` is the browser's whole authorisation story: `checkAccess` (host allowlist,
      // same-origin, Tailscale identity) plus, for a write, the device header AND the pairing
      // credential. Typing into a pane goes through it, and so does `POST /api/update` below — the
      // SAME closure, passed to both, never a second call that agrees today. Two authorisation
      // checks meant to be identical drift the moment one of them is edited, so there is only one
      // (spec M15/05; `server.test.ts` → "same device auth as pane input").
      const browserGate = (level: GateLevel): Response | null => guard(req, cfg, level, pairingGate);
      // The crew's forget is never a browser route, on this machine or forwarded to a member.
      if (pathname === FORGET_DEVICE_PATH) {
        const denied = browserGate("read");
        if (denied) return denied;
        return text("not found", 404);
      }
      // ── The Send Protocol (M56 spec 05) ──────────────────────────────────
      // `POST /api/send?session=<name>`: one request id minted by the phone, one lock per pane, one
      // receipt. Write-gated through the same closure a reply rides. This collie's own sessions only:
      // the phone uses it on a local pane and keeps the old reply route on a member's.
      if (pathname === "/api/send" && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text("the send protocol does not cross a crew link yet", 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseSendRequest` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const addressOf = (paneId: string): string | null => {
          const pane = walky?.paneAt(rt.name, paneId) ?? null;
          return walky !== undefined && pane !== null && pane.agent ? walky.addressOf(pane.paneId, pane.instance) : null;
        };
        // The Hill's quiet mark (1.29.0): a send that reached an agent's pane marks the open Decisions it
        // posted. The same person turn ends a view's screen on a harness that reports no conversation.
        const spoke = (paneId: string, started: boolean) => {
          const address = addressOf(paneId);
          if (address === null) return;
          hill?.noteSpoke(address, undefined, started);
          views?.notePersonTurn(address);
        };
        // A send from an agent view (SECURITY rule 3): only a paired device's own token with write access.
        const viewAsked = readViewSendField(asJsonRecord(body)?.view ?? undefined) !== undefined;
        const viewDenied = viewAsked ? viewWriteGate(req, pairingGate) : null;
        if (viewDenied) return viewDenied;
        const view = viewAsked && views !== undefined ? { service: views, addressOf } : undefined;
        return sendRoute(rt, body, { audit, device: whois(req).device, redact: cfg.redact, acceptEncoding: req.headers.get("accept-encoding"), spoke, view });
      }
      // `DELETE /api/send/<id>?session=<name>&pane=<id>` (M56 spec 15): the Cancel on a queued row. A held
      // request ends `cancelled`, an ended row is dismissed, one going out now is refused `busy`.
      // Write-gated like a send; this collie's own sessions only.
      if (pathname.startsWith("/api/send/") && pathname !== "/api/send/receipts" && req.method === "DELETE") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text("the send protocol does not cross a crew link yet", 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        const requestId = decodeURIComponent(pathname.slice("/api/send/".length));
        return heldCancelRoute(rt, requestId, url.searchParams.get("pane"), { audit, device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // The session page's list of recent sends for one pane (M56 spec 09): outcome, reason, time, keys
      // by name and gaps, read from the receipts, and of the text only the line Sent would keep
      // (surface/requests.ts). Never a row of the screen.
      if (pathname === "/api/send/receipts" && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text("the send protocol does not cross a crew link yet", 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        return sendReceiptsRoute(rt, url.searchParams.get("pane"), req.headers.get("accept-encoding"));
      }
      // The composer diagnostic: a phone whose reply box sits below its screen sends the heights it measured,
      // once. Numbers, booleans and three small enums, a fixed key set (bridge/diag-composer.ts), kept in
      // `<stateDir>/diag-composer.jsonl` for a person on this host to read. Read-gated like the notification
      // preferences: a paired device, with or without the write right, because a read-only phone shows the same
      // fault. This machine's file only, never forwarded, nothing leaves the host.
      if (pathname === "/api/diag/composer" && req.method === "POST") {
        const denied = browserGate("read");
        if (denied) return denied;
        const raw = await req.text().catch(() => "");
        if (raw.length > DIAG_COMPOSER_BODY_MAX) return text("bad composer record", 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `JSON.parse` output IS a JsonValue by construction; `parseComposerDiag` checks every key and value.
          body = JSON.parse(raw) as JsonValue;
        } catch {
          body = undefined;
        }
        const diag = parseComposerDiag(body);
        if (diag === null) return text("bad composer record", 400);
        if ((await composerDiag.record(diag, pairedLabel(req, pairingGate))) === "unwritable") return text("could not keep the record", 500);
        return secure(new Response(null, { status: 204 }));
      }
      // The push picture trace (bridge/diag-push-picture.ts): why a phone's last push about a pane came with or
      // without its project picture, and the builds of its worker and page. A verdict from a fixed list, a
      // machine kind and two build ids; read-gated like the composer diagnostic; one log line, rate-limited,
      // nothing kept. This machine only: `bridge/crew/forward.ts` names no `/api/diag/` route.
      if (pathname === "/api/diag/push-picture" && req.method === "POST") {
        const denied = browserGate("read");
        if (denied) return denied;
        const raw = await req.text().catch(() => "");
        if (raw.length > DIAG_PUSH_PICTURE_BODY_MAX) return text("bad push picture record", 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `JSON.parse` output IS a JsonValue by construction; `parsePushPictureDiag` checks every key and value.
          body = JSON.parse(raw) as JsonValue;
        } catch {
          body = undefined;
        }
        const report = parsePushPictureDiag(body);
        if (report === null) return text("bad push picture record", 400);
        const device = pairedLabel(req, pairingGate);
        if (pushPictureDiag.allow(device ?? "", Date.now())) console.log(pushPictureDiagLine(report, device));
        return secure(new Response(null, { status: 204 }));
      }
      // Report a problem (ADR 0123): the setup block and, on `screen=1`, the pane's last rows, always
      // masked. A read for a paired device only, since the screen goes to a public issue if the person
      // sends it. This collie's own panes only: a crew member's pane is the next slice.
      if (pathname === "/api/report/context" && req.method === "GET") {
        const denied = browserGate("device-read");
        if (denied) return denied;
        if (host.kind === "member") return text("a report reads this machine's panes only for now", 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        const machine: ReportMachine = {
          collie: opts.version,
          line: opts.updateLine?.read().line ?? null,
          os: HOST.platform,
          arch: process.arch,
          sendHealth: opts.sendHealth,
        };
        const silhouette = url.searchParams.get("shape") === "1" ? { requests: url.searchParams.getAll("request") } : undefined;
        return reportContextRoute(rt, url.searchParams.get("pane"), url.searchParams.get("screen") === "1", machine, req.headers.get("accept-encoding"), silhouette);
      }
      // ── Walky talky (M62) ────────────────────────────────────────────────
      // A message from the phone is an operator's, under the paired device's label, and a write under
      // the same gate a reply rides: it carries no `?host=`, because the address names the machine and
      // the crew seam routes it (bridge/walky/deliver.ts `routeRemote`). `who` and a pane's list are
      // reads. `who` lists the whole crew from the lead already, so its `?host=` answers 400; a pane's
      // list with `?host=` is forwarded to the member that owns the pane (§21, added 2026-10-18).
      if (pathname === "/api/walky" && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parsePhoneSend` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return walkyPostRoute(walky, body, { audit, device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // ── The hill (M96) ───────────────────────────────────────────────────
      // The decisions agents posted on this bridge (a read), and the phone's answer to one: a write under
      // the same gate and the same device label as `POST /api/walky`, because the answer is typed as an
      // operator walky message. This machine only: the hill is not merged across the crew yet.
      if (pathname === "/api/hill" && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        return hillListRoute(hill, url.searchParams.get("since"), req.headers.get("accept-encoding"));
      }
      // The Hill's switch: read by any paired device, moved with the write right, as a trick's switch is,
      // because off refuses every agent's post on this machine. The value also rides on the snapshot as
      // `hillOff`, which is what the phone draws from; this route is the write and a plain read.
      if (pathname === "/api/hill/switch" && (req.method === "GET" || req.method === "POST")) {
        const denied = browserGate(req.method === "GET" ? "read" : "write");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        if (req.method === "POST") {
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction; `hillSwitchRoute` checks the one field.
            body = (await req.json()) as JsonValue;
          } catch {
            body = undefined;
          }
        }
        return hillSwitchRoute(hill, req.method === "POST" ? { body } : null, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // The crew state (1.29.0): read by any paired device, set with the write right, as the switch is,
      // because every agent of the crew reads it. The value also rides on `GET /api/hill` as `crewState`.
      if (pathname === "/api/hill/state" && (req.method === "GET" || req.method === "POST")) {
        const denied = browserGate(req.method === "GET" ? "read" : "write");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        if (req.method === "POST") {
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction; `hillStateRoute` checks the one field.
            body = (await req.json()) as JsonValue;
          } catch {
            body = undefined;
          }
        }
        return hillStateRoute(hill, req.method === "POST" ? { body } : null, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // "Tell all sessions now": one operator line into the sessions with a Decision, once per change of
      // the crew state. Typed as an answer is, so the write right of an answer.
      if (pathname === "/api/hill/state/tell" && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `hillTellRoute` checks the one field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return hillTellRoute(hill, body, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      if (pathname === "/api/hill/answer" && req.method === "POST") {
        const denied = browserGate(HILL_ANSWER_RIGHT);
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `readAnswerRequest` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return hillAnswerRoute(hill, body, { device: whois(req).device, deviceId: pairedDeviceId(req, pairingGate), acceptEncoding: req.headers.get("accept-encoding") });
      }
      // One Send per session (Asks, 2026-11-22): the answers to several asks, typed as ONE message. The
      // same gate as the single answer, and this machine only.
      if (pathname === "/api/hill/answers" && req.method === "POST") {
        const denied = browserGate(HILL_ANSWER_RIGHT);
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `readAnswersRequest` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return hillAnswersRoute(hill, body, { device: whois(req).device, deviceId: pairedDeviceId(req, pairingGate), acceptEncoding: req.headers.get("accept-encoding") });
      }
      // ── Agent views ───────────────────────────────────────────────────────
      // The screens agents drew on this bridge (a read), and the phone's per-session switch: a write that
      // needs a paired device's own token with write access (agent views SECURITY rule 3), beyond the
      // gate. This machine only, as the hill.
      if (pathname === "/api/trick-views" && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text(VIEW_LOCAL_TEXT, 400);
        return await trickViewsListRoute(views, url.searchParams.get("since"), req.headers.get("accept-encoding"), url.searchParams.getAll("session"));
      }
      if (pathname === "/api/trick-views/switch" && req.method === "POST") {
        const denied = browserGate("write") ?? viewWriteGate(req, pairingGate);
        if (denied) return denied;
        if (host.kind === "member") return text(VIEW_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `readTrickViewSwitchBody` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return await trickViewsSwitchRoute(views, body, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // A picture of an agent view's screen: the read gate, this machine only, as the hill's images.
      const viewImage = pathname.match(VIEW_IMAGE_ROUTE);
      if (viewImage && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text(VIEW_LOCAL_TEXT, 400);
        return trickViewsMediaRoute(views, viewImage[1]!, viewImage[2]!);
      }
      // Clear: remove closed decisions from the Hill, all of them or the ids named. The write right of an
      // answer, and it works with the Hill off (it types nothing and rings nothing). Never an open one.
      if (pathname === "/api/hill/clear" && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `hillClearRoute` checks the one field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return hillClearRoute(hill, body, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // The second Clear (1.29.0): withdraw and clear the OPEN cards the person answered in the session.
      // Its own path, so an older bridge answers 404 and never reads it as the first Clear. Types nothing.
      if (pathname === "/api/hill/clear/spoken" && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `hillSpokenClearRoute` takes only `{}`.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return hillSpokenClearRoute(hill, body, { device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      const hillImage = pathname.match(HILL_IMAGE_ROUTE);
      if (hillImage && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text(HILL_LOCAL_TEXT, 400);
        return hillMediaRoute(hill, hillImage[1]!, hillImage[2]!);
      }
      if (pathname === "/api/walky/who" && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        if (host.kind === "member") return text(WALKY_LOCAL_TEXT, 400);
        return walkyWhoRoute(walky, req.headers.get("accept-encoding"));
      }
      // The sender takes a held operator message back (M62 spec 03). No `?host=`: the message's log
      // record is on the bridge the phone sent it through, and a lead's record of a member's hold has
      // no pane here, which the answer says (`elsewhere`).
      const walkyCancel = pathname.match(WALKY_CANCEL_ROUTE);
      if (walkyCancel && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        return walkyCancelRoute(walky, walkyCancel[1]!, { audit, device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // The pane's owner drops a message held for the pane (M62 spec 03): this machine's own panes only.
      const walkyDrop = pathname.match(WALKY_DROP_ROUTE);
      if (walkyDrop && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text(WALKY_DROP_LOCAL_TEXT, 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        let paneId: string;
        try {
          paneId = decodeURIComponent(walkyDrop[1]!);
        } catch {
          return text("malformed URL", 400);
        }
        return walkyDropRoute(walky, rt.name, paneId, walkyDrop[2]!, { audit, device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      // Deliver now (M99 spec 05): the pane's owner, this machine's own panes only, the same right as Drop.
      const walkyDeliver = pathname.match(WALKY_DELIVER_ROUTE);
      if (walkyDeliver && req.method === "POST") {
        const denied = browserGate("write");
        if (denied) return denied;
        if (host.kind === "member") return text(WALKY_DELIVER_LOCAL_TEXT, 400);
        const rt = localRuntime(sessionName, req.headers.get("accept-encoding"));
        if (rt instanceof Response) return rt;
        let paneId: string;
        try {
          paneId = decodeURIComponent(walkyDeliver[1]!);
        } catch {
          return text("malformed URL", 400);
        }
        return walkyDeliverRoute(walky, rt.name, paneId, walkyDeliver[2]!, { audit, device: whois(req).device, acceptEncoding: req.headers.get("accept-encoding") });
      }
      const walkyPane = pathname.match(WALKY_PANE_ROUTE);
      // The POST on this path is the lead's, through the crew dispatch (§21): never a phone's.
      if (walkyPane && req.method !== "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        return text("method not allowed", 405);
      }
      if (walkyPane && req.method === "GET") {
        const denied = browserGate("read");
        if (denied) return denied;
        // A member the lead knows to predate walky talky is answered here, with no dial: its list does
        // not exist, and a pane polls this every few seconds (§21, the floor the message route uses).
        if (host.kind === "member") {
          const older = walkyOlderMemberAnswer(crewLead?.contributions().find((c) => c.state.memberId === host.id)?.state.version ?? null, opts.version);
          if (older !== null) return older;
        }
        // Any other `?host=` goes through the one gate every pane read crosses: forwarded to the member
        // that owns the pane, whose own log answers, or the lead's own runtime when the host is itself.
        const rt = host.kind === "local" ? localRuntime(sessionName, req.headers.get("accept-encoding")) : await target();
        if (rt instanceof Response) return rt;
        let paneId: string;
        try {
          paneId = decodeURIComponent(walkyPane[1]!);
        } catch {
          return text("malformed URL", 400);
        }
        return walkyPaneRoute(walky, rt.name, paneId, url.searchParams.get("limit"), req.headers.get("accept-encoding"), { audit, device: whois(req).device });
      }
      const sessionRouted = await serveSessionRoute(req, url, {
        // The phone's added rows are the crew's (ADR 0127 point 4): the lead's own store answers them
        // whichever machine `?host=` names, so they never forward. A member's `?session=` is no name
        // this registry knows, so it is dropped with the host.
        resolve: async (merge, write) =>
          ADDED_LAUNCHER_PATHS.has(pathname)
            ? localRuntime(host.kind === "local" ? sessionName : undefined, req.headers.get("accept-encoding"))
            : target(merge, write),
        gate: browserGate,
        device: () => whois(req).device,
        audit,
      });
      if (sessionRouted) return sessionRouted;

      // ── Misc API ─────────────────────────────────────────────────────────
      // The rule catalog behind the cache chips, and the overrides this host applies. Gated exactly as
      // `/api/config` is — read-level, and through `guard` so COLLIE_PUBLIC_HOSTS covers it — because
      // it is the same kind of payload: Collie's own facts plus operator-authored text.
      if (pathname === "/api/cache-rules" && req.method === "GET") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        return cacheRulesRoute(
          operatorCacheRules,
          req.headers.get("accept-encoding"),
          req.headers.get("if-none-match"),
        );
      }
      if (pathname === "/api/config") {
        // Read-level, like the other non-terminal endpoints. Nothing Collie puts here is a
        // credential — the VAPID public key is handed to every browser by design — but the payload
        // is no longer entirely Collie's: operatorCommands is operator-authored text, and any read
        // client sees it verbatim (`.env.example` says so where it is set).
        // It was also the one route that skipped checkAccess entirely, so COLLIE_PUBLIC_HOSTS
        // didn't cover it and a rebound DNS name could still read the build id. The client only ever
        // calls this same-origin, and a refusal can't be mistaken for an outage: ConnectionBanner
        // short-circuits to AuthErrorBanner before its red-state probe runs. Noted in #32.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // Re-read per request behind an mtime check, like buildId() — editing commands.toml is live,
        // with no restart. The path is cfg's, never the request's.
        const mine = await operatorCommands();
        const myKeys = await operatorKeys();
        const myShortcuts = await operatorShortcuts();
        const myReplies = await operatorQuickReplies();
        // Same mtime-checked re-read, same reason: an operator who adds a face to theme.toml wants
        // it in the picker on the next page load, not after a restart.
        const myFonts = await operatorFonts();
        // `?session=<name>` answers THAT session's adapter (M55): since a durable program can run as a
        // session beside the terminal mux, one collie no longer drives one multiplexer, and the phone
        // reads capabilities per (host, session). No `session` answers the primary's, as before, so a
        // phone that never sends one reads the byte-identical body. An unknown name is the same 404
        // every session-scoped route gives; it is a Map key, never a path.
        const activeMux = registry.get(sessionName);
        const localMux = host.kind === "local" ? sessionConfigMux(activeMux, sessionName) : null;
        if (localMux === "unknown") {
          return jsonError(apiError("session.unknown", { session: sessionName ?? "" }), 404, req.headers.get("accept-encoding"));
        }
        // ── `?host=<member>`: THIS MEMBER's capability declaration (M22/03) ──────────────────
        //
        // Answered from what the lead already holds, and never forwarded: `config` is on
        // `bridge/crew/forward.ts`'s not-forwarded list and must stay there, because a config read
        // is the request every page load makes and it must not be able to make the lead dial a
        // machine. The lead learned the block from that member's last `hello`.
        //
        // The host selector is the one `target()` above already resolved, so an unknown or
        // ill-formed member id gets the same 404 every host-scoped route gives it. It is never
        // silently rewritten to the lead: quietly answering for a different machine is the exact
        // failure the host dimension exists to prevent.
        const scoped = host.kind === "local" ? undefined : crewLead?.resolve(host);
        if (host.kind !== "local" && scoped === undefined) {
          return jsonError(
            apiError("host.unknown", { host: host.kind === "member" ? host.id : host.raw }),
            404,
            req.headers.get("accept-encoding"),
          );
        }
        // The bridge's own local key learns only that the session is known: the two 404s above, or this
        // empty body (bridge/local-key.ts). No row, no key, no speech or model fact.
        if (isLocalRequest(req, pairingGate) || clientLocalView(req, pathname, pairingGate)) return json(localConfigView(), req.headers.get("accept-encoding"));
        // A member that has published nothing answers with the LEAD's block, because absent means
        // "use the lead's" — which is byte for byte the reading the phone gives every pane today.
        // The lead's own entry resolves `local`, so it takes its own branch and its own adapter.
        // A member that sent its session cards (M55) answers `&session=<name>` from the card it named;
        // without one, the member's block, which is that member's primary.
        const memberMux =
          scoped?.kind === "peer"
            ? ((sessionName === undefined ? null : crewLead?.sessionMuxFor(scoped.link.memberId, sessionName)) ?? crewLead?.muxFor(scoped.link.memberId))
            : null;
        // A named session that is not the primary serves its own mark (M55): the logo route reads the
        // same `?session=`, so the URL names it. The primary's block is the one it always was.
        const sessionWire = localMux ?? undefined;
        // Re-resolved per request for the same reason `commands.toml` is: `collie stt setup` is
        // live, and this is where the phone learns whether to draw a microphone at all. `?? undefined`
        // because "no provider" must OMIT the key, never send a null one (CREW_PROTOCOL.md §11).
        const sttWire = (await sttCapability(await stt())) ?? undefined;
        // The lead's (or a solo collie's) model, so Settings can offer the setup tap. A `?host=`
        // read carries it like `stt`, because speech is lead-only; a peer's own answer leaves it out.
        const whistleWire = crew.mode === "peer" ? undefined : await whistleStatus(whistleDeps);
        return json(
          bridgeConfigBody({
            push: push.enabled,
            vapidPublicKey: push.publicKey,
            build: await buildId(),
            apiVersion: API_VERSION,
            mode: crew.mode,
            operatorCommands: mine,
            operatorKeys: myKeys,
            operatorShortcuts: myShortcuts,
            operatorQuickReplies: myReplies,
            operatorFonts: myFonts,
            mux: activeMux?.herdr,
            // Assigned through `?? undefined` rather than conditionally, so the no-`host=` request
            // builds the byte-identical body it always did (CREW_PROTOCOL.md §11).
            muxWire: memberMux ?? sessionWire,
            stt: sttWire,
            whistle: whistleWire,
            // This host's own limits, read from cfg on every request like everything else here.
            // A crew member answers with ITS number, which is the number that will judge the bytes.
            upload: {
              maxBytes: cfg.maxUploadBytes,
              imageTypes: [...IMAGE_EXTS],
              textTypes: publishedTextTypes(cfg.uploadExtraTypes),
            },
            // The lead's own switch, for the lead's own answer only. A member-scoped read leaves the
            // key out rather than inventing a value: the lead masks member text again whenever ITS
            // switch is on, so the lead's value is what decides what reaches this phone, and the
            // member's own is not something the lead has been told.
            redact: scoped === undefined || scoped.kind === "local" ? cfg.redact : undefined,
            // M110: the `place` grammar the launch route of THIS host reads. A member's is what its last hello
            // announced, capped at this lead's own (the lead parses the body before it forwards, so it never
            // offers a shape it cannot read), and omitted when it announced none.
            launchPlace: scoped?.kind === "peer" ? memberLaunchPlace(crewLead?.launchPlaceFor(scoped.link.memberId) ?? null) : LAUNCH_PLACE_VERSION,
            // ADR 0200: the suggested-prompts number of THIS host, by the rule the line above follows.
            suggestions: scoped?.kind === "peer" ? memberSuggestions(crewLead?.suggestionsFor(scoped.link.memberId) ?? null) : SUGGESTIONS_VERSION,
            // ADR 0203: the file-mention number of THIS host, by the same rule.
            mention: scoped?.kind === "peer" ? memberMentionVersion(crewLead?.mentionFor(scoped.link.memberId) ?? null) : MENTION_VERSION,
            // ADR 0201: the seen route's number of THIS host, per host exactly as `launchPlace` is.
            paneSeen: scoped?.kind === "peer" ? memberPaneSeen(crewLead?.paneSeenFor(scoped.link.memberId) ?? null) : PANE_SEEN_VERSION,
            // ADR 0202: the order route's number of THIS host, per host the same way. None without a store.
            order: scoped?.kind === "peer" ? memberOrder(crewLead?.orderFor(scoped.link.memberId) ?? null) : orderServed ? ORDER_VERSION : undefined,
            // ADR 0204: the relation contract's number of THIS host, per host the same way.
            paneRelation: scoped?.kind === "peer" ? memberPaneRelation(crewLead?.paneRelationFor(scoped.link.memberId) ?? null) : paneRelationServed(parentsServed),
            // The tricks read of THIS machine (bridge/tricks/read.ts): never for a member, whose tricks are not read
            // through the lead, and never through the local door, which does not serve the read.
            tricks: scoped?.kind !== "peer" && doorCallerOf(req) === null && clientTricksRead(opts.tricks) !== undefined ? TRICKS_API_VERSION : undefined,
          }),
          req.headers.get("accept-encoding"),
        );
      }
      if (pathname === MUX_LOGO_PATH && req.method === "GET") {
        // Read-level, exactly like the `/api/config` block that publishes its URL — an image the
        // header shows is part of the same answer, and gating it harder than the config that names
        // it would only ever produce a broken image beside a rendered name. The header gate stays
        // where it is (writes), so a read-only device still sees the mark. The pairing token is
        // needed like on every read (ADR 0086), so the phone fetches the bytes with it and draws them
        // from an object URL: an `<img src>` cannot carry an `Authorization` header.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // The session `?session=` names, for the reason `/api/config` gives (M55): a program session
        // beside the terminal mux has its own mark. No `session` is the primary's, as before.
        const logo = registry.get(url.searchParams.get("session") ?? undefined)?.herdr.logo;
        // 404 rather than an empty 200, and rather than a stand-in: an adapter with no mark
        // publishes no `logoUrl`, so nothing in a current client can even ask this. Reaching here
        // means a stale page holding a URL this bridge no longer serves — and "there is no picture"
        // is the true answer to that.
        if (logo === undefined) return text("this multiplexer has no logo", 404);
        return muxLogoResponse(logo, req.headers.get("if-none-match"));
      }
      if (pathname.startsWith(OPERATOR_FONTS_PATH) && req.method === "GET") {
        // Read-level, and in the Misc block beside the mux mark rather than in the session router:
        // this is a file THIS collie's operator declared, not a pane's, so there is nothing to
        // forward to a peer. The header gate is write-only, so a read-only device still gets the face
        // it is set to — a picker whose choice cannot render is worse than no picker. The pairing
        // token is needed like on every read (ADR 0086), so the phone loads the bytes with `fetch`
        // and hands them to `FontFace`: a CSS `url()` cannot carry an `Authorization` header.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // `decodeURIComponent` is undone here and NOWHERE ELSE, because what comes back is only ever
        // used as a Map key. It is looked UP in the rows theme.toml declared; a name nobody declared
        // is a 404 before any path exists. See bridge/operator-fonts.ts for the four-step order.
        let name: string;
        try {
          name = decodeURIComponent(pathname.slice(OPERATOR_FONTS_PATH.length));
        } catch {
          // A malformed percent-escape is not a name this bridge could have declared.
          return text("no such font", 404);
        }
        const real = await resolveOperatorFont(name, await operatorFonts(), cfg.fontsDir);
        // ONE answer for every refusal — undeclared, missing, escaped its directory, over the size
        // cap. A client must not be able to tell those apart, and a stale page holding a URL this
        // bridge no longer serves gets the true answer: there is no such file.
        if (real === null) return text("no such font", 404);
        const bytes = await Bun.file(real).bytes();
        return operatorFontResponse(bytes, req.headers.get("if-none-match"));
      }
      if (pathname === "/api/subscribe" && req.method === "POST") {
        // Read-level: registering for push isn't terminal-driving, so a read-only device may still
        // subscribe to notifications.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `isPushSubscription`
          // checks every field this route stores before a byte of it is persisted.
          body = (await req.json()) as JsonValue;
        } catch {
          return text("bad subscription", 400);
        }
        if (!isPushSubscription(body)) return text("bad subscription", 400);
        // The device comes from the bearer token, never from the body: it is what joins this row
        // to the same device's polls (bridge/push.ts § the three rules), and a body could name any.
        await push.addSubscription(body, {
          replaces: supersededEndpoint(body),
          userAgent: req.headers.get("user-agent") ?? undefined,
          device: pairedLabel(req, pairingGate) ?? undefined,
          closesOwn: asJsonRecord(body)?.closesOwn === true,
          badges: subscribeBadges(body),
        });
        return secure(new Response(null, { status: 204 }));
      }
      if (pathname === "/api/notifications/snooze" && req.method === "POST") {
        // Managing your own notification quiet-hours isn't terminal-driving — read-level, like subscribe.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `snoozedUntil` is
          // checked to be a number (or null) below before it is stored.
          body = (await req.json()) as JsonValue;
        } catch {
          return text("bad request", 400);
        }
        const parsed = parseSnoozeRequest(body);
        if (!parsed.ok) return text("bad snoozedUntil", 400);
        await snooze.set(parsed.until);
        // Snoozing should also clear whatever's already on the lock screen — across every session,
        // since snooze is bridge-wide. Each session owns its own notification slot (tag).
        if (snooze.isMuted()) {
          for (const rt of registry.all()) {
            void push.send({ type: "clear", tag: herdTagFor(rt.isPrimary, rt.name) });
          }
          // …and across every peer's slot. A snooze that only quiets the lead's own sessions is the
          // bug the operator finds at 3am. Nothing is asked of the peer to make this work: the lead
          // raised those alerts and owns the subscription, so an unreachable peer is irrelevant here
          // — there is no policy to deliver and nothing to queue for reconnect (§5).
          for (const tag of peerNotifier?.tags() ?? []) void push.send({ type: "clear", tag });
          // …and, with "one notification per agent" on, each pane's own notification, which no slot
          // tag above names.
          if (notifyPrefs.current().individual) {
            const own = registry
              .all()
              .flatMap((rt) => paneClears(herdTagFor(rt.isPrimary, rt.name), rt.notifications.outstandingPaneIds()));
            for (const msg of [...own, ...(peerNotifier?.paneClears() ?? [])]) void push.send(msg);
          }
        }
        return json({ snoozedUntil: snooze.until() }, req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/notifications/clear" && req.method === "POST") {
        // Clear all: what opening every pane of this collie does, as one request. The gate, the
        // attribution and the work are serveNotificationsClear's. Not forwardable (§5).
        const caller: NotificationsClearCaller = {
          gate: () => guard(req, cfg, "read", pairingGate),
          device: () => pairedLabel(req, pairingGate),
        };
        const sessions = (): ClearSession[] =>
          registry.all().map((rt) => ({
            herdTag: herdTagFor(rt.isPrimary, rt.name),
            coordinator: rt.notifications,
            markAllSeen: () => activity.noteAllSeen(rt.name),
          }));
        return serveNotificationsClear(caller, sessions, push, req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/notifications/prefs") {
        // Which agent statuses push (bridge-wide). Read-level like snooze — managing your own
        // notification preferences isn't terminal-driving.
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return json(notifyPrefs.current(), req.headers.get("accept-encoding"));
        }
        if (req.method === "POST") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          let body: JsonValue;
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction;
            // `parseNotifyPrefsPatch` rejects anything that is not an optional boolean per pref.
            body = (await req.json()) as JsonValue;
          } catch {
            return text("bad request", 400);
          }
          const patch = parseNotifyPrefsPatch(body);
          if (!patch) return text("bad prefs", 400);
          const updated = await notifyPrefs.set(patch);
          // Prefs may have just disabled a kind — retract any pending/outstanding alerts of it, in
          // every live session (prefs are bridge-wide; each session has its own coordinator).
          for (const rt of registry.all()) rt.notifications.applyPrefs();
          // Same fan, one dimension out — a disabled kind must retract on every host, not just here.
          peerNotifier?.applyPrefs();
          return json(updated, req.headers.get("accept-encoding"));
        }
        return text("method not allowed", 405);
      }
      // ── The per-pane half of the cache warning (ADR 0042) ────────────────
      // Three paths in the `notifications` family, all read-level for the reason the prefs block above
      // is: setting your own notification preference does not drive a terminal.
      //
      // THEY ARE QUERY-ADDRESSED AND NONE OF THEM IS FORWARDABLE. `?host=` names the machine the PANE
      // lives on; the preference itself always lives on the collie the phone is talking to, because
      // that is the only machine holding a push subscription (CREW_PROTOCOL.md §5). A segment on
      // `PANE_ROUTE` would have been forwarded to the peer and stored there, where nothing can send.
      if (pathname === "/api/notifications/cache-watch") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const watch = opts.cacheWatch;
        if (!watch) return text("not found", 404);
        const paneId = url.searchParams.get("pane");
        // A malformed REQUEST is refused the way the prefs block above refuses one: in plain text, with
        // no code. A code is for a refusal the phone has to explain to the operator, and "you forgot a
        // query parameter" is a bug in the caller. The two refusals below are the explainable ones.
        if (paneId === null || paneId === "") return text("bad request", 400);
        const found = watchTargetFor(paneId, host, sessionName);
        if (found.error !== undefined) {
          const status = found.error === "cache.pane_unknown" ? 404 : 409;
          return jsonError(apiError(found.error, { paneId }), status, req.headers.get("accept-encoding"));
        }
        if (req.method === "POST") {
          let body: JsonValue;
          try {
            // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseCacheWatchRequest`
            // rejects anything that is not a single boolean `on`.
            body = (await req.json()) as JsonValue;
          } catch {
            return text("bad request", 400);
          }
          const parsed = parseCacheWatchRequest(body);
          if (parsed === null) return text("bad on", 400);
          // The 409 a race earns: the GET already reported `watchable: false` and the sheet already
          // disabled the switch, so the ordinary operator never sees this. It exists for the tap that
          // lands after the harness dropped its session, where accepting would leave a switch that lies.
          if (parsed.on && !cacheWatchable(found.pane)) {
            return jsonError(apiError("cache.no_session", { paneId }), 409, req.headers.get("accept-encoding"));
          }
          await watch.set(found.pane, found.pane.label, parsed.on);
        } else if (req.method !== "GET") {
          return text("method not allowed", 405);
        }
        return json(cacheWatchBody(watch, found.pane), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/notifications/cache-watch/list" && req.method === "GET") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const watch = opts.cacheWatch;
        if (!watch) return text("not found", 404);
        return json(cacheWatchListBody(watch), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/notifications/cache-watch/forget" && req.method === "POST") {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const watch = opts.cacheWatch;
        if (!watch) return text("not found", 404);
        let body: JsonValue;
        try {
          // SAFETY: as above — `parseCacheWatchForget` rejects anything but a non-empty string `id`.
          body = (await req.json()) as JsonValue;
        } catch {
          return text("bad request", 400);
        }
        const id = parseCacheWatchForget(body);
        if (id === null) return text("bad id", 400);
        // An id naming no entry is NOT an error: removing something already gone is the outcome the
        // operator asked for, and the answer is the list either way.
        await watch.forget(id);
        return json(cacheWatchListBody(watch), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/update/check" && req.method === "POST") {
        // Force an immediate upstream check (the "check for updates" button), instead of waiting for
        // the periodic timer. Read-level — checking a version isn't terminal-driving — and idempotent
        // (the monitor de-dupes concurrent checks). Returns the fresh status the client revalidates on.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        await updateMonitor.checkRelease();
        return json(updateMonitor.status(), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/update/snooze" && req.method === "POST") {
        // "Remind me next digest" — dismisses the CURRENT update push without touching the `updates`
        // pref, which stays the only off switch. Read-level like the notification snooze: managing
        // your own notifications isn't terminal-driving. The banner keeps showing; only the push waits.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        await updateMonitor.snoozeDigest();
        return json(updateMonitor.status(), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/update/dismiss" && req.method === "POST") {
        // The update band was closed, for the version it named, in the scope it was closed in. The
        // version is recorded on the bridge rather than in the browser that closed it, so the band
        // stays down wherever it is read next (M17/08). Closing THIS host's offer also snoozes the
        // digest, in the monitor's one write — hiding a notice about another machine does not.
        //
        // Read-level, exactly like the snooze beside it: declining a notification about your own
        // machine isn't terminal-driving. Not a mute either — `updatesEnabled()` stays the only off
        // switch, and a NEWER release raises the band again.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; the version is checked
          // for being a non-empty string below before anything is written.
          body = (await req.json()) as JsonValue;
        } catch {
          return text("bad request", 400);
        }
        const record = body !== null && typeof body === "object" && !Array.isArray(body) ? body : null;
        const version = record === null ? undefined : record.version;
        if (typeof version !== "string" || version.trim() === "") return text("bad version", 400);
        // WHICH band, because they are two decisions: the offer this host was given, and the quiet
        // notice about a machine a package manager owns. Absent reads as the offer, which is what
        // every client before the crew states could close.
        //
        const scope = record === null ? undefined : record.scope;
        if (scope !== undefined && scope !== "offer" && scope !== "crew") {
          return text("bad scope", 400);
        }
        await updateMonitor.dismiss(version, scope ?? "offer");
        return json(updateMonitor.status(), req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/update/check" && req.method === "GET") {
        // The card's own read: everything `POST /api/update/check` answers, plus the PREFLIGHT that
        // decides whether the update button is live and what it says when it is not (M15/05).
        //
        // A GET because it is a read in the strictest sense — it starts nothing, takes no upstream
        // look and mutates no state — and read-gated for the same reason the snapshot is. It is safe
        // to poll: the preflight behind it is cached (bridge/update-action.ts), so a phone sitting on
        // the settings screen costs one `collie update --check` a minute at most.
        //
        // It is deliberately NOT folded into the snapshot. The snapshot is polled by every open
        // client on a burst cadence, and the preflight shells out to git and to `doctor`; paying that
        // on every poll for a card nobody has opened is the wrong trade.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // Right after a restart `latest` is null until the monitor's own first poll — deliberately
        // delayed so the bridge never probes the network mid-boot (bridge/index.ts). A card opened in
        // that window must not print "isn't known yet" over a healthy network just because it read a
        // second too early, so THIS read triggers the SAME poll the timer would eventually run
        // (`checkRelease` de-dupes, so a concurrent timer tick or a second tab awaits the one fetch)
        // and waits a bounded moment for it. Once `latest` is set — success or a settled failure — this
        // never fires again; a persistently offline network still answers within the bound, unchanged.
        if (updateMonitor.status().latest === null) {
          await Promise.race([
            updateMonitor.checkRelease(),
            new Promise<void>((resolve) => setTimeout(resolve, UPDATE_ON_DEMAND_POLL_TIMEOUT_MS)),
          ]);
        }
        // ── THE CREW'S HALF (M16/03) ────────────────────────────────────────
        // The same on-demand shape, one line lower: six hours is the right cadence for a background
        // fact and the wrong one for a page the operator is looking at, so this read fires ONE
        // immediate sweep carrying `X-Crew-Preflight: fresh` and waits the same bounded moment for
        // it. Past the bound the answer is what the lead already has — a stale `asOf`, never a
        // fabricated green — and a peer that ignores the header is a correct peer.
        //
        // The peer's own `PREFLIGHT_TTL_MS` is what keeps this cheap: the header is honoured at most
        // once a minute per member, so a phone sitting on the page cannot make a peer shell out to
        // git and `doctor` on every poll.
        const freshSweep = opts.crewLead?.sweep({ freshPreflight: true });
        if (freshSweep !== undefined) {
          await Promise.race([
            freshSweep,
            new Promise<void>((resolve) => setTimeout(resolve, UPDATE_ON_DEMAND_POLL_TIMEOUT_MS)),
          ]);
        }
        const report = opts.updateAction ? await opts.updateAction.preflight() : null;
        // `preflight: null` is a fact the card renders ("could not be checked"), not an omission —
        // the key is always present so the phone can tell "not checked" from "old bridge". `crew`
        // follows the same rule: `[]` on a solo instance and on a peer, never absent. It is composed
        // from what the sweep BANKED (`CrewLead.updateRows`) and dials nobody — `status-wire.ts`'s
        // purity argument, one route over.
        // WHAT THE RELEASES CHANGED (1.21.1), here and not on the snapshot: a list of sentences is
        // the Updates page's business, and the snapshot is polled by every open client. No request
        // of its own (see `UpdateMonitor.notes`).
        const releaseNotes = await updateMonitor.notes();
        const checked = { ...updateStatusWithPeers(), preflight: report, crew: opts.crewLead?.updateRows() ?? [], releaseNotes };
        // The bridge's own local key gets the crew rows `collie crew update` prints, and no run record,
        // log tail or release note (bridge/local-key.ts).
        if (isLocalRequest(req, pairingGate) || clientLocalView(req, pathname, pairingGate)) {
          return json(localUpdateCheckView(parseJsonObject(JSON.stringify(checked)) ?? {}), req.headers.get("accept-encoding"));
        }
        return json(checked, req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/update" && req.method === "POST") {
        // ── STARTING AN UPDATE FROM THE PHONE (M15/05) ──────────────────────
        // A WRITE, through the pane path's own `browserGate` — same host allowlist, same same-origin
        // rule, same device header, same pairing credential. No new authentication concept, and no
        // beacon path: an update is an action, and an action is armed by a named choice of the
        // operator's and by nothing else (ADR 0024).
        const denied = browserGate("write");
        if (denied) return denied;
        // The forced preflight and the launch's patient manager probe can outlast Bun's 10 s idle
        // cut, which drops the connection and loses the answer, refusal included.
        server.timeout(req, UPDATE_ROUTE_BUDGET_S);
        const action = opts.updateAction;
        if (!action) return text("update action unavailable", 503);
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and
          // `parseUpdateStartRequest` re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parseUpdateStartRequest(body);
        if (parsed === null) {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        // FORCED, never the cached report: the client's disabled button is a courtesy and this is
        // the actual gate, so it asks the machine now rather than trusting a minute-old answer.
        const report = await action.preflight(true);
        const status = updateMonitor.status();
        const verdict = updateStartVerdict(parsed, {
          current: status.current,
          latest: status.latest,
          majorAvailable: status.majorAvailable,
          run: status.run ?? null,
          lockHeld: action.lockHeld(),
          lockHolder: action.lockHolder?.() ?? null,
          preflight: report,
          // The one gate a green preflight cannot express: a package manager owns this folder, so there is
          // nothing here Collie may replace (ADR 0035).
          installKind: status.installKind,
          // The build this process answers the crew with, not `package.json`'s plain `current`: a
          // development build can never hand a member the turn, so the crew's start is refused.
          build: opts.version,
          // One confirm covers the crew (M16/03): the members' banked verdicts gate this start the
          // same way the lead's own does. Read, never fetched — the sweep is the only thing that
          // talks to a member.
          crew: opts.crewLead?.updateRows() ?? [],
          // And the legs of the last run, which is what "Retry crew update" is about (M16/04).
          peers: opts.crewLead?.updatePeers() ?? [],
          // A crew run still open refuses a second confirm (A5).
          crewRunOpen: opts.crewLead?.updateRunOpen() ?? false,
        });
        if (verdict.kind === "refuse") {
          return jsonError(verdict.body, verdict.status, req.headers.get("accept-encoding"));
        }
        // ONE id per confirm, minted here and nowhere else. It is what the peers' turns carry and
        // what a member that rolled back keys its "not twice" memory on — so a fresh confirm, and
        // only a fresh confirm, permits one further attempt at the same tag.
        const runId = action.newRunId();
        // ── A PEERS-ONLY RUN MOVES NOTHING HERE ────────────────────────────
        // The lead is already current. It starts no updater, spawns nothing and restarts nothing:
        // it opens a run whose only legs are the peers, and the first of §20's three immediate
        // sweeps carries the first turn out.
        if (verdict.kind === "peers") {
          action.beginCrewRun?.({ runId, to: verdict.to });
          audit.record({
            action: "update",
            device: whois(req).device,
            detail: { to: verdict.to, major: false, peersOnly: true },
          });
          return json(
            { ok: true, to: verdict.to, major: false, run: status.run ?? null, runId },
            req.headers.get("accept-encoding"),
            202,
          );
        }
        const started = await action.start({ major: verdict.major, runId });
        if (!started.ok) {
          const refused = updateNotStarted(started);
          return jsonError(refused.body, refused.status, req.headers.get("accept-encoding"));
        }
        // The peers ride the SAME confirm and the same id. Their turns are granted once this lead's
        // own health gate settles — a lead that announced a version it has not finished taking would
        // send its whole crew after a release it may itself roll back from (§20).
        action.beginCrewRun?.({ runId, to: verdict.to });
        audit.record({
          action: "update",
          device: whois(req).device,
          detail: { to: verdict.to, major: verdict.major },
        });
        // 202, and the request ENDS HERE. The update stages and then restarts this very process —
        // holding the request open across that would mean answering with a socket that is about to
        // be closed by the thing the request asked for. The card watches the run record instead, on
        // the snapshot it already polls, and on `/standby/update` while this door is shut.
        //
        // `run` is the record as `status` read it BEFORE the start, so on a lead that has updated before
        // it is the LAST run's, and the new run writes its own a beat later. `runId` is how the phone
        // tells the two apart: it names the run this confirm began (2026-09-26, the 1.13.3 update that
        // showed "Update finished" at 0:00 with the old versions).
        // The run this confirm began, when its record is already there (a heal writes one at once, R4):
        // the answer names it, so the screen follows that run. Else the record `status` read before.
        const begun = await awaitStartedRun(() => updateMonitor.status().run ?? null, runId, {
          waitMs: action.startedRunWaitMs ?? 0,
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        });
        return json(
          { ok: true, to: verdict.to, major: verdict.major, run: begun ?? status.run ?? null, runId },
          req.headers.get("accept-encoding"),
          202,
        );
      }

      if (pathname === "/api/update/rollback" && req.method === "POST") {
        // ── ROLLING BACK FROM THE PHONE (M60 spec 01) ───────────────────────
        // `collie update --rollback` behind the same gate, the same confirm and the same detached
        // runner as an update, so the phone follows it on the run record exactly as it follows an
        // update. The verdict is `rollbackVerdict`; the request id the phone minted IS the run id.
        const denied = browserGate("write");
        if (denied) return denied;
        // The forced preflight and the launch's patient manager probe can outlast Bun's 10 s idle
        // cut, which drops the connection and loses the answer, refusal included.
        server.timeout(req, UPDATE_ROUTE_BUDGET_S);
        const action = opts.updateAction;
        if (!action?.rollback) return text("rollback action unavailable", 503);
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and
          // `parseRollbackRequest` re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parseRollbackRequest(body);
        if (parsed === null) {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        // FORCED: the version directories may have changed since the card was drawn (a prune, a
        // second rollback), and the target on disk NOW is the one the sheet must have named.
        const report = await action.preflight(true);
        const status = updateMonitor.status();
        const verdict = rollbackVerdict(parsed, {
          run: status.run ?? null,
          lockHeld: action.lockHeld(),
          lockHolder: action.lockHolder?.() ?? null,
          preflight: report,
          installKind: status.installKind,
          crewRunOpen: opts.crewLead?.updateRunOpen() ?? false,
        });
        if (verdict.kind === "refuse") {
          return jsonError(verdict.body, verdict.status, req.headers.get("accept-encoding"));
        }
        if (verdict.kind === "replay") {
          // The same confirm again: its receipt, and nothing started.
          return json(
            { ok: true, from: verdict.from, to: verdict.to, run: status.run ?? null, runId: verdict.runId, replay: true },
            req.headers.get("accept-encoding"),
            202,
          );
        }
        const started = await action.rollback({ runId: verdict.runId });
        if (!started.ok) {
          const refused = updateNotStarted(started);
          return jsonError(refused.body, refused.status, req.headers.get("accept-encoding"));
        }
        // No crew run opens here. The crew levels DOWN once this lead's own rollback is done: the
        // settle gate reads the record and `crewTurnStart` marks the run as one that goes down.
        audit.record({
          action: "update.rollback",
          device: whois(req).device,
          detail: { from: verdict.from, to: verdict.to, requestId: verdict.runId },
        });
        // 202, and the request ends here, for the update route's reason: the rollback restarts this
        // process. The card watches the run record whose `runId` is the request id it sent.
        return json(
          { ok: true, from: verdict.from, to: verdict.to, run: status.run ?? null, runId: verdict.runId },
          req.headers.get("accept-encoding"),
          202,
        );
      }

      if (pathname === "/api/update/back" && req.method === "POST") {
        // ── GO BACK NOW: FROM EDGE TO STABLE (M60 spec 01) ──────────────────
        // The one person-started downgrade. The rollback route's gate, body and receipt; the target is
        // the monitor's `back`, the newest Stable release below an Edge build that is ahead of Stable.
        // The CLI flips to the kept Stable build when this machine has one, and takes the tag the
        // ordinary way when it does not (`collie update --to-tag v<to> --downgrade`).
        const denied = browserGate("write");
        if (denied) return denied;
        // The forced preflight and the launch's patient manager probe can outlast Bun's 10 s idle
        // cut, which drops the connection and loses the answer, refusal included.
        server.timeout(req, UPDATE_ROUTE_BUDGET_S);
        const action = opts.updateAction;
        if (!action?.back) return text("go back action unavailable", 503);
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and
          // `parseRollbackRequest` re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parseRollbackRequest(body);
        if (parsed === null) {
          return jsonError(apiError("update.confirm_required"), 400, req.headers.get("accept-encoding"));
        }
        const report = await action.preflight(true);
        const status = updateMonitor.status();
        const verdict = backVerdict(parsed, {
          run: status.run ?? null,
          lockHeld: action.lockHeld(),
          lockHolder: action.lockHolder?.() ?? null,
          preflight: report,
          installKind: status.installKind,
          crewRunOpen: opts.crewLead?.updateRunOpen() ?? false,
          current: status.current,
          line: status.line ?? null,
          back: status.back?.to ?? null,
        });
        if (verdict.kind === "refuse") {
          return jsonError(verdict.body, verdict.status, req.headers.get("accept-encoding"));
        }
        if (verdict.kind === "replay") {
          return json(
            { ok: true, from: verdict.from, to: verdict.to, run: status.run ?? null, runId: verdict.runId, replay: true },
            req.headers.get("accept-encoding"),
            202,
          );
        }
        const started = await action.back({ runId: verdict.runId, to: verdict.to });
        if (!started.ok) {
          const refused = updateNotStarted(started);
          return jsonError(refused.body, refused.status, req.headers.get("accept-encoding"));
        }
        // No crew run opens here either: the crew follows the lead's switch DOWN once it is done.
        audit.record({
          action: "update.back",
          device: whois(req).device,
          detail: { from: verdict.from, to: verdict.to, requestId: verdict.runId },
        });
        return json(
          { ok: true, from: verdict.from, to: verdict.to, run: status.run ?? null, runId: verdict.runId },
          req.headers.get("accept-encoding"),
          202,
        );
      }

      if (pathname === "/api/update/line" && (req.method === "GET" || req.method === "POST")) {
        // ── THE RELEASE LINE: STABLE OR EDGE (M60 spec 01, ADR 0110) ────────
        // One setting per machine. The GET is a read like the update card's own; the POST is a
        // write, and it installs NOTHING: it changes what the next check offers, and the install is
        // the ordinary update sheet. The receipt is the record as written, with the request id, and
        // the same id again answers it unchanged.
        const lineStore = opts.updateLine;
        if (!lineStore) return text("release line unavailable", 503);
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          const record = lineStore.read();
          return json(
            { line: record.line, rejected: record.rejected, changedAt: record.changedAt },
            req.headers.get("accept-encoding"),
          );
        }
        const denied = browserGate("write");
        if (denied) return denied;
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and `parseLineRequest`
          // re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("update.line_invalid"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parseLineRequest(body);
        if (parsed === null || parsed.line === null) {
          return jsonError(apiError("update.line_invalid"), 400, req.headers.get("accept-encoding"));
        }
        if (parsed.requestId === null) {
          return jsonError(apiError("update.request_id_required"), 400, req.headers.get("accept-encoding"));
        }
        const before = lineStore.read();
        const replay = before.requestId === parsed.requestId && before.line === parsed.line;
        const record = replay ? before : withLine(before, parsed.line, lineStore.now(), parsed.requestId);
        if (!replay) {
          lineStore.write(record);
          audit.record({
            action: "update.line",
            device: whois(req).device,
            detail: { from: before.line, to: record.line, requestId: parsed.requestId },
          });
          // What the new line offers, from the tags the last check found, at once; then a check, so
          // anything newly offered has its sidecar read.
          updateMonitor.lineChanged();
          void updateMonitor.checkRelease();
        }
        const receipt: JsonObject = {
          ok: true,
          line: record.line,
          rejected: [...record.rejected],
          changedAt: record.changedAt,
          requestId: parsed.requestId,
        };
        if (replay) receipt.replay = true;
        return json(receipt, req.headers.get("accept-encoding"));
      }

      if (pathname === "/api/telemetry" && (req.method === "GET" || req.method === "POST")) {
        // ── THE ANONYMOUS INSTALL PING (M86 spec 01) ──────────────────────────
        // The GET says whether the ping is on, which switch decided, the phone's own switch and the
        // exact JSON the next ping would send (null when it is off). The POST is the phone's switch,
        // a write with a request id, answered with the same body; the same id again answers it
        // unchanged. Neither route sends a ping: the timer in index.ts is the only sender.
        const ping = opts.telemetry;
        if (!ping) return text("telemetry unavailable", 503);
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return json(ping.view(), req.headers.get("accept-encoding"));
        }
        const denied = browserGate("write");
        if (denied) return denied;
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and `parseTelemetryRequest`
          // re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("telemetry.setting_invalid"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parseTelemetryRequest(body);
        if (parsed === null || parsed.setting === null) {
          return jsonError(apiError("telemetry.setting_invalid"), 400, req.headers.get("accept-encoding"));
        }
        if (parsed.requestId === null) {
          return jsonError(apiError("telemetry.request_id_required"), 400, req.headers.get("accept-encoding"));
        }
        const result = ping.choose({ setting: parsed.setting, requestId: parsed.requestId });
        if (!result.replay) {
          audit.record({
            action: "telemetry.setting",
            device: whois(req).device,
            detail: { setting: parsed.setting, requestId: parsed.requestId },
          });
        }
        const receipt: JsonObject = { ok: true, ...result.view, requestId: parsed.requestId };
        if (result.replay) receipt.replay = true;
        return json(receipt, req.headers.get("accept-encoding"));
      }

      if (pathname === "/api/telemetry/trouble" && req.method === "POST") {
        // ── THE TROUBLE TALLY (M86 spec 05) ───────────────────────────────────
        // The phone showed one of its two trouble cards. A count, not a command: no request id, no
        // audit line, and the phone never retries it. The bridge the phone talks to counts it under
        // its own install, a crew member's pane included.
        const denied = browserGate("write");
        if (denied) return denied;
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction, and `parseTroubleSignal`
          // re-checks every field of it before any of it is believed.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        return telemetryTroubleRoute(opts.telemetry, body);
      }

      // ── Speech-to-text (bridge/stt/) ─────────────────────────────────────
      if (pathname === "/api/stt" && req.method === "POST") {
        // WRITE-gated, exactly like typing into a pane — and for the same reason. This route's whole
        // purpose is to put words in the composer, and the audio leaves the host for an
        // operator-configured endpoint. A read-only device watches; it does not speak.
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        // Deliberately NOT session- or pane-scoped: the transcript is text handed back to the
        // phone, which then decides what to do with it. Nothing here touches a terminal, so there is
        // no pane to attribute it to and no `x-collie-seen` meaning to claim.
        const { response, attempt } = await transcribeRequest(await stt(), req, sttAdmission);
        // One line per attempt, and route metadata only: the recording, the transcript and the
        // provider's own words never reach the audit log.
        audit.record({ action: "stt", device: whois(req).device, detail: { ...attempt } });
        return secure(response);
      }

      // ── The Whistle model and the host engine (bridge/stt/whistle-http.ts, ADR 0096) ──────
      // Lead-local like `/api/stt`: none of these reads `?host=` and none is in the crew's
      // FORWARDABLE list. The writes are gated exactly like `POST /api/stt`; the reads need the
      // pairing token and nothing more (ADR 0086). Each write and each model copy is one audit line
      // of route metadata. The status read is not audited: Settings polls it once a second while a
      // download runs, and it changes nothing.
      if (pathname === "/api/stt/whistle") {
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return secure(await whistleGet(whistleDeps));
        }
        if (req.method !== "POST" && req.method !== "DELETE") return text("method not allowed", 405);
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        const { response, attempt } =
          req.method === "POST" ? await whistleStart(whistleDeps) : await whistleRemove(whistleDeps, pairedLabel(req, pairingGate));
        audit.record({
          action: req.method === "POST" ? "stt.whistle.download" : "stt.whistle.remove",
          device: whois(req).device,
          detail: { ...attempt },
        });
        return secure(response);
      }
      // ── The math pack (bridge/math/http.ts, ADR 0132) ─────────────────────────────────────
      // Lead-local like the Whistle routes: none reads `?host=` and none is in the crew's FORWARDABLE
      // list. The read needs the pairing token and is not audited (Settings polls it while a download
      // runs); each write is one audit line of route metadata, never a path.
      if (pathname === "/api/math") {
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return secure(await mathGet(mathPack));
        }
        if (req.method !== "POST" && req.method !== "DELETE") return text("method not allowed", 405);
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        const { response, attempt } = req.method === "POST" ? await mathStart(mathPack) : await mathRemove(mathPack);
        audit.record({
          action: req.method === "POST" ? "math.download" : "math.remove",
          device: whois(req).device,
          detail: { ...attempt },
        });
        return secure(response);
      }
      // ── The community theme registry (bridge/themes/registry-http.ts, M59 spec 06) ────────────
      // Lead-local like the math pack: neither route reads `?host=` and neither is in the crew's
      // FORWARDABLE list. The read needs the pairing token and is not audited; it answers the host's
      // copy and fetches nothing. The refresh is write-gated, because it makes the host reach out,
      // and is one audit line of route metadata: the outcome and two counts, never the body.
      if (pathname === "/api/themes/registry") {
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return secure(await themeRegistryGet(themeRegistry));
        }
        if (req.method !== "POST") return text("method not allowed", 405);
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        const { response, attempt } = await themeRegistryRefresh(themeRegistry);
        audit.record({ action: "themes.registry.refresh", device: whois(req).device, detail: { ...attempt } });
        return secure(response);
      }
      // ── The host's speech provider (bridge/stt/host-http.ts, ADR 0097) ───────────────────
      // Lead-local like the routes above: neither reads `?host=` and neither is forwardable. The read
      // needs the pairing token and is not audited (Settings reads it when Voice opens). The write is
      // gated like `POST /api/stt`, because it chooses where room audio goes, and is one audit line of
      // route metadata: the choice and the outcome, never a reason's text or a path.
      if (pathname === "/api/stt/host") {
        if (req.method === "GET") {
          const denied = guard(req, cfg, "read", pairingGate);
          if (denied) return denied;
          return secure(await sttHostGet(sttHostDeps));
        }
        if (req.method !== "PUT") return text("method not allowed", 405);
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseSttHostRequest`
          // reads the two fields it needs and refuses anything else.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        // The pairing label, and only that, is kept as "Last changed by": never a token, an address
        // or a proxy header's value (a header names a device for the gate, not for a screen).
        const { response, attempt } = await sttHostPut(sttHostDeps, body, pairedLabel(req, pairingGate));
        audit.record({ action: "stt.host", device: whois(req).device, detail: { ...attempt } });
        return secure(response);
      }
      const sttModelMatch = pathname.match(STT_MODEL_ROUTE);
      if (sttModelMatch && req.method === "GET") {
        // A plain read (ADR 0096 Decision 9): the bytes are public and asking for them changes
        // nothing. The hash is compared with the held file's, never joined into a path.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const { response, attempt } = await modelResponse(whistleDeps, sttModelMatch[1]!, req.signal);
        audit.record({ action: "stt.model.read", device: whois(req).device, detail: { ...attempt } });
        return secure(response);
      }

      // ── Device pairing (bridge/pairing.ts) ───────────────────────────────
      if (pathname === "/api/pair" && req.method === "POST") {
        if (!pairing) return text("pairing unavailable", 503);
        // THE BOOTSTRAP, and the one write-shaped route that is deliberately not write-gated: a
        // device that has never paired holds no token, so gating this on one would make pairing
        // unreachable. It is not ungoverned — `checkAccess(…, "write")` still demands a same-origin
        // `Origin` (so no cross-site page can drive it), and the credential it hands out is worthless
        // without a code the operator read off their own terminal in the last ten minutes, behind a
        // five-attempt counter. The header device gate is skipped for the same reason and with the
        // same reasoning: it answers "is this device allowlisted", which is the question pairing
        // exists to stop asking.
        const gate = checkAccess(req, cfg, "write");
        if (!gate.ok) return text(gate.reason, 403);
        // The outer brake, before the body is read: ten attempts per source address per minute, then
        // 429 with `retry-after`. The five-tries-per-code rule in `pairing.claim` still applies on
        // top of this. The source is the socket address, or the rightmost `x-forwarded-for` entry only
        // when the peer is the loopback front door (an untrusted caller cannot rotate its way out).
        const peer = server.requestIP(req)?.address;
        const source = pairSourceKey(peer, isLoopbackPeer(peer), req.headers.get("x-forwarded-for"));
        const limited = pairLimiter.hit(source);
        if (!limited.allowed) {
          // Audited once per burst, not once per refused request, so a flood cannot fill the trail.
          if (limited.first) audit.record({ action: "pair-refused", detail: { reason: "rate-limited" } });
          return secure(
            new Response("too many pairing attempts, try again in a minute", {
              status: 429,
              headers: { "retry-after": "60" },
            }),
          );
        }
        let body: JsonValue;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parsePairRequest`
          // re-checks every field of it before any of it is used.
          body = (await req.json()) as JsonValue;
        } catch {
          return jsonError(apiError("pairing.bad_request"), 400, req.headers.get("accept-encoding"));
        }
        const parsed = parsePairRequest(body);
        if (!parsed) {
          return jsonError(apiError("pairing.bad_request"), 400, req.headers.get("accept-encoding"));
        }
        let claimed: Awaited<ReturnType<PairingStore["claim"]>>;
        try {
          claimed = await pairing.claim(parsed.code, parsed.label);
        } catch (err) {
          // The registry is there and unreadable: enrolling now would write this one device over the
          // torn file and lose every other. The code stays claimable; the phone retries.
          console.warn(`[pairing] claim deferred: ${errorText(err)}`);
          return pairingUnavailable();
        }
        if (!claimed.ok) {
          // Every failure is one status and one machine-readable reason; the client turns the reason
          // into the sentence that says what to do next. No timing or count is leaked back — the
          // attempts remaining are the operator's business, on the operator's terminal.
          // The `error` string is still the bare reason word it has always been — the catalogue
          // entry for each pairing code IS that word — so `recoverPairFailure` in the web app keeps
          // matching it byte for byte while `code` says the same thing the way every other surface
          // now says it.
          return jsonError(
            apiError(PAIRING_ERROR_CODES[claimed.reason]),
            400,
            req.headers.get("accept-encoding"),
          );
        }
        // Pairing again under an expired device's name replaced that device and revoked its token in
        // the same write (`enrolDevice`, bridge/pairing.ts). The revoke is recorded as one, first.
        if (claimed.replacedExpired) {
          audit.record({
            action: "device.revoke",
            device: parsed.label,
            detail: { label: parsed.label, reason: "expired-replaced" },
          });
          // The expired device's launcher rows go with it (ADR 0094): the new phone under the same
          // name is not the person who added them. Before the watch can see the label come back.
          await forgetDevice(parsed.label, "expired-replaced");
        }
        // One line per pairing, with where the claim came from (the address class, never the address)
        // and the pane `collie pair` ran in. Never the code or the token (bridge/pair-audit.ts).
        audit.record(
          pairAuditEntry(parsed.label, pairRoute(peer, isLoopbackPeer(peer), req.headers.get("x-forwarded-for")), claimed.mintedIn),
        );
        // The ONLY time this token exists outside the requesting device. Nothing stores it here.
        return json({ token: claimed.token, label: parsed.label }, req.headers.get("accept-encoding"));
      }
      // ── Pairing by a request a paired phone approves (ADR 0139, bridge/pair-request.ts) ──
      // Making a request is OPEN, as `POST /api/pair` is and under the same front-door rule: a
      // same-origin `Origin` for a write. It grants nothing alone. A token is minted only on a paired
      // device's tap on the right code, and the creator caps are in the book (3 open, 6 per source in
      // 10 minutes, keyed like the `/api/pair` limiter).
      if (pathname === "/api/pair/request" && req.method === "POST") {
        const gate = checkAccess(req, cfg, "write");
        if (!gate.ok) return text(gate.reason, 403);
        const peer = peerAddress(req);
        const forwardedFor = req.headers.get("x-forwarded-for");
        return secure(
          await pairRequestCreateRoute(pairRequestDeps, {
            source: pairSourceKey(peer, isLoopbackPeer(peer), forwardedFor),
            route: pairRoute(peer, isLoopbackPeer(peer), forwardedFor),
            userAgent: req.headers.get("user-agent"),
          }),
        );
      }
      // The asking browser's poll: open, its credential is the poll secret in a header (never the URL).
      // An unknown id and a wrong secret are the same 404.
      const pairRequestMatch = pathname.match(PAIR_REQUEST_ROUTE);
      if (pairRequestMatch && req.method === "GET") {
        const gate = checkAccess(req, cfg, "read");
        if (!gate.ok) return text(gate.reason, 403);
        return secure(await pairRequestPollRoute(pairRequestDeps, pairRequestMatch[1]!, req.headers.get(POLL_HEADER)));
      }
      // Its cancel: the same secret, the same 404, and the write's `Origin` rule.
      if (pairRequestMatch && req.method === "DELETE") {
        const gate = checkAccess(req, cfg, "write");
        if (!gate.ok) return text(gate.reason, 403);
        return secure(await pairRequestCancelRoute(pairRequestDeps, pairRequestMatch[1]!, req.headers.get(POLL_HEADER)));
      }
      // The approver: a paired device's token with the write right, the trick switch's gate (a read is
      // `device-read`, the same device factors without the write's Origin rule). The host's local
      // credential, an unpaired browser, a header-allowlisted device with no token and a crew forward
      // are all refused here, before the book is asked anything.
      const pairApproveMatch = pathname.match(PAIR_APPROVE_ROUTE);
      if (pairApproveMatch && (req.method === "GET" || req.method === "POST")) {
        const denied = guard(req, cfg, pairApproveGateLevel(req.method), pairingGate);
        if (denied) return denied;
        // The approver's own device: its label for the audit line, and its expiry, which the new device
        // inherits (never longer than the approver's access).
        const approverDevice = pairing?.resolve(bearerToken(req.headers)) ?? null;
        const approverExpiresAt = approverDevice?.expiresAt;
        if (req.method === "GET") return secure(await pairApproveReadRoute(pairRequestDeps, pairApproveMatch[1]!, { approverExpiresAt }));
        let body: JsonValue | undefined;
        try {
          // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseApproveBody` checks every field.
          body = (await req.json()) as JsonValue;
        } catch {
          body = undefined;
        }
        const peer = peerAddress(req);
        return secure(
          await pairApproveAnswerRoute(pairRequestDeps, pairApproveMatch[1]!, body, {
            approver: approverDevice?.label ?? pairedLabel(req, pairingGate) ?? "unknown",
            approverRoute: pairRoute(peer, isLoopbackPeer(peer), req.headers.get("x-forwarded-for")),
            approverExpiresAt,
          }),
        );
      }
      if (pathname === "/api/crew" && req.method === "GET") {
        // Read-level, exactly like `/api/devices` and `/api/config`: this is a report about machines
        // the operator already owns, and it drives nothing. Every field is a fact this process was
        // already holding — the route reads no disk, dials no member, and cannot start a call.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        // 404 for a solo instance AND for a peer, from one closure. A peer is not a front door
        // (ADR 0013), and a solo instance has no crew to describe — the phone's move is the same in
        // both cases, so the refusal is too. Not a 403: nothing was withheld, there is nothing here.
        const body = crewStatus?.() ?? null;
        if (body === null) {
          return jsonError(apiError("crew.not_lead"), 404, req.headers.get("accept-encoding"));
        }
        return json(body, req.headers.get("accept-encoding"));
      }
      // ── Machines: every machine's load, kept by the lead (ADR 0084) ──────
      // Global routes, never forwardable: see `serveMachinesRoute`.
      const machinesAnswer = await serveMachinesRoute(
        req,
        pathname,
        {
          gate: (level) => guard(req, cfg, level, pairingGate),
          device: () => whois(req).device,
          audit: (entry) => audit.record(entry),
        },
        machines,
      );
      if (machinesAnswer !== null) return machinesAnswer;
      if (pathname === "/api/devices" && req.method === "GET") {
        if (!pairing) return text("pairing unavailable", 503);
        // Read-level, and like every read it needs the pairing token (ADR 0086): an unpaired
        // device learns that it is unpaired from the 403 itself. Labels are the operator's own names
        // for their own phones; the token hashes never reach this shape (see toDeviceWire).
        // `enforced` is always true now and stays on the wire for older phones.
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        const token = bearerToken(req.headers);
        let body: DevicesResponseBody;
        try {
          const current = pairing.resolve(token)?.label ?? null;
          // `currentExpired` lets a cold open tell "your pairing expired" from "you never paired"
          // without first having to fail a write. It says nothing the caller's own token did not
          // already prove: it is true only for the holder of that expired token.
          body = {
            enforced: pairing.enforced(),
            current,
            currentExpired: current === null && pairing.expired(token),
            devices: toDeviceWire(pairing.registry(), current),
          };
        } catch {
          // The registry is unreadable. The gate answers that with a 503 already, but the host's CLI
          // is admitted without the registry being asked, and a file can tear between the two reads.
          // The list is not known: an outage, never an empty list.
          return pairingUnavailable();
        }
        return json(body, req.headers.get("accept-encoding"));
      }
      if (pathname === "/api/devices/revoke" && req.method === "POST") {
        if (!pairing) return text("pairing unavailable", 503);
        // A write: revoking is exactly as consequential as typing into a terminal, so it needs a
        // paired device (and the header gate, if configured). Revoking YOURSELF is allowed — that is
        // how a device un-pairs. Revoking the last device leaves a bridge that refuses every route
        // but health and pair (ADR 0086); `collie pair` on the host is the way back in.
        const denied = guard(req, cfg, "write", pairingGate);
        if (denied) return denied;
        let body: unknown;
        try {
          body = await req.json();
        } catch {
          return jsonError(apiError("pairing.bad_request"), 400, req.headers.get("accept-encoding"));
        }
        // SAFETY: `body` is this handler's own `req.json()` output — a JsonValue by construction;
        // `normalizeLabel` refuses anything that is not a usable string.
        const label = normalizeLabel(asJsonRecord(body as JsonValue)?.label);
        if (label === null) {
          return jsonError(apiError("pairing.bad_request"), 400, req.headers.get("accept-encoding"));
        }
        let revoked: boolean;
        try {
          revoked = await pairing.revoke(label);
        } catch {
          // An unreadable registry is not "no such device", and revoking from it would write a torn
          // reading back. Nothing was changed; the phone retries.
          return pairingUnavailable();
        }
        if (!revoked) {
          return jsonError(apiError("device.unknown"), 404, req.headers.get("accept-encoding"));
        }
        // The audit line, the rows that device added from its phone (here and on every crew member,
        // ADR 0094), and the watch told, so it does not report the same label a second time.
        await deviceRevoked(label, whois(req).device);
        let after: DevicesResponseBody;
        try {
          const current = pairing.resolve(bearerToken(req.headers))?.label ?? null;
          // A revoke is a write, so the caller's own token just passed the gate: it is not expired.
          after = { enforced: pairing.enforced(), current, currentExpired: false, devices: toDeviceWire(pairing.registry(), current) };
        } catch {
          return pairingUnavailable();
        }
        return json(after, req.headers.get("accept-encoding"));
      }

      // ── Default closed: an `/api/*` path no route above claimed ─────────
      // It used to fall through to the SPA fallback and answer 200 with the app shell. An unpaired
      // caller never gets here now (`apiFrontGate` refused it before routing, ADR 0086); the read
      // gate stays so this branch is closed on its own too, and a paired caller gets an honest 404.
      if (pathname.startsWith("/api/")) {
        const denied = guard(req, cfg, "read", pairingGate);
        if (denied) return denied;
        return text("not found", 404);
      }

      // ── Reserved for a fronting proxy's sign-in page ─────────────────────
      // `/auth/` is the one path the service worker always passes to the network (web/src/lib/
      // sw-routes.ts), so it is the only address an installed PWA can reach when a proxy in front of
      // the bridge refuses a stale session. Collie never routes it. If a request gets this far, no
      // proxy claimed it — say so, instead of letting the SPA fallback answer with the app shell and
      // leave the operator staring at the UI they were trying to escape.
      if (isReservedAuthPath(pathname)) {
        return cfg.authReturn ? reservedAuthReturn(cfg.basePath) : reservedAuthPlaceholder(cfg.basePath);
      }

      // ── The math engines (ADR 0132) ──────────────────────────────────────
      // From the store's pack of the running version, else `web/dist/math/` beside a source build,
      // else 404, and never the app shell. Static like every other file: no gate, as before.
      if (pathname.startsWith("/math/")) {
        const root = mathServeRoot(mathPack, pathname);
        if (root === null) return text("not found", 404);
        return serveStatic(pathname, req.headers.get("accept-encoding"), root, cfg.basePath);
      }

      // ── Static PWA (with SPA fallback) ───────────────────────────────────
      return serveStatic(pathname, req.headers.get("accept-encoding"), WEB_DIR, cfg.basePath);
  };

  // ── The local door (ADR 0181) ────────────────────────────────────────
  // The answer to a request the door's listener built (bridge/door/listener.ts) and marked. None of the
  // front door's gates runs here, on purpose and by position: the crew surface (its own admission), the
  // TCP peer check (`isLoopbackPeer` reads a null address as loopback, and a door request has no TCP peer,
  // so it must never meet that check), the Access gate, the health route and `apiFrontGate` (the local key's
  // list) belong to the TCP listener. The door's admission was the socket's mode, the kernel's uid and the
  // pane guard; what it may reach is the door's allow-list, asked first here and again in `guard`. Then the
  // deposed page, the door's own health read, the door's rules for a write, and the same routes a phone gets.
  const doorKeys = new DoorKeyReceipts();
  const doorFetch = async (req: Request): Promise<Response> => {
    const caller = doorCallerOf(req);
    if (caller === null) return text("not found", 404);
    const url = new URL(req.url);
    const { pathname } = url;
    if (!isDoorRoute(pathname, req.method)) return text("not found", 404);
    const deposedAnswer = opts.deposed?.(req, url);
    if (deposedAnswer) return secure(deposedAnswer);
    if (pathname === "/api/health") {
      // The same gate every route asks: for a marked door request on its allow-list it lets it through.
      const denied = guard(req, cfg, "read", pairingGate);
      if (denied) return denied;
      const body: DoorHealthBody = {
        ...healthBody(opts.version, crew.mode, opts.surfaceTotals?.() ?? null),
        instance: opts.door?.instance ?? DEFAULT_INSTANCE,
        port: cfg.port,
        bind: cfg.host,
        pid: process.pid,
        caller: { label: caller.label, pid: caller.pid },
      };
      return json(body, req.headers.get("accept-encoding"));
    }
    // Writes through the door reach this instance's own panes only, in this build (round 2 of the review,
    // item 12): a member sees only the lead's crew call, so its audit cannot name the door caller, and an
    // agent in a member's pane on this machine would pass this instance's pane guard. Reads may forward.
    if (doorRouteOf(pathname, req.method)?.write === true && (url.searchParams.get(HOST_PARAM) ?? "") !== "") return doorRefusal("door.local_only");
    const pane = pathname.match(PANE_ROUTE);
    const action = pane?.[2];
    if (pane && req.method === "POST" && (action === "reply" || action === "keys")) {
      const raw = await req.clone().text();
      const fields = asJsonRecord(parseJson(raw)) ?? {};
      const id = fields.id;
      if (typeof id !== "string" || !REQUEST_ID.test(id)) return doorRefusal("door.request_id_required");
      // A reply that submits text, or names a protocol mode, is one Send Protocol request, idempotent by its
      // id there. Raw text (`submit: false`) and a bare Enter are not: on the door they take the receipts keys
      // take. Keys have no receipt on the phone's path either. A retry with the same uid, pane, id and body
      // answers the first 2xx answer and presses nothing; the same id with another body is refused
      // (key-receipts.ts, in memory for ten minutes). The dialog's binding is checked in the keys route
      // (`doorKeysUnbound`).
      const protocol = action === "reply" && ((fields.submit !== false && typeof fields.text === "string" && fields.text !== "") || fields.mode !== undefined);
      if (!protocol) return doorKeys.once({ uid: caller.uid, paneId: pane[1] ?? "", id, body: raw }, () => routes(req, url));
    }
    return routes(req, url);
  };

  opts.door?.ready(doorFetch);

  console.log(`[bridge] listening on http://${cfg.host}:${cfg.port}  (poll ${cfg.pollMs}ms)`);
  if (cfg.basePath !== "/") {
    console.log(
      `[bridge] mounted at ${cfg.basePath} (COLLIE_BASE_PATH) — the app, its assets and /api/* answer under that path` +
        " and at the root; the front door must proxy that path here",
    );
  }
  if (cfg.deviceHeader) {
    console.log(
      `[bridge] per-device auth ON: trusting '${cfg.deviceHeader}', ${cfg.deviceAllowlist.length} device(s) allowlisted`,
    );
  }
  for (const w of startupWarnings(cfg)) console.warn(w);

  return server;
}

/**
 * The security-posture warnings emitted once at startup, as plain strings (each already prefixed
 * `[bridge] WARNING:`). Pure + exported so the exact set that fires for a given {@link Config} is
 * unit-testable without standing up Bun.serve; the bootstrap in {@link startServer} just logs each
 * via `console.warn`. The identity-gate advice forks on {@link Config.skipServe}: behind a reverse
 * proxy the `Tailscale-User-Login` header is never injected, so trustedUser is inert (nag toward
 * COLLIE_DEVICE_HEADER instead), whereas under `tailscale serve` an empty trustedUser is the open
 * door Variant A closes.
 */
export function startupWarnings(cfg: Config): string[] {
  const warnings: string[] = [];
  if (!isLoopbackBindHost(cfg.host)) {
    warnings.push(
      `[bridge] WARNING: bound to ${cfg.host} via COLLIE_ALLOW_NON_LOOPBACK_BIND — the identity, device and same-origin gates are all client-settable on a wide bind, and the peer-address check is off. Whatever fronts this port is now the only control.`,
    );
  }
  if (cfg.deviceHeader && cfg.deviceAllowlist.length === 0) {
    warnings.push(
      `[bridge] WARNING: COLLIE_DEVICE_HEADER set but COLLIE_DEVICE_ALLOWLIST is empty — every device is read-only`,
    );
  }
  if (cfg.skipServe) {
    // Reverse-proxy mode: no tailscale serve injects Tailscale-User-Login, so checkAccess never has
    // an identity to enforce — trustedUser is dead config. Only nag when it's set (a likely mistake).
    if (cfg.trustedUser) {
      warnings.push(
        `[bridge] WARNING: COLLIE_TRUSTED_USER has no effect under COLLIE_SKIP_SERVE=1 — without tailscale serve in front, the Tailscale-User-Login header is never injected. Use COLLIE_DEVICE_HEADER for per-device auth (see docs/deployment.md → Variant C).`,
      );
    }
  } else if (!cfg.trustedUser) {
    warnings.push(
      `[bridge] WARNING: COLLIE_TRUSTED_USER is empty — any tailnet device/user that reaches the bridge is checked by its pairing token alone. Set it to your tailnet login (see README → Variant A).`,
    );
  } else if (cfg.trustedUserOptional) {
    warnings.push(
      `[bridge] WARNING: COLLIE_TRUSTED_USER_OPTIONAL=1 — a request with no Tailscale-User-Login is accepted, so any TAGGED tailnet node (which serve injects no identity for) is checked by its pairing token alone. Unset it outside host-local development.`,
    );
  }
  if (cfg.allowAnyHost) {
    warnings.push(
      `[bridge] WARNING: COLLIE_ALLOW_ANY_HOST=1 — Host-header validation is OFF, so a DNS-rebound page can reach this bridge as if it were same-origin. Unset it and set COLLIE_PUBLIC_HOSTS to the host(s) you serve on.`,
    );
  } else if (
    cfg.publicHosts.length === 0 &&
    cfg.tailscaleHosts.length === 0 &&
    cfg.allowedOrigins.length === 0
  ) {
    warnings.push(
      `[bridge] WARNING: no non-loopback Host is allowed — every request except one addressed to localhost/127.0.0.1 will be rejected with "host not allowed". Set COLLIE_PUBLIC_HOSTS to the exact host(s) you serve on (required behind your own reverse proxy).`,
    );
  }
  return warnings;
}

/** ESC, as a code point: the lint keeps control characters out of regexes, so this is a string. */
const ESC = "\u001b";

/** CSI final byte — anything from `@` to `~` ends the sequence (ECMA-48 §5.4). */
const isCsiFinal = (ch: string): boolean => ch >= "@" && ch <= "~";

/**
 * Drop the escape sequences Herdr's `ansi` read carries — colour and weight only, never cursor moves
 * (see `MuxGrid`) — leaving the characters the operator sees.
 *
 * Written as a scan rather than a regex because a regex for this needs a control character in it,
 * which this repo's lint forbids outright and which the web's own parser (`web/src/lib/ansi.ts`)
 * also avoids: an escape is recognised by its code point.
 */
export function stripSgr(ansiText: string): string {
  let visible = "";
  for (let i = 0; i < ansiText.length; i++) {
    // SAFETY: `i` is inside the string by the loop's own bound, so this is its character.
    const ch = ansiText[i] as string;
    if (ch !== ESC) {
      visible += ch;
      continue;
    }
    // `ESC [` opens a CSI; skip to its final byte. A lone ESC (or the text ending mid-sequence) is
    // dropped: it paints nothing either way.
    let j = i + 1;
    if (ansiText[j] === "[") {
      j += 1;
      // SAFETY: guarded by the bound on `j` in the same condition.
      while (j < ansiText.length && !isCsiFinal(ansiText[j] as string)) j += 1;
    }
    i = j;
  }
  return visible;
}

// A URL that runs to the end of its row, and a row that starts with a URL character. The character
// set is links.ts's stop-set, so the gate and the client's repair (`repairWrapped`) agree on what a
// fragment and its continuation look like: the client adopts nothing across trailing blanks or onto
// a row that opens with whitespace, so neither is worth a read here.
const URL_AT_ROW_END = /https?:\/\/[^\s<>"'`\\{}|^[\]]+\r?$/;
const URL_CHAR_AT_ROW_START = /^[^\s<>"'`\\{}|^[\]]/;

/**
 * Does this grid end a row with an http(s) URL that the next row could continue — that is, might
 * the pane's column edge have cut one?
 *
 * The mirror's autolinker scans one line at a time (`web/src/lib/links.ts`), so a wrapped URL is
 * only ever linked as its first fragment, with a truncated href. Spotting that shape here is what
 * keeps the extra `recent_unwrapped` read off every other poll: it is asked for exactly when there
 * is something the client could repair. A false positive (a URL that happens to end a row above a
 * row of prose) costs one read and repairs nothing.
 */
export function hasSplitUrl(ansiText: string): boolean {
  const rows = stripSgr(ansiText).split("\n");
  return rows.some(
    (row, i) => URL_AT_ROW_END.test(row) && URL_CHAR_AT_ROW_START.test(rows[i + 1] ?? ""),
  );
}

/**
 * What the bridge knows about a pane that its multiplexer may not, for a `recent` read of it
 * (mux/types.ts `MuxReadHint`): `blocked` when the state engine reads the pane as waiting on a
 * person's answer. The engine lifts a pane whose screen shows an ask to `blocked` even when the
 * multiplexer reports `working` (state-engine.ts `liftScreenAsks`), which is the case herdr-core cannot
 * see on its own: pi under a dialog. A pane that stopped on an error (`blockedBy: "error"`) waits on no
 * answer, so it gets no hint and Load older reads its history. `undefined` when the engine knows
 * nothing to add.
 */
export function paneReadHint(
  engine: { current(): { readonly agents: readonly Pick<AgentView, "paneId" | "status" | "blockedBy">[] } },
  paneId: string,
): MuxReadHint | undefined {
  const pane = engine.current().agents.find((agent) => agent.paneId === paneId);
  return pane !== undefined && isQuestionPane(pane) ? { blocked: true } : undefined;
}

/**
 * A `recent` read in the mirror's shape (styling kept), carrying the bridge's hint when it has one
 * and the purpose when it is `older`. A request without `purpose` is a `poll` (mux/types.ts
 * `MuxGridRequest.purpose`), so the mirror's refresh and the bridge's own checks leave it out.
 */
export function recentRead(lines: number, hint: MuxReadHint | undefined, purpose: MuxReadPurpose = "poll"): MuxGridRequest {
  const base = { scope: "recent", lines, styling: "preserve" } as const;
  const hinted: MuxGridRequest = hint === undefined ? base : { ...base, hint };
  return purpose === "older" ? { ...hinted, purpose } : hinted;
}

/**
 * The query word with which the phone's Load older asks for the rows above the screen:
 * `GET /api/pane/:id?lines=N&purpose=older`. Any other value, or none, is the mirror's poll.
 */
export const PANE_READ_PURPOSE_PARAM = "purpose";

/**
 * The query word with which a narrow client opts in to `logicalText` (soft wraps undone, SGR styling
 * kept) on every read when the multiplexer implements `readLogicalText`:
 * `GET /api/pane/:id?logical=1`. Without it, `logicalText` is sent (SGR-stripped) only when the grid
 * shows a split URL (`hasSplitUrl`).
 */
export const PANE_READ_LOGICAL_PARAM = "logical";

export async function readPane(
  herdr: MuxAdapter,
  cfg: Config,
  paneId: string,
  url: URL,
  req: Request,
  hint?: MuxReadHint,
): Promise<Response> {
  const linesParam = Number.parseInt(url.searchParams.get("lines") ?? "", 10);
  // Clamp to a sane ceiling — don't trust the client (or Herdr) to bound an enormous read.
  const lines =
    Number.isFinite(linesParam) && linesParam > 0
      ? Math.min(linesParam, MAX_READ_LINES)
      : cfg.readLines;
  try {
    // "ansi" so the client can render a faithful, colored terminal mirror. It is also, as far as we
    // have probed, why this read leaves the operator's terminal alone: a `recent` read only harvests
    // an alt-screen pane — scrolling it up and back — in `text` format. `lines` here is whatever the
    // web app asked for (600 for the history view), well past any pane's height, so switching this
    // to `strip` would move someone's screen on every revalidate — see the adapter's `readGrid`.
    // `hint` is the state engine's word on the pane (paneReadHint): a pane it reads as blocked gets
    // no history read on herdr-core, whose history reads hold the terminal's keys. `purpose=older`
    // is the phone's Load older; every other read is the mirror's poll, which herdr-core answers from
    // the screen alone.
    const purpose: MuxReadPurpose = url.searchParams.get(PANE_READ_PURPOSE_PARAM) === "older" ? "older" : "poll";
    const wantLogical = url.searchParams.get(PANE_READ_LOGICAL_PARAM) === "1";
    const read = await herdr.readGrid(paneId, recentRead(lines, hint, purpose));
    if (!read.ok) {
      // A pane with no screen (a durable agent's conversation) is not a failed read: the request asks
      // for a thing this pane does not have. A client reads the 409 and its code, and the 502 stays
      // for a read that failed.
      if (read.reason === "unsupported") {
        return json(
          { ok: false, ...apiError("pane.no_screen", { capability: "paneGrid" }) } satisfies ActionResponse,
          req.headers.get("accept-encoding"),
          409,
        );
      }
      return text(`${herdr.mux} read failed: ${read.detail}`, 502);
    }
    // A URL the pane's column edge cut in two is the one thing the mirror cannot repair on its own,
    // and the repair needs the same rows with soft wraps undone. Ask for them when the grid shows
    // such a URL, or when a narrow client explicitly opted in (`?logical=1`) — this is a second
    // round trip, and a multiplexer without the source has nothing to give. Same `lines` and the
    // same escape-carrying form as the grid read above, so a read that would move the operator's
    // screen here is the one `readGrid` already refuses.
    const logical =
      herdr.readLogicalText !== undefined && (wantLogical || hasSplitUrl(read.value.text))
        ? await herdr.readLogicalText(paneId, lines)
        : undefined;
    const data = paneReadResponse(
      paneId,
      read.value,
      logical?.ok ? (wantLogical ? logical.value : stripSgr(logical.value)) : undefined,
      cfg.redact,
    );
    // ETag is derived from the serialised body — if content hasn't changed the client gets a 304
    // and skips the whole transfer (the big win on a cellular link).
    const bodyStr = JSON.stringify(data);
    const etag = computeEtag(bodyStr);
    // Tag pane polls too (both the 304 and the full body), so a client that only has a pane open —
    // not the home snapshot — still observes a live rebuild between polls.
    const build = await buildId();
    if (notModified(req.headers.get("if-none-match"), etag)) {
      // RFC 7232 §4.1: 304 MUST echo the ETag; body MUST be empty.
      return withBuildHeader(
        secure(
          new Response(null, {
            status: 304,
            headers: { etag, "cache-control": "no-store" },
          }),
        ),
        build,
      );
    }
    return withBuildHeader(
      secure(gzipJsonResponse(data, req.headers.get("accept-encoding"), { etag })),
      build,
    );
  } catch (err) {
    return text(`${herdr.mux} read failed: ${errorText(err)}`, 502);
  }
}

/**
 * Map a multiplexer's grid to the REST response body. Pure + exported so the `revision` passthrough
 * (the client's prompt-select race guard depends on it) is covered by the bridge unit tests without
 * standing up Bun.serve / a socket.
 *
 * THE MIRROR'S ONE CHOKE POINT for secrets: every pane read the phone gets is built here, so this is
 * where `redact` (`COLLIE_REDACT`, default on) masks them (bridge/redact.ts). The mask is the same
 * width as what it hides and every escape stays where it was, so the grid's columns and colours hold.
 * The ETag is hashed over the masked body, so a masked screen is still a 304 when nothing moved.
 */
export function paneReadResponse(
  paneId: string,
  read: MuxGrid,
  logicalText?: string,
  redact = false,
): PaneReadResponse {
  const body: PaneReadResponse = {
    paneId,
    text: read.text,
    truncated: read.truncated,
    revision: read.revision,
  };
  // Absent, never empty, when there is nothing to repair: the ETag is computed over this body, so an
  // always-present key would invalidate every client's cached copy once for no gain.
  if (logicalText !== undefined) body.logicalText = logicalText;
  // Same rule: only a Load older the multiplexer answered without older rows carries it.
  if (read.olderNote !== undefined) body.olderNote = read.olderNote;
  // The same mask a crew lead puts on a member's mirror (bridge/answer-mask.ts).
  return redact ? maskPaneRead(body) : body;
}

/**
 * Parse the history page params. Pure + exported so the clamping is unit-tested without Bun.serve.
 * `before` is an opaque cursor (a turn's uuid) that only ever reaches an in-memory `findIndex`, so it
 * needs no validation beyond length — it never touches the filesystem.
 */
/** One page request off the query string: a clamped size and an optional opaque cursor. */
export type HistoryParams = { limit: number; before?: string };

export function historyParams(url: URL): HistoryParams {
  const raw = Number.parseInt(url.searchParams.get("limit") ?? "", 10);
  const limit =
    Number.isFinite(raw) && raw > 0 ? Math.min(raw, MAX_HISTORY_LIMIT) : DEFAULT_HISTORY_LIMIT;
  const before = url.searchParams.get("before");
  const params: HistoryParams = { limit };
  // Assigned, never conditionally spread: an absent/oversized cursor must leave the key OFF, which
  // is what the store reads as "newest page".
  if (before && before.length <= 100) params.before = before;
  return params;
}

/** How many rows of the pane a discovery screen read asks for. The viewport, so this is a ceiling. */
const DISCOVERY_SCREEN_LINES = 200;

/**
 * The pane's visible text for journal discovery, as a thunk ({@link PaneScreen}).
 *
 * The SAME read the state engine makes for a Claude session name: `viewport` with styling kept, so
 * it never scrolls an alt-screen pane the way a `recent` read in `strip` form can (see the adapter's
 * `readGrid`), then the escapes are dropped here because discovery reads characters, not colour. A
 * failed or declined read is null, which a discovering adapter reads as "nothing to go on". Memoised
 * so one route call is at most one read however often an adapter asks.
 */
export function paneScreen(mux: Pick<MuxAdapter, "readGrid">, paneId: string): PaneScreen {
  let read: Promise<string | null> | undefined;
  return () => {
    read ??= mux
      .readGrid(paneId, { scope: "viewport", lines: DISCOVERY_SCREEN_LINES, styling: "preserve" })
      .then((r) => (r.ok ? stripSgr(r.value.text) : null))
      .catch(() => null);
    return read;
  };
}

/**
 * The pane's foreground argv for session discovery. One socket round trip, which the chat route
 * pays per poll — same cadence discovery itself already runs at. Absent adapter support, a
 * refusal, or a throw all read as "no hint": discovery falls back to its cwd walk, exactly as
 * before this call existed.
 */
export async function discoverProcesses(
  mux: Pick<MuxAdapter, "foregroundProcesses">,
  paneId: string,
): Promise<readonly ForegroundProcess[] | undefined> {
  if (mux.foregroundProcesses === undefined) return undefined;
  try {
    const result = await mux.foregroundProcesses(paneId);
    return result.ok ? result.value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The hints a pane's journal discovery gets, or none when it has nothing to discover: an adapter
 * that cannot discover, or a pane that already reports its session. The foreground argv costs one
 * socket round trip, so it is fetched only here, only for a pane that can use it. The screen is a
 * thunk and costs nothing until an adapter reads it.
 */
export async function discoveryHints(
  adapter: JournalAdapter,
  pane: AgentView,
  mux: Pick<MuxAdapter, "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
): Promise<DiscoverHints | undefined> {
  // A reported session is never discovered, so the foreground argv would buy nothing.
  if (adapter.discover === undefined || pane.agentSession !== undefined) return undefined;
  const hints: DiscoverHints = {
    agent: journalAgentOf(pane),
    screen: paneScreen(mux, paneId),
    processes: await discoverProcesses(mux, paneId),
  };
  // The labels come from the last snapshot and cost no call. Which key a journal reads is its own.
  const labels = mux.paneLabels?.(paneId);
  if (labels === undefined) return hints;
  return { ...hints, labels };
}

/**
 * Another pane running `adapter`'s harness sits in `pane`'s folder. A harness counts under any name
 * its adapter answers to (`AGENT_ALIASES`): an `omp` pane and a `pi` pane write the same log format,
 * and one adapter's folder walk would find either's session.
 */
async function sharesFolder(adapter: JournalAdapter, pane: AgentView, panes: readonly AgentView[]): Promise<boolean> {
  for (const other of panes) {
    if (other.paneId === pane.paneId || journalAgentName(other.agent) !== adapter.agent) continue;
    if (other.cwd === pane.cwd) return true;
    if (adapter.sharedFolderBlind !== true || !isAbsolute(pane.cwd) || !isAbsolute(other.cwd)) continue;
    const [panePath, otherPath] = await Promise.all([realpathOf(pane.cwd).catch(() => null), realpathOf(other.cwd).catch(() => null)]);
    if (panePath !== null && otherPath !== null && isInside(HOST, panePath, otherPath) && isInside(HOST, otherPath, panePath)) return true;
  }
  return false;
}

/**
 * The chat route's `detail` for a pane that resolved no session: `shared-folder` when the adapter
 * refuses a shared folder and this pane shares one, so the phone can say why and how to fix it
 * (#508). Read only after {@link journalRefOf} answered null; a pane that reports a session never
 * reaches discovery, so it never earns this.
 */
export async function noSessionDetail(
  adapter: JournalAdapter,
  pane: AgentView,
  panes: readonly AgentView[],
): Promise<"shared-folder" | undefined> {
  if (pane.agentSession !== undefined || adapter.sharedFolderBlind !== true) return undefined;
  return (await sharesFolder(adapter, pane, panes)) ? "shared-folder" : undefined;
}

/**
 * The session a pane's journal routes read: the reported ref (corrected by an adapter that knows its
 * multiplexer can keep a stale one, while the pane still runs that harness), else a discovered one.
 *
 * `hints` goes to discovery untouched: the screen is a thunk the adapter may call, never a read made
 * here, so a discovering adapter that keys on the folder alone costs no multiplexer call, and the
 * foreground argv is already resolved by the caller (see {@link discoveryHints}), so this function
 * passes it through and never fetches. The one hint added here is `shared`, when another pane runs
 * the same harness in the same folder: the panes list is this function's, not the caller's.
 */
export async function journalRefOf(
  adapter: JournalAdapter,
  pane: AgentView,
  panes: readonly AgentView[],
  hints?: DiscoverHints,
): Promise<AgentSessionRef | null> {
  const reported = pane.agentSession;
  // Another pane running the same harness in the same folder: whatever a folder walk finds there
  // could be that pane's session.
  const neighbour = await sharesFolder(adapter, pane, panes);
  if (reported === undefined) {
    // Discovery hears about the neighbour, so a folder-keyed adapter answers no session rather than
    // the neighbour's (#508). The flag rides only when true; otherwise the hints pass untouched.
    const told: DiscoverHints | undefined = neighbour ? { ...hints, shared: true } : hints;
    return (await adapter.discover?.(pane.cwd, told)) ?? null;
  }
  if (adapter.reconcile === undefined || pane.agent !== adapter.agent) return reported;
  // A fresh pane's row may not be written yet; with a neighbour, the one live session found in the
  // folder could be that pane's, so the reported ref stands.
  if (neighbour) return reported;
  return adapter.reconcile(reported, pane.cwd);
}

/**
 * GET /api/pane/:id/history — the conversation history the pane's terminal cannot provide.
 *
 * The session ref is resolved HERE, from the live snapshot, keyed by pane id — the client never sends
 * one. That is the whole safety story for a route that reads files: the only client-controlled inputs
 * are a pane id (a Map lookup) and an opaque cursor (an array lookup). Which harness knows how to
 * read the log is the registry's decision, so this route stays agent-agnostic.
 */
export async function paneHistory(
  cfg: Config,
  journals: Record<string, JournalAdapter> | null,
  transcripts: TranscriptStore | null,
  engine: StateEngine,
  mux: Pick<MuxAdapter, "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
  url: URL,
  req: Request,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  const unavailable = (reason: "disabled" | "no-session" | "no-log") =>
    json({ paneId, available: false, reason } satisfies PaneHistoryResponse, accept);

  if (!cfg.transcript || transcripts === null || journals === null) return unavailable("disabled");

  const { agents, shellPanes } = engine.current();
  const panes = [...agents, ...shellPanes];
  const pane = panes.find((a) => a.paneId === paneId);
  if (pane === undefined) return unavailable("no-session");
  // An agent with no adapter has no journal. Same answer — the UI shouldn't distinguish "this
  // harness isn't supported" from "this pane never started one"; both mean there's nothing to show.
  // NOT `pane.agent`: a pane whose agent EXITED reads as a shell, and the harness that wrote the ref
  // is the only thing that can key its journal adapter. A live pane answers `agent` exactly as it
  // always did — see `journalAgentOf`.
  const adapter = adapterFor(journals, journalAgentOf(pane));
  if (adapter === undefined) return unavailable("no-session");
  // The ref the pane reported — or, for an adapter that finds its own (Muse, whose panes Herdr
  // never reports one for), the discovered one. Either way an ordinary id ref from here on:
  // discovery widens WHICH panes answer, never how an answer is read. A shell, or a harness whose
  // integration isn't installed, still names nothing discoverable: no-session, an ordinary answer
  // rather than an error.
  const ref = await journalRefOf(adapter, pane, panes, await discoveryHints(adapter, pane, mux, paneId));
  if (ref === null) return unavailable("no-session");

  try {
    const read = await transcripts.page(adapter, ref, historyParams(url));
    if (read === null) return unavailable("no-log");
    // Secrets are masked here, after the store, so the cached parse stays the log's own words and a
    // `COLLIE_REDACT` change needs no cache flush (bridge/redact.ts).
    const page = cfg.redact ? maskHistoryPage(read) : read;
    return json({ paneId, available: true, ...page } satisfies PaneHistoryResponse, accept);
  } catch (err) {
    return text(`transcript read failed: ${errorText(err)}`, 502);
  }
}

/** The page a durable history route asks for: `after` as sent, `limit` a whole number, else none. */
function durablePageOf(url: URL): MuxHistoryPage {
  const page: { -readonly [K in keyof MuxHistoryPage]: MuxHistoryPage[K] } = {};
  const after = url.searchParams.get("after");
  if (after !== null && after !== "") page.after = after;
  const limit = url.searchParams.get("limit");
  if (limit !== null && /^[1-9]\d{0,5}$/.test(limit)) page.limit = Number(limit);
  return page;
}

/**
 * GET /api/durable/conversations: the program's own list of its conversations, open and closed, newest first
 * (M53 spec 11, WIRE.md 7.16). The program keeps the record and serves it; the bridge only cleans it and names
 * the pane of an open one. An adapter without `listConversations` (every multiplexer but a durable program)
 * answers `unsupported`, an ordinary answer.
 */
export async function durableConversations(
  herdr: Pick<MuxAdapter, "listConversations">,
  url: URL,
  req: Request,
  redact: boolean,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  if (herdr.listConversations === undefined) {
    return json({ available: false, reason: "unsupported" } satisfies DurableConversationsResponse, accept);
  }
  const read = await herdr.listConversations(durablePageOf(url));
  if (!read.ok) {
    const reason = read.reason === "unsupported" ? "unsupported" : "unreachable";
    return json({ available: false, reason, detail: read.detail } satisfies DurableConversationsResponse, accept);
  }
  // A title and a subtitle are the program's words, masked like a pane's title (bridge/redact.ts).
  const items = read.value.items.map((row): DurableConversationRow => {
    const out: DurableConversationRow = { ...row, title: redact ? redactText(row.title) : row.title };
    if (row.subtitle !== undefined) out.subtitle = redact ? redactText(row.subtitle) : row.subtitle;
    return out;
  });
  const body: DurableConversationsResponse = read.value.next === undefined ? { available: true, items } : { available: true, items, next: read.value.next };
  return json(body, accept);
}

/**
 * GET /api/durable/conversation/:id/items: one conversation, oldest first, read from the PROGRAM (M53 spec 11).
 * The bridge's pane log is a cache for a live pane's Chat; a closed conversation is read here, never from it.
 * Each item is read by the durable journal's own reducer, as a log row, so it draws exactly as Chat draws it.
 */
export async function durableConversationItems(
  herdr: Pick<MuxAdapter, "conversationItems">,
  id: string,
  url: URL,
  req: Request,
  redact: boolean,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  if (herdr.conversationItems === undefined) {
    return json({ available: false, reason: "unsupported" } satisfies DurableConversationItemsResponse, accept);
  }
  const read = await herdr.conversationItems(id, durablePageOf(url));
  if (!read.ok) {
    const reason = read.reason === "unsupported" ? "unsupported" : read.reason === "gone" ? "gone" : "unreachable";
    return json({ available: false, reason, detail: read.detail } satisfies DurableConversationItemsResponse, accept);
  }
  // An item without its own stamp takes the start of the epoch, as a log row without one would: never "now",
  // which would date a closed conversation to the moment it was opened.
  const rows = read.value.items.map((item) => JSON.stringify({ k: "item", at: item.ts ?? new Date(0).toISOString(), item }));
  const entries = parseDurableLog(rows.length === 0 ? "" : `${rows.join("\n")}\n`);
  const page = { entries };
  const masked = redact ? maskHistoryPage(page) : page;
  const body: DurableConversationItemsResponse =
    read.value.next === undefined
      ? { available: true, id, entries: masked.entries, more: false }
      : { available: true, id, entries: masked.entries, next: read.value.next, more: read.value.more };
  return json(body, accept);
}

/**
 * POST /api/durable/conversation/:id/reopen: ask the program to show a closed conversation again (M53 spec 11).
 * No body: the id is in the path, and the adapter mints the request id. One POST, never retried.
 */
export async function reopenConversation(
  herdr: Pick<MuxAdapter, "reopenConversation" | "refresh">,
  engine: Pick<StateEngine, "pokeNow">,
  id: string,
  req: Request,
  audit: Pick<AuditLog, "record">,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  const reopened =
    herdr.reopenConversation === undefined
      ? muxUnsupported("reopenConversation", "This multiplexer keeps no closed conversations to bring back.")
      : await herdr.reopenConversation(id);
  if (!reopened.ok) {
    return json({ ok: false, ...apiError("durable.reopen_failed", { reason: reopened.detail }) } satisfies ReopenConversationResponse, ae);
  }
  audit.record({ action: "durable.reopen", session, device, detail: { id } });
  await settleTopology(herdr, engine);
  const paneId = reopened.value.paneId;
  return json((paneId === undefined ? { ok: true } : { ok: true, paneId }) satisfies ReopenConversationResponse, ae);
}

/**
 * GET /api/pane/:id/subagent/:agentId — one Claude subagent's own transcript log, read on demand.
 */
async function paneSubagent(
  cfg: Config,
  journals: Record<string, JournalAdapter> | null,
  engine: StateEngine,
  mux: Pick<MuxAdapter, "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
  agentId: string,
  req: Request,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  const unavailable = () => json({ paneId, agentId, available: false }, accept);
  if (!cfg.transcript || journals === null) return unavailable();
  const { agents, shellPanes } = engine.current();
  const panes = [...agents, ...shellPanes];
  const pane = panes.find((a) => a.paneId === paneId);
  if (pane === undefined) return unavailable();
  const adapter = adapterFor(journals, journalAgentOf(pane));
  if (adapter === undefined) return unavailable();
  const ref = await journalRefOf(adapter, pane, panes, await discoveryHints(adapter, pane, mux, paneId));
  if (ref === null) return unavailable();
  try {
    const read = await readClaudeSubagent(adapter, ref, agentId);
    if (read === null) return unavailable();
    const masked = cfg.redact ? maskHistoryPage(read) : read;
    const data = {
      paneId,
      agentId,
      available: true,
      entries: masked.entries,
      fileTruncated: masked.fileTruncated,
    };
    const etag = computeEtag(JSON.stringify(data));
    if (notModified(req.headers.get("if-none-match"), etag)) {
      return secure(
        new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } }),
      );
    }
    return secure(gzipJsonResponse(data, accept, { etag }));
  } catch (err) {
    return text(`subagent read failed: ${errorText(err)}`, 502);
  }
}

/** The snapshot cache's key for one pane of one session (`PinKeys`). */
function pinPaneKey(runtime: string, pane: AgentView): string {
  return `${runtime}\u0000${pane.paneId}`;
}

/**
 * The session the pins of a pane hang on (M90), as {@link resolvePinSession} resolves it. The entries come
 * from the same parsed log the History route pages (`TranscriptStore.cached`), so the lookup reaches back
 * past the live window to as far as the store reads, and is the same for every harness. `resolved` hears
 * the key the route used, for the snapshot's badge. Null for a pane with no journal session.
 */
async function pinsJournal(
  cfg: Config,
  journals: Record<string, JournalAdapter> | null,
  transcripts: TranscriptStore | null,
  engine: StateEngine,
  mux: Pick<MuxAdapter, "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
  resolved: (pane: AgentView, key: string | null) => void,
): Promise<PinsSession | null> {
  if (transcripts === null) return null;
  const found = await resolvePinSession(cfg, journals, engine, mux, paneId);
  if (found === null) return null;
  const { adapter, ref, key } = found;
  resolved(found.pane, key);
  return {
    key,
    entries: async () => {
      try {
        return (await transcripts.cached(adapter, ref))?.entries ?? null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * The pin session of a pane: the one key function. The pane from the live snapshot, the adapter by the
 * agent that wrote the log, the ref `journalRefOf` settles on, filed as `pinSessionKey`. The pins route
 * resolves with it, and so does the snapshot's background refresh (`PinKeys`), so the badge and the list
 * cannot name two sessions. Null for a pane with no journal session: a shell, a harness with no reader,
 * no ref found.
 */
export async function resolvePinSession(
  cfg: Pick<Config, "transcript">,
  journals: Record<string, JournalAdapter> | null,
  engine: { current(): { readonly agents: readonly AgentView[]; readonly shellPanes: readonly AgentView[] } },
  mux: Pick<MuxAdapter, "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
): Promise<{ pane: AgentView; adapter: JournalAdapter; ref: AgentSessionRef; key: string } | null> {
  if (!cfg.transcript || journals === null) return null;
  const { agents, shellPanes } = engine.current();
  const panes = [...agents, ...shellPanes];
  const pane = panes.find((a) => a.paneId === paneId);
  if (pane === undefined) return null;
  const adapter = adapterFor(journals, journalAgentOf(pane));
  if (adapter === undefined) return null;
  const ref = await journalRefOf(adapter, pane, panes, await discoveryHints(adapter, pane, mux, paneId));
  if (ref === null) return null;
  return { pane, adapter, ref, key: pinSessionKey(adapter.agent, ref) };
}

/** A pins answer as the Response the phone reads. Refusals are `{ error, code }` JSON, a bad request plain text. */
function pinsResponse(answer: PinsAnswer, acceptEncoding: string | null): Response {
  if (answer.status === 204) return secure(new Response(null, { status: 204 }));
  if ("text" in answer) return text(answer.text, answer.status);
  if (answer.status === 404 || answer.status === 409) return jsonError(answer.body, answer.status, acceptEncoding);
  return json(answer.body, acceptEncoding, answer.status);
}

/**
 * GET /api/pane/:id/chat — what is new in the pane's session since the client last looked.
 *
 * The same log `history` reads and the same safety story: the session ref is resolved HERE from the
 * live snapshot, keyed by pane id, so the only client-controlled inputs are that pane id (a `Map`
 * lookup), two position tokens of digits (journal/live.ts), and a turn's `uuid`, which only ever
 * reaches an in-memory `findIndex`. No path, no cursor with a path inside it.
 *
 * `?before=` is the one branch that reads the disk widely, and it reads it through the SAME
 * `TranscriptStore` the History route uses — so a "load older" tap after a History visit is a cache
 * hit, not a second 32 MB read.
 *
 * ── THE ETAG IS HASHED OVER THE BODY, NOT COMPOSED FROM ITS FIELDS ───────────
 * Spec 08 sketched a tag over `(gen, head, lastChangedSeq)`. A hash of the serialised body is
 * strictly better and costs the same: it cannot drift from what was actually sent, and it varies with
 * the REQUEST as well as the window — two clients at different revisions ask for different answers,
 * and a field-composed tag would hand them the same validator. An unchanged poll re-serialises to the
 * same bytes (an empty `upserts` and three unmoved positions), so it is a 304 either way, which is
 * the requirement.
 *
 * `queuedOf` lists the pane's open queued sends from the session's Send Protocol (ADR 0122), absent
 * with the protocol off. Unmasked here; the window answer is masked whole below.
 */
export async function paneChat(
  cfg: Config,
  journals: Record<string, JournalAdapter> | null,
  live: LiveWindows | null,
  engine: StateEngine,
  mux: Pick<MuxAdapter, "capabilities" | "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
  url: URL,
  req: Request,
  queuedOf?: (paneId: string) => readonly ReceiptQueued[],
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  const unavailable = (reason: "disabled" | "no-session" | "no-log", detail?: "shared-folder") =>
    json(
      (detail === undefined ? { paneId, available: false, reason } : { paneId, available: false, reason, detail }) satisfies PaneChatResponse,
      accept,
    );

  if (!cfg.transcript || live === null || journals === null) return unavailable("disabled");

  const { agents, shellPanes } = engine.current();
  const panes = [...agents, ...shellPanes];
  const pane = panes.find((a) => a.paneId === paneId);
  // Identical to the history route's reading, and deliberately the same words: a pane with no session
  // and a harness with no adapter are both "nothing to show", never an error. `journalAgentOf` rather
  // than `pane.agent`, so a pane whose agent EXITED still reads the journal that agent wrote.
  if (pane === undefined) return unavailable("no-session");
  const adapter = adapterFor(journals, journalAgentOf(pane));
  if (adapter === undefined) return unavailable("no-session");
  // The reported ref, or the discovered one — the history route's rule, word for word. Discovery
  // runs per poll here, a bounded newest-first walk that costs milliseconds in the common case;
  // the resolved path below is what the live window holds.
  const ref = await journalRefOf(adapter, pane, panes, await discoveryHints(adapter, pane, mux, paneId));
  if (ref === null) return unavailable("no-session", await noSessionDetail(adapter, pane, panes));

  const params = chatParams(url);
  try {
    const read =
      params.before === undefined
        ? await live.window(adapter, ref, params, queuedOf?.(paneId) ?? [])
        : await live.older(adapter, ref, params.before, params.limit, params.turns);
    if (read === null) return unavailable("no-log");
    // Masked before the ETag is hashed, so the tag describes what was actually sent (bridge/redact.ts).
    const body = chatBodyForMux(cfg.redact ? maskChatBody(read) : read, mux.capabilities);
    const data = { paneId, available: true, ...body } satisfies PaneChatResponse;
    const etag = computeEtag(JSON.stringify(data));
    if (notModified(req.headers.get("if-none-match"), etag)) {
      // RFC 7232 §4.1: 304 MUST echo the ETag; body MUST be empty.
      return secure(
        new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } }),
      );
    }
    return secure(gzipJsonResponse(data, accept, { etag }));
  } catch (err) {
    return text(`transcript read failed: ${errorText(err)}`, 502);
  }
}

/**
 * The chat answer as THIS pane's multiplexer can act on it.
 *
 * `sendQueuedNow` is the harness naming its key (journal/types.ts), and only the multiplexer knows
 * whether it can deliver that key as itself. tmux and zellij deliver `ctrl+Enter` as a plain Enter
 * (mux/keys.ts `EXTENDED_ONLY_CHORDS`), and Enter submits a draft in Claude Code's input box, so a
 * "Send now" button there would send the draft instead. The field is dropped, whole, when any of its
 * keys is undeliverable (`keysDeliverable`): the phone reads an absent field as "no button". Asked as
 * a capability fact, never by the multiplexer's name. Static per bridge, so it never moves the ETag.
 */
export function chatBodyForMux(
  body: ChatBody,
  mux: Pick<MuxCapabilityDeclaration, "supports" | "unsupportedKeys">,
): ChatBody {
  if (body.page === "older") return body;
  let out: ChatWindowBody = body;
  if (out.sendQueuedNow !== undefined && !keysDeliverable(mux, out.sendQueuedNow)) {
    const { sendQueuedNow: _undeliverable, ...rest } = out;
    out = rest;
  }
  // The take-back's keys (ADR 0122, the 2026-11-22 addendum) by the same rule: no Edit where the key cannot go.
  if (out.dequeueQueued !== undefined && !keysDeliverable(mux, out.dequeueQueued)) {
    const { dequeueQueued: _undeliverable, ...rest } = out;
    out = rest;
  }
  return out;
}

/**
 * What a take-back on this pane needs of its journal (ADR 0122, the 2026-11-22 addendum): the harness's
 * dequeue keys, a reader of the session's queue that reads the log again on each call, and whether a text
 * may travel in the answer as it is. Null when the pane has no journal that declares a dequeue key, or when
 * the multiplexer cannot deliver that key, the same filter `chatBodyForMux` applies to the chat answer's
 * `dequeueQueued`, so the route refuses exactly where the phone shows no Edit. The session ref is resolved
 * as the chat route resolves it.
 */
export async function paneDequeueAsk(
  cfg: Config,
  journals: Record<string, JournalAdapter> | null,
  live: LiveWindows | null,
  engine: StateEngine,
  mux: Pick<MuxAdapter, "capabilities" | "readGrid" | "foregroundProcesses" | "paneLabels">,
  paneId: string,
): Promise<DequeueAsk | null> {
  if (!cfg.transcript || live === null || journals === null) return null;
  const { agents, shellPanes } = engine.current();
  const panes = [...agents, ...shellPanes];
  const pane = panes.find((a) => a.paneId === paneId);
  if (pane === undefined) return null;
  const adapter = adapterFor(journals, journalAgentOf(pane));
  const dequeue = adapter?.dequeue;
  if (adapter === undefined || dequeue === undefined || !keysDeliverable(mux.capabilities, dequeue.keys)) return null;
  const ref = await journalRefOf(adapter, pane, panes, await discoveryHints(adapter, pane, mux, paneId));
  if (ref === null) return null;
  const journal: DequeueJournal = () => live.queueNow(adapter, ref);
  // A text this bridge would mask on the wire cannot come back as it is: the take-back refuses before its key.
  return { keys: dequeue.keys, journal, sendable: (words) => !cfg.redact || redactText(words) === words };
}

/** The snapshot a Changes route reads its root off. The state engine is one. */
export interface ChangesSnapshotSource {
  current(): RootSnapshot;
}

/**
 * One pane's workspace root, or `null` when there is none — or when the pane's own folder sits
 * outside it, in which case that root is another pane's picture (#509, {@link rootForPane}).
 * Resolved off the live snapshot on every read, so a pane that `cd`s elsewhere is re-rooted by its
 * folder at read time. The pure rule is string-only, so before a root is discarded the disk is
 * asked: two spellings of one folder that differ by a symlink (`/tmp` vs `/private/tmp`, an 8.3
 * name on Windows) keep their workspace root.
 */
async function paneWorkspaceRoot(found: ReturnType<typeof rootOfWorkspace>, cwd: string): Promise<string | null> {
  const root = found?.root ?? null;
  if (root === null) return null;
  if (rootForPane(root, cwd) !== null) return root;
  const [realCwd, realRoot] = await Promise.all([realpath(cwd).catch(() => null), realpath(root).catch(() => null)]);
  return realCwd !== null && realRoot !== null && rootForPane(realRoot, realCwd) !== null ? root : null;
}

/**
 * GET /api/pane/:id/changes — what changed under the pane's WORKSPACE folder since the last commit
 * (ADR 0065). The root is bridge/changes-root.ts's rule over the live snapshot; when the workspace
 * has no narrow enough folder, the pane's own cwd is the root, as it was before, and past the bound
 * only for a caller with the Files right (`scope.wide`, ADR 0150). A pane whose own
 * folder is outside that root likewise reads its own folder, bounded (#509): an empty list when it
 * holds no repo, `no-folder` when it is too wide to scan — never the workspace's repo.
 *
 * The folder comes off the live snapshot, keyed by pane id; the client never sends one. With
 * `?repo=&path=` the answer is one file's diff, and bridge/changes.ts serves it only for a repo its
 * own discovery returns and a path git listed there. With `?view=commit&repo=` it is that repo's
 * last commit (HEAD), and with `&path=` one file of it, under the same rule.
 */
export async function paneChanges(
  engine: ChangesSnapshotSource,
  paneId: string,
  url: URL,
  req: Request,
  scope: ChangesScope,
  redact = true,
): Promise<Response> {
  const { home } = scope;
  const accept = req.headers.get("accept-encoding");
  const params = changesParams(url);
  const snap = engine.current();
  const pane = [...snap.agents, ...snap.shellPanes].find((a) => a.paneId === paneId);
  const wantsDiff = params.repo !== null || params.path !== null;
  if (!pane) {
    return wantsDiff
      ? json({ paneId, available: false, reason: "no-pane" } satisfies PaneChangeDiffResponse, accept)
      : json({ paneId, available: false, reason: "no-pane" } satisfies PaneChangesResponse, accept);
  }
  const found = rootOfWorkspace(snap, pane.workspaceId, home);
  const subject = found
    ? { paneId, workspaceId: found.workspace.workspaceId, workspaceLabel: found.workspace.label }
    : { paneId };
  const wsRoot = await paneWorkspaceRoot(found, pane.cwd);
  // No workspace root at all: the pane's own cwd, as before ADR 0065, bounded like the Files root
  // unless the caller holds the Files right (ADR 0150): a pane in `~` or `/` reads there only for a
  // device that may browse files. A root discarded because this pane sits outside it (#509): the
  // pane's own cwd too, bounded for every caller, so a pane parked in `~` in a rooted workspace says
  // `no-folder` rather than scanning home or inheriting the workspace's repo. bridge/changes.ts then
  // holds the root's REAL path to the same bound.
  const unbounded = wsRoot === null && scope.wide && !found?.root;
  const root = wsRoot ?? (unbounded || withinBound(pane.cwd, home) ? pane.cwd : null);
  // Only that fallback may skip the real-path bound in bridge/changes.ts; every other root keeps it.
  const readScope: ChangesScope = unbounded ? { ...scope, unboundedRoot: true } : scope;
  if (root === null) {
    return wantsDiff
      ? json({ ...subject, available: false, reason: "no-folder" } satisfies PaneChangeDiffResponse, accept)
      : json({ ...subject, available: false, reason: "no-folder" } satisfies PaneChangesResponse, accept);
  }
  try {
    if (params.view === "commit") {
      if (params.path !== null) {
        return json({ ...subject, ...maskDiff(await sharedCommitFileDiff(root, params, readScope), redact) } satisfies PaneChangeCommitDiffResponse, accept);
      }
      return json({ ...subject, ...(await sharedReadCommit(root, params, readScope)) } satisfies PaneChangeCommitResponse, accept);
    }
    if (wantsDiff) return json({ ...subject, ...maskDiff(await sharedFileDiff(root, params, readScope), redact) } satisfies PaneChangeDiffResponse, accept);
    const list = await sharedListChanges(root, params, readScope);
    const paneRepo = list.available ? await repoOfFolder(list.root, list.repos, pane.cwd) : undefined;
    const answer: PaneChangesResponse = { ...subject, ...list };
    if (paneRepo !== undefined) answer.paneRepo = paneRepo;
    return json(answer, accept);
  } catch (err) {
    return text(`changes read failed: ${errorText(err)}`, 502);
  }
}

/**
 * GET /api/workspace/:id/changes — the same list, asked by workspace (ADR 0065). The root rule is
 * the pane route's, without the fallback: a workspace with no narrow enough folder answers
 * `no-folder`, because there is no asking pane whose folder could stand in.
 */
export async function workspaceChanges(
  engine: ChangesSnapshotSource,
  workspaceId: string,
  url: URL,
  req: Request,
  scope: ChangesScope,
  redact = true,
): Promise<Response> {
  const { home } = scope;
  const accept = req.headers.get("accept-encoding");
  const params = changesParams(url);
  const wantsDiff = params.repo !== null || params.path !== null;
  const found = rootOfWorkspace(engine.current(), workspaceId, home);
  if (found === null) {
    return wantsDiff
      ? json({ workspaceId, available: false, reason: "no-workspace" } satisfies WorkspaceChangeDiffResponse, accept)
      : json({ workspaceId, available: false, reason: "no-workspace" } satisfies WorkspaceChangesResponse, accept);
  }
  const subject = { workspaceId, workspaceLabel: found.workspace.label };
  if (found.root === null) {
    return json({ ...subject, available: false, reason: "no-folder" } satisfies WorkspaceChangesResponse, accept);
  }
  try {
    if (params.view === "commit") {
      if (params.path !== null) {
        return json(
          { ...subject, ...maskDiff(await sharedCommitFileDiff(found.root, params, scope), redact) } satisfies WorkspaceChangeCommitDiffResponse,
          accept,
        );
      }
      return json({ ...subject, ...(await sharedReadCommit(found.root, params, scope)) } satisfies WorkspaceChangeCommitResponse, accept);
    }
    if (wantsDiff) {
      return json({ ...subject, ...maskDiff(await sharedFileDiff(found.root, params, scope), redact) } satisfies WorkspaceChangeDiffResponse, accept);
    }
    return json({ ...subject, ...(await sharedListChanges(found.root, params, scope)) } satisfies WorkspaceChangesResponse, accept);
  } catch (err) {
    return text(`changes read failed: ${errorText(err)}`, 502);
  }
}

/**
 * The folders the Files view never shows (ADR 0083): this bridge's state folder and its config folder
 * (`PRIVATE_ROOTS` in bridge/acl-policy.ts). The config folder is where `commands.toml` lives, beside
 * the `.env`. On a crew member this is the MEMBER's own config, because the member runs this. A
 * SIBLING instance's state secrets are refused by basename in bridge/files-view.ts instead.
 */
export function filesPrivateFolders(cfg: Pick<Config, "stateDir" | "commandsFile">): string[] {
  return [cfg.stateDir, dirname(cfg.commandsFile)];
}

/**
 * The scope a Changes read runs under (ADR 0150): home, this bridge's own private folders, and whether
 * the caller holds the Files right. `wide` is the caller's own `device-read` gate, asked as a yes or
 * no: on a crew member that is the member's own device policy (`crewGate`), as for the Files route.
 * The gate is pure (no audit line, no state), so asking it costs a refusal nothing.
 */
function changesScope(cfg: Pick<Config, "stateDir" | "commandsFile">, caller: Pick<RouteCaller, "gate">): ChangesScope {
  return { home: homedir(), privateFolders: filesPrivateFolders(cfg), wide: caller.gate("device-read") === null };
}

/** The one refusal for a path: absent, outside, denied, or the wrong kind (ADR 0083). */
function unknownPath(): Response {
  return jsonError({ error: UNKNOWN_PATH }, 404, null);
}

/**
 * GET /api/pane/:id/files — one folder (`?dir=`, or none for the root) or one file (`?path=`) under
 * the pane's WORKSPACE root, the Changes view's own (ADR 0083). The root comes off the live snapshot;
 * when the workspace has none — or the pane's own folder is outside it (#509) — the pane's cwd
 * stands in only if it passes the same bound, else `no-folder`. The client names a path relative
 * to that root and never a root. A refused path is
 * `404 { error: "unknown-path" }`, the same answer whatever the reason. JSON only: file bytes are
 * never served as a document.
 */
export async function paneFiles(
  engine: ChangesSnapshotSource,
  paneId: string,
  url: URL,
  req: Request,
  privateFolders: readonly string[],
  home: string = homedir(),
  redact = true,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  const snap = engine.current();
  const pane = [...snap.agents, ...snap.shellPanes].find((a) => a.paneId === paneId);
  if (!pane) return json({ paneId, available: false, reason: "no-pane" } satisfies PaneFilesResponse, accept);
  const found = rootOfWorkspace(snap, pane.workspaceId, home);
  const root = paneFilesRootOf(await paneWorkspaceRoot(found, pane.cwd), pane.cwd, home);
  const subject = found
    ? { paneId, workspaceId: found.workspace.workspaceId, workspaceLabel: found.workspace.label }
    : { paneId };
  if (root === null) return json({ ...subject, available: false, reason: "no-folder" } satisfies PaneFilesResponse, accept);
  const answer = await serveFiles({ root, home, privateFolders }, filesQuery(url));
  if (answer === UNKNOWN_PATH) return unknownPath();
  // ADR 0203: a folder listing says where the pane's own folder sits under the root, so a client starts a
  // file list there without working out the path. Asked of the disk only when the strings disagree.
  const listed = answer.available && "entries" in answer ? { ...answer, cwdDir: await paneCwdDir(root, pane.cwd) } : answer;
  return json({ ...subject, ...maskFileBody(listed, redact) } satisfies PaneFilesResponse, accept);
}

/**
 * The pane's folder under its Files root (ADR 0203), `""` at the root, or null when it is outside. The string
 * rule first ({@link cwdUnderRoot}); two spellings of one folder that differ by a symlink are asked of the disk,
 * as {@link paneWorkspaceRoot} does before it discards a root.
 */
async function paneCwdDir(root: string, cwd: string): Promise<string | null> {
  const plain = cwdUnderRoot(root, cwd);
  if (plain !== null) return plain;
  const [realCwd, realRoot] = await Promise.all([realpath(cwd).catch(() => null), realpath(root).catch(() => null)]);
  return realCwd === null || realRoot === null ? null : cwdUnderRoot(realRoot, realCwd);
}

/** GET /api/workspace/:id/files — the same, asked by workspace; no pane, so no fallback (ADR 0083). */
export async function workspaceFiles(
  engine: ChangesSnapshotSource,
  workspaceId: string,
  url: URL,
  req: Request,
  privateFolders: readonly string[],
  home: string = homedir(),
  redact = true,
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  const found = rootOfWorkspace(engine.current(), workspaceId, home);
  if (found === null) {
    return json({ workspaceId, available: false, reason: "no-workspace" } satisfies WorkspaceFilesResponse, accept);
  }
  const subject = { workspaceId, workspaceLabel: found.workspace.label };
  if (found.root === null) {
    return json({ ...subject, available: false, reason: "no-folder" } satisfies WorkspaceFilesResponse, accept);
  }
  const answer = await serveFiles({ root: found.root, home, privateFolders }, filesQuery(url));
  if (answer === UNKNOWN_PATH) return unknownPath();
  return json({ ...subject, ...maskFileBody(answer, redact) } satisfies WorkspaceFilesResponse, accept);
}

/**
 * A pane's Files root: its workspace's root as this pane sees it ({@link paneWorkspaceRoot}), else
 * its own cwd, bounded, unlike the Changes route's fallback.
 */
function paneFilesRootOf(wsRoot: string | null, cwd: string, home: string): string | null {
  // The fallback is bounded: a pane sitting in `~` or `/` lists nothing.
  return wsRoot ?? (withinBound(cwd, home) ? cwd : null);
}

/**
 * The `paths` of an existence check's body (ADR 0088), or `null` for a body that is not
 * `{ paths: [...] }` with at most {@link MAX_EXIST_PATHS} entries. An entry that is not a string is
 * dropped here and so absent from the answer, never a refusal of the batch.
 */
export function parseFilesExistBody(body: JsonValue): string[] | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const paths = body.paths;
  if (!Array.isArray(paths) || paths.length > MAX_EXIST_PATHS) return null;
  return paths.filter((p): p is string => typeof p === "string");
}

/** What an existence check or an image read asks about: a pane's Files root, or a workspace's. */
export type FilesExistSubject = { kind: "pane"; paneId: string } | { kind: "workspace"; workspaceId: string };

/**
 * POST /api/pane/:id/files/exist and /api/workspace/:id/files/exist (ADR 0088). Body
 * `{ paths: string[] }`, at most {@link MAX_EXIST_PATHS}; answer `{ exists: string[] }`, the asked
 * paths that are a file or a folder under the same root the Files read uses
 * ({@link existingPaths}). A pane or workspace with no root, or none at all, exists nothing: the
 * answer is an empty list, never a refusal, so the phone has one case to draw (plain text). A body
 * of the wrong shape is `400`.
 */
export async function filesExist(
  engine: ChangesSnapshotSource,
  subject: FilesExistSubject,
  req: Request,
  privateFolders: readonly string[],
  home: string = homedir(),
): Promise<Response> {
  const accept = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseFilesExistBody` checks
    // every field before it is used.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const paths = parseFilesExistBody(body);
  if (paths === null) return text("bad body", 400);
  const root = await filesSubjectRoot(engine, subject, home);
  const exists = root === null ? [] : await existingPaths({ root, home, privateFolders }, paths);
  return json({ exists } satisfies FilesExistAnswer, accept);
}

/**
 * The Files root of one of this machine's AGENT panes, the one the Files view reads for it (a trick's
 * inputs, M99): `{ root }`, `{ root: null }` when the pane has no folder narrow enough to read, or null
 * when the id names no agent pane in any runtime here, or more than one: a shell pane, a trick's pane, a
 * pane of another machine and an unknown id alike.
 */
export async function agentPaneFilesRoot(snaps: readonly RootSnapshot[], paneId: string, home: string): Promise<{ root: string | null } | null> {
  const hits = snaps.flatMap((snap) => snap.agents.filter((a) => a.paneId === paneId && (a.kind ?? "agent") === "agent").map((pane) => ({ snap, pane })));
  if (hits.length !== 1) return null;
  const { snap, pane } = hits[0]!;
  return { root: paneFilesRootOf(await paneWorkspaceRoot(rootOfWorkspace(snap, pane.workspaceId, home), pane.cwd), pane.cwd, home) };
}

/**
 * The Files root of a pane or a workspace, the one the Files read picks for the same subject: a
 * pane's workspace root as that pane sees it ({@link paneWorkspaceRoot}, #509), else its own cwd
 * when that is bounded; a workspace's root. `null` when there is none, or no such pane or workspace.
 */
async function filesSubjectRoot(engine: ChangesSnapshotSource, subject: FilesExistSubject, home: string): Promise<string | null> {
  const snap = engine.current();
  if (subject.kind === "workspace") return rootOfWorkspace(snap, subject.workspaceId, home)?.root ?? null;
  const pane = [...snap.agents, ...snap.shellPanes].find((a) => a.paneId === subject.paneId);
  return pane ? paneFilesRootOf(await paneWorkspaceRoot(rootOfWorkspace(snap, pane.workspaceId, home), pane.cwd), pane.cwd, home) : null;
}

/**
 * The headers every picture answer carries beside {@link secure}'s (ADR 0090), set on the lead for a
 * forwarded one too. `no-store` because the browser's cache outlives a pairing (the blob route's
 * reasoning, `blobRoute`). The CSP drops the answer into an opaque origin with nothing allowed, in
 * case the bytes are ever opened as a page rather than drawn by the phone's `<img>`; `nosniff` (from
 * `secure`) keeps a browser from re-deciding what they are; `inline` says it is shown, not saved.
 */
const FILES_IMAGE_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-disposition": "inline",
} as const;

/**
 * The picture's version, as headers: the file's size and mtime off the open handle the bytes came
 * from. The phone compares them with the version the text read gave it before it holds the picture
 * (ADR 0090), so bytes of a file that changed in between are never held under the older version.
 */
const FILE_SIZE_HEADER = "x-collie-file-size";
const FILE_MTIME_HEADER = "x-collie-file-mtime";

/**
 * The answer for one image read, pure and exported so its statuses and headers are tested without
 * Bun.serve (CLAUDE.md). The picture is `200` with the sniffed type. A refused path, and a subject
 * with no root, is the Files view's one `404 { error: "unknown-path" }`: the text read already told
 * the phone why there is no root, so this route has nothing to add. Too big is `413`; bytes that are
 * none of the five types are `415`, whatever the file is named.
 */
export function filesImageResponse(answer: FilesResult<ImageReadAnswer>): Response {
  if (answer === UNKNOWN_PATH || !answer.available) return unknownPath();
  if (answer.kind === "too-large") {
    return text(`image too large (max ${String(Math.round(MAX_IMAGE_READ_BYTES / (1024 * 1024)))} MB)`, 413);
  }
  if (answer.kind === "not-image") return text("not an image this route serves", 415);
  // A copy into a fresh buffer: the read's view may be a window onto a larger one, and the body must
  // be exactly the file's bytes.
  const headers = new Headers({ "content-type": answer.type, ...FILES_IMAGE_HEADERS, [FILE_SIZE_HEADER]: String(answer.size) });
  if (answer.mtimeMs !== undefined) headers.set(FILE_MTIME_HEADER, String(answer.mtimeMs));
  return secure(new Response(answer.bytes.slice(), { headers }));
}

/**
 * A member's answer to an image read, forwarded, with the picture's headers set by the lead. Exported
 * for its test: the proxy keeps only a few of the member's headers, so these are the lead's to state.
 */
export function forwardedFilesImage(res: Response): Response {
  for (const [name, value] of Object.entries(FILES_IMAGE_HEADERS)) res.headers.set(name, value);
  res.headers.delete("etag");
  return secure(res);
}

/**
 * GET /api/pane/:id/files/image and /api/workspace/:id/files/image (ADR 0090). `?path=` names one
 * file relative to the same root the Files read uses ({@link filesSubjectRoot}), read by
 * {@link readImage} and answered by {@link filesImageResponse}. A request with no `path` is `400`.
 */
export async function filesImage(
  engine: ChangesSnapshotSource,
  subject: FilesExistSubject,
  url: URL,
  privateFolders: readonly string[],
  home: string = homedir(),
): Promise<Response> {
  const path = url.searchParams.get("path");
  if (path === null) return text("missing path", 400);
  const root = await filesSubjectRoot(engine, subject, home);
  if (root === null) return unknownPath();
  return filesImageResponse(await readImage({ root, home, privateFolders }, path));
}

/** Just the two port calls a reply needs — the real adapter in the bridge, a fake in tests. */
export interface ReplySender {
  typeText(paneId: string, text: string): Promise<MuxAck>;
  writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck>;
}

/** Outcome of the two-step send. `textDelivered` is only meaningful on the failure branch. */
export type ReplyOutcome =
  | { ok: true; textDelivered: boolean }
  | ({ ok: false; textDelivered: boolean } & ApiErrorBody);

/**
 * Two one-shot RPCs, type the text and then send the submit key(s), as a pure function so the
 * partial-failure branch is unit-testable with a fake client. The important case: if the text lands
 * but the submit keypress fails, we surface a distinct, actionable error and `textDelivered: true` so
 * the client knows NOT to resend (which would duplicate the already-typed text). Pure + exported.
 *
 * NOT the reply path into an agent any more (M56 spec 06): a reply that submits text runs the Send
 * Protocol ({@link replyPane}), and the old blind wait between the text and Enter is gone. What is left
 * calls this with `submit: false` (text typed into a dialog's own field, whose caller verifies it
 * before its own key), with no text and a bound submit, and for a launcher row typed into a shell the
 * multiplexer has just drawn ({@link typeIntoFreshShell}), where Enter is the line itself and follows
 * the text in the same input stream.
 */
export type SleepFn = (ms: number) => Promise<void>;
const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function sendReplySteps(
  client: ReplySender,
  paneId: string,
  txt: string,
  submit: boolean,
  submitKeys: string[],
): Promise<ReplyOutcome> {
  // The text and its submit under the pane's machine-wide lock (M102 spec 16): while another bridge writes
  // into the pane, nothing is typed. The press inside joins this hold.
  return gateFor(client).hold(paneId, REPLY_SPAN_MS, () => replySteps(client, paneId, txt, submit, submitKeys), () => ({ ok: false, textDelivered: false, ...apiError("reply.send_failed", { reason: PANE_BUSY }) }));
}

/** The longest the reply steps hold the machine-wide pane lock: one text write and one key press. */
const REPLY_SPAN_MS = 20_000;

async function replySteps(client: ReplySender, paneId: string, txt: string, submit: boolean, submitKeys: string[]): Promise<ReplyOutcome> {
  let textDelivered = false;
  // One shape for both ways a step can fail — a refusal the adapter returned and an exception it
  // let escape — so the partial-delivery branch cannot drift between them.
  const failed = (reason: string): ReplyOutcome =>
    textDelivered && submit
      ? {
          // Text is already in the pane — only the submit failed. Tell the operator to check/submit
          // it by hand rather than resend, and flag textDelivered so a resend-on-error UI holds off.
          ok: false,
          textDelivered: true,
          ...apiError("reply.not_submitted"),
        }
      : // The multiplexer's own words are the sentence, so they ride in `detail.reason` too — a
        // translated line has no other way to quote them.
        { ok: false, textDelivered, ...apiError("reply.send_failed", { reason }) };
  try {
    if (txt) {
      const typed = await client.typeText(paneId, txt);
      // Text not confirmed in time may still land (M100 spec 03): no submit follows, and the answer
      // flags it delivered, so a resend-on-error screen holds off.
      if (!typed.ok && typed.reason === "unconfirmed") return { ok: false, textDelivered: true, ...apiError("reply.send_failed", { reason: typed.detail }) };
      if (!typed.ok) return failed(typed.detail);
      textDelivered = true;
    }
    if (submit) {
      // Through the key gate, like every key the bridge sends (M56 spec 05). This route keeps its
      // own guard: no revision check, the adapter's answer unchanged.
      const sent = await gateFor(client).press(paneId, submitKeys, "legacy_reply");
      // A submit not confirmed in time may still land: "not confirmed", never "not submitted", so nobody
      // submits it a second time by hand (the keys route's answer, M100 spec 03).
      if (!sent.ok && sent.reason === "unconfirmed") return { ok: false, textDelivered, ...apiError("keys.unconfirmed", { reason: sent.detail }) };
      if (!sent.ok) return failed(sent.detail);
    }
    return { ok: true, textDelivered };
  } catch (err) {
    return failed(errorText(err));
  }
}

/** The pane's screen, as much of {@link MuxAdapter} as {@link awaitPaneReady} is allowed to touch. */
export type GridReader = Pick<MuxAdapter, "readGrid">;

/** How long the wait took, and whether the screen settled inside the ceiling. */
export interface PaneReadyResult {
  readonly ready: boolean;
  readonly ms: number;
}

/** Injection seams: the clock and the three bounds. Defaults are the production values. */
export interface PaneReadyOptions {
  readonly sleep?: SleepFn;
  readonly now?: () => number;
  readonly pollMs?: number;
  readonly floorMs?: number;
  readonly ceilingMs?: number;
  /**
   * A screen is ready only when this also holds for its text. The launch into a pane it FOUND (not one the
   * create call answered with) asks for a shell prompt on the last row; absent, a settled non-blank screen is enough.
   */
  readonly accepts?: (screen: string) => boolean;
}

/** One poll of the new pane's screen. Small: a prompt is one short line at the top of a fresh shell. */
const PANE_READY_LINES = 40;
/** Gap between two reads. Two identical reads this far apart is what "the screen stopped moving" means. */
const PANE_READY_POLL_MS = 150;
/** Never call a pane ready sooner than this, however fast the first two reads agree. */
const PANE_READY_FLOOR_MS = 300;
/** Give up waiting here and send anyway — a slow shell must not swallow the operator's launch. */
const PANE_READY_CEILING_MS = 5000;

/**
 * Wait until a freshly created pane's shell is drawn, before anything is typed into it.
 *
 * `createSpace` returns when the Space is ALLOCATED, not when its shell is interactive — so text
 * typed straight after it lands before the prompt exists and the shell discards it (the operator
 * sees their command printed ABOVE the greeting, and an empty prompt below it). This is the missing
 * wait: poll the pane's own grid until it is non-empty and UNCHANGED across two consecutive reads
 * ~{@link PANE_READY_POLL_MS} apart, which is the multiplexer's own answer to "has the shell
 * finished painting".
 *
 * Bounds, all three deliberate: never ready before {@link PANE_READY_FLOOR_MS} (a greeting that
 * paints in two chunks can look still between them), never wait past {@link PANE_READY_CEILING_MS}
 * (the caller sends anyway — a late command beats a swallowed one), and a read the multiplexer
 * refuses or throws counts as "not ready yet", never as an error: the pane is a second old, and a
 * grid it cannot render yet is exactly the state being waited out.
 *
 * Pure + exported, with the clock injected, so the bounds are unit-testable on a fake clock.
 */
export async function awaitPaneReady(
  client: GridReader,
  paneId: string,
  opts: PaneReadyOptions = {},
): Promise<PaneReadyResult> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => Date.now());
  const pollMs = opts.pollMs ?? PANE_READY_POLL_MS;
  const floorMs = opts.floorMs ?? PANE_READY_FLOOR_MS;
  const ceilingMs = opts.ceilingMs ?? PANE_READY_CEILING_MS;
  const started = now();
  let previous: string | null = null;
  // Bounded by the ceiling check at the foot of the body, which every path reaches.
  for (;;) {
    await sleep(pollMs);
    let current: string | null = null;
    try {
      const read = await client.readGrid(paneId, {
        scope: "viewport",
        lines: PANE_READY_LINES,
        styling: "strip",
      });
      if (read.ok) current = read.value.text;
    } catch {
      // Swallowed on purpose: an unreadable brand-new pane is "not ready yet", not a failure.
    }
    const elapsed = now() - started;
    if (current !== null && current.trim() !== "" && current === previous && elapsed >= floorMs && (opts.accepts?.(current) ?? true)) {
      return { ready: true, ms: elapsed };
    }
    previous = current;
    if (elapsed >= ceilingMs) return { ready: false, ms: elapsed };
  }
}

/**
 * Type a launcher row's command into a pane the multiplexer has just created, and run it.
 *
 * The one step `POST /api/launch` and a worktree create with a `launcher` share (ADR 0089), so the
 * wait and the keys cannot drift between them. The pane is allocated, but its shell may not have
 * drawn a prompt yet, and typing into that gap is exactly how a launch used to vanish: the command
 * printed above the greeting, the prompt empty. So it waits for the screen to settle first
 * ({@link awaitPaneReady}) and sends anyway at the ceiling, because a shell that is merely slow still
 * runs what it is handed and a swallowed launch is the worse failure.
 *
 * `["Enter"]` is literal, NOT `cfg.submitKeys`: `COLLIE_SUBMIT_KEYS` is the agent-dependent submit
 * sequence for a TUI composer, and this is a bare shell prompt where Enter is the only key that
 * means "run it". `tag` names the caller in the log line, so a repeat is traceable to one route. A
 * `run` tag is a one-off line the person typed (ADR 0095), which may hold a secret, so its log line
 * gives the length and never the line.
 */
export async function typeIntoFreshShell(
  herdr: GridReader & ReplySender,
  paneId: string,
  command: string,
  wait: PaneReadyOptions = {},
  tag = "launch",
): Promise<ReplyOutcome> {
  const ready = await awaitPaneReady(herdr, paneId, wait);
  if (!ready.ready) {
    const what = tag === "run" ? `a ${[...command].length}-character line` : `"${command}"`;
    console.warn(`[${tag}] pane ${paneId} did not settle after ${ready.ms}ms — sending ${what} anyway`);
  }
  return sendReplySteps(herdr, paneId, command, true, ["Enter"]);
}

/**
 * What the reply route needs to run a submitting reply through the Send Protocol (M56 spec 06): this
 * session's protocol, absent with `COLLIE_SEND_PROTOCOL=0` and on a session with no screen, and the
 * harness of a terminal pane by id (an agent's string, the empty string for a bare shell), or null
 * when the session has no such pane.
 */
export interface ReplySendContext {
  readonly protocol: SendProtocol | undefined;
  readonly harnessOf: (paneId: string) => string | null;
  /** The state engine's hint for the binding read of this pane (paneReadHint). Absent: none. */
  readonly readHint?: MuxReadHint;
}

/** What a reply that ran the Send Protocol answers: the old shape for an old reader, and the protocol's answer beside it. */
export type ReplyProtocolResponse = ActionResponse & { send: SendAnswer };

/** The reply route's refusal while the protocol is off: nothing is typed, the key pad still works. */
export const REPLY_OFF_TEXT = "sending text is off on this machine (COLLIE_SEND_PROTOCOL=0); the keys still work";

/**
 * The reply route's refusal of a text submit that names no request id: a phone one release behind,
 * reaching this machine through a lead that forwards its body as it is. The 1.22 phone always sends an
 * `id` and a `mode`. The old phone never sends the `rowsHash` the protocol's second tap needs, so on a
 * screen the protocol cannot read the first tap would ask for a tap that can never pass.
 */
export const REPLY_OLD_PHONE_TEXT =
  "this machine runs a newer Collie than the one your phone talks to, so text cannot be checked here; update the lead, or use the keys";

/**
 * A reply that submits text, run as one Send Protocol request (M56 spec 06). The old route typed,
 * waited a fixed 350 ms and pressed Enter blind; that path is gone. The body may name the request id,
 * the mode and the rows hash the way `POST /api/send` does (the phone does, on a crew member's pane,
 * where `/api/send` does not cross the link); a caller that names none gets a fresh id and the mode
 * its text implies (`command` for a text that starts with `/`, `!` or `@`). Pure in its ports +
 * exported for its test.
 */
/** A session runtime's {@link ReplySendContext}: its protocol, and the harness of a pane its engine knows. */
export function replySendOf(rt: Pick<SendRouteRuntime, "send" | "engine">): ReplySendContext {
  return {
    protocol: rt.send,
    harnessOf: (paneId) => {
      const { agents, shellPanes } = rt.engine.current();
      const agent = agents.find((pane) => pane.paneId === paneId);
      if (agent !== undefined) return agent.agent;
      return (shellPanes ?? []).some((pane) => pane.paneId === paneId) ? "" : null;
    },
  };
}

export async function replyThroughProtocol(
  send: ReplySendContext,
  paneId: string,
  session: string,
  fields: JsonObject,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly redact: boolean; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (send.protocol === undefined) return text(REPLY_OFF_TEXT, 409);
  const harness = send.harnessOf(paneId);
  if (harness === null) return text("no such terminal pane", 404);
  const words = typeof fields.text === "string" ? fields.text : "";
  const request = parseSendRequest({
    ...fields,
    pane: paneId,
    text: words,
    id: fields.id ?? `reply-${crypto.randomUUID()}`,
    mode: fields.mode ?? (reservedLead(words, ["/", "!", "@"]) === null ? "send" : "command"),
  });
  if (request === null) return text("bad send request", 400);
  const { pane: target, ...asked } = request;
  // A request id the caller minted is the phone's, on a crew member's pane (M56 spec 06): a person's
  // send, which may steer (M69). A caller that names no id is not the phone and never steers.
  // The same goes for the person's word (M102 spec 01): only the phone's own commit tap carries an override.
  const { override: _word, ...anonymous } = asked;
  const sendRequest: SendRequest = fields.id === undefined ? anonymous : { ...asked, fromPhone: true };
  const answer = await send.protocol.handle(sendRequest, { session, paneId: target, harness });
  const receipt = answer.receipt;
  const auditDetail: AuditDetail = { mode: sendRequest.mode, submit: true, textLength: words.length };
  if (receipt !== undefined) {
    auditDetail.outcome = receipt.outcome;
    if (receipt.reason !== undefined) auditDetail.reason = receipt.reason;
    auditDetail.probed = receipt.keys.includes("probe");
  }
  context.audit.record({ action: "reply", paneId, session, device: context.device, detail: auditDetail });
  const shown: SendAnswer = context.redact ? maskedAnswer(answer) : answer;
  const outcome = receipt?.outcome;
  // A held send (M56 spec 15) is taken: Collie sends it when the turn ends.
  if (outcome === undefined || outcome === "sent" || outcome === "effective" || outcome === "steered" || outcome === "discarded" || outcome === "held") return json({ ok: true, send: shown } satisfies ReplyProtocolResponse, context.acceptEncoding);
  const textDelivered = outcome === "typed_not_submitted" || outcome === "unknown";
  const why = answer.detail ?? `${outcome}${receipt?.reason === undefined ? "" : ` (${receipt.reason})`}`;
  const failure = outcome === "typed_not_submitted" ? apiError("reply.not_submitted") : apiError("reply.send_failed", { reason: why });
  const body: ReplyProtocolResponse = { ok: false, textDelivered, ...failure, send: shown };
  return json(body, context.acceptEncoding);
}

export async function replyPane(
  herdr: MuxAdapter,
  cfg: Config,
  paneId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  send: ReplySendContext = { protocol: undefined, harnessOf: () => null },
): Promise<Response> {
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  const expected = expectedPrompt(fields);
  if (!expected.ok) return text("bad expected_prompt", 400);
  const styled = expectedStyled(fields, expected.present);
  if (!styled.ok) return text("bad expected_styled", 400);
  const columns = expectedColumns(fields, expected.present);
  if (!columns.ok) return text("bad expected_columns", 400);
  const tail = expectedTailLines(fields, expected.present);
  if (!tail.ok) return text("bad expected_tail_lines", 400);
  // `text`/`submit` are CHECKED, not assumed. They used only to be declared string/boolean, so a
  // body that lied handed a non-string to `pane.send_text` (herdr refused it one layer down) or
  // made `submit ?? true` follow a truthiness path nobody wrote. A malformed write is refused here,
  // with nothing typed and nothing submitted.
  if (fields.text !== undefined && typeof fields.text !== "string") return text("bad text", 400);
  if (fields.submit !== undefined && typeof fields.submit !== "boolean") return text("bad submit", 400);
  const txt = fields.text ?? "";
  const submit = fields.submit ?? true;
  const ae = req.headers.get("accept-encoding");
  // A text submit that names no request id comes from a phone one release behind (the 1.22 phone always
  // sends one). It is answered at once, before any read and before any key: the protocol's second tap
  // needs a rows hash that phone never sends. Keys and `submit: false` text are untouched.
  if (submit && txt !== "" && fields.id === undefined) {
    audit.record({
      action: "reply",
      paneId,
      session,
      device,
      detail: { submit, submitted: false, textDelivered: false, reason: "old_phone" },
    });
    const refusal: ActionResponse = { ok: false, textDelivered: false, ...apiError("reply.send_failed", { reason: REPLY_OLD_PHONE_TEXT }) };
    return json(refusal, ae);
  }
  const binding = expected.present
    ? await checkPromptBinding(herdr, cfg, paneId, expected.value, styled.value, columns.value, tail.value, send.readHint, expected.parts)
    : null;
  if (binding && !binding.ok) {
    audit.record({
      action: "reply",
      paneId,
      session,
      device,
      detail: {
        text: txt,
        submit,
        submitted: false,
        textDelivered: false,
        promptBinding: binding.audit,
      },
    });
    return promptBindingFailure(binding, ae);
  }
  // A reply that submits text, or that names a protocol mode, is one Send Protocol request (M56 spec
  // 06), after the binding above when the caller named one. Only a submit with no text stays below,
  // and it needs that binding: an unbound Enter would be the blind path the protocol replaced.
  if ((submit && txt !== "") || fields.mode !== undefined) {
    return replyThroughProtocol(send, paneId, session, fields, { audit, device, redact: cfg.redact, acceptEncoding: ae });
  }
  if (submit && binding === null) return text("a submit with no text needs expected_prompt", 400);
  // One head, one door (agent views SECURITY rule 7, review 9 R2): the raw text this route types with
  // `submit: false` never passes the Send Protocol, so it is read for a view head here, before any key.
  // A crew member answers its lead's forwarded reply through this same function.
  if (txt !== "" && hasViewHead(txt)) {
    audit.record({ action: "reply", paneId, session, device, detail: { submit, submitted: false, textDelivered: false, reason: "bad_head" } });
    const refusal: ActionResponse = { ok: false, textDelivered: false, ...apiError("reply.send_failed", { reason: BAD_HEAD }) };
    return json(refusal, ae);
  }
  const outcome = await sendReplySteps(herdr, paneId, txt, submit, cfg.submitKeys);
  const replyDetail: AuditDetail = {
    text: txt,
    submit,
    submitted: outcome.ok,
    textDelivered: outcome.textDelivered,
  };
  // Assigned, never conditionally spread: an unbound reply records no `promptBinding` key.
  if (binding) replyDetail.promptBinding = binding.audit;
  // Audit the attempt regardless of outcome — text may have landed even when the submit failed.
  audit.record({
    action: "reply",
    paneId,
    session,
    device,
    detail: replyDetail,
  });
  if (outcome.ok) return json({ ok: true } satisfies ActionResponse, ae);
  const failure: ActionResponse = {
    ok: false,
    error: outcome.error,
    textDelivered: outcome.textDelivered,
    code: outcome.code,
  };
  // Assigned, never conditionally spread: a refusal with nothing to interpolate carries NO `detail`
  // key rather than an empty object the client would have to tell apart from a real one.
  if (outcome.detail !== undefined) failure.detail = outcome.detail;
  return json(failure, ae);
}

export async function keysPane(
  herdr: MuxAdapter,
  cfg: Config,
  paneId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  hint?: MuxReadHint,
  harness?: string,
): Promise<Response> {
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  const expected = expectedPrompt(fields);
  if (!expected.ok) return text("bad expected_prompt", 400);
  const styled = expectedStyled(fields, expected.present);
  if (!styled.ok) return text("bad expected_styled", 400);
  const columns = expectedColumns(fields, expected.present);
  if (!columns.ok) return text("bad expected_columns", 400);
  const tail = expectedTailLines(fields, expected.present);
  if (!tail.ok) return text("bad expected_tail_lines", 400);
  const keys = Array.isArray(fields.keys) ? fields.keys.filter((k): k is string => typeof k === "string") : [];
  if (keys.length === 0) return text("no keys", 400);
  const ae = req.headers.get("accept-encoding");
  const binding = expected.present
    ? await checkPromptBinding(herdr, cfg, paneId, expected.value, styled.value, columns.value, tail.value, hint, expected.parts)
    : null;
  if (binding && !binding.ok) {
    audit.record({
      action: "keys",
      paneId,
      session,
      device,
      detail: { keys, promptBinding: binding.audit },
    });
    return promptBindingFailure(binding, ae);
  }
  if (fields.intent === "restore_draft" && (harness === "codex" || harness === undefined)) {
    const read = await herdr.readGrid(paneId, { scope: "viewport", lines: SEND_READ_LINES, styling: "preserve" });
    if (!read.ok || read.value.partial === true) {
      return json({ ok: false, ...apiError("prompt.read_failed", { mux: herdr.mux, detail: read.ok ? "partial screen" : read.detail }) } satisfies ActionResponse, ae);
    }
    const reason = emptyBoxRefusal(ruledComposerFrame(readRows(read.value.text)), "restore");
    if (reason !== null) return json({ ok: false, ...apiError("keys.terminal_draft"), reason }, ae);
  }
  const keysDetail: AuditDetail = { keys };
  // Assigned, never conditionally spread: an unbound send records no `promptBinding` key.
  if (binding) keysDetail.promptBinding = binding.audit;
  // A person's keys (the Keys board, a dialog button, direct typing) go through the key gate with no
  // revision check (M56 spec 05): the gate refuses a stale protocol token, never a person.
  const sent = await gateFor(herdr).press(paneId, keys, "person_tap");
  if (sent.ok) {
    audit.record({
      action: "keys",
      paneId,
      session,
      device,
      detail: keysDetail,
    });
    return json({ ok: true } satisfies ActionResponse, ae);
  }
  if (!sent.ok && sent.reason === "unconfirmed") {
    // The keys left and the multiplexer did not confirm them in time: they may still land (MuxRefusal,
    // `unconfirmed`). Recorded as sent-unconfirmed, and answered as "not confirmed", never "failed",
    // so nobody sends them twice on a wrong word.
    keysDetail.sent = "unconfirmed";
    audit.record({ action: "keys", paneId, session, device, detail: keysDetail });
    return json({ ok: false, ...apiError("keys.unconfirmed", { reason: sent.detail }) } satisfies ActionResponse, ae);
  }
  // Another bridge writes into this pane (M102 spec 16): no key left. One record with the code, never the keys' words.
  if (isPaneBusy(sent)) {
    recordRefusal(audit, { action: "keys", by: "bridge", outcome: "refused", reason: "pane_busy", paneId, session, device });
    return withRefusal(json({ ok: false, ...apiError("keys.send_failed", { reason: sent.detail }) } satisfies ActionResponse, ae), "bridge", "pane_busy");
  }
  if (binding) {
    audit.record({
      action: "keys",
      paneId,
      session,
      device,
      detail: { keys, sent: false, promptBinding: binding.audit },
    });
  }
  return json(
    { ok: false, ...apiError("keys.send_failed", { reason: sent.detail }) } satisfies ActionResponse,
    ae,
  );
}

/**
 * `value` is the region as one text: the whole binding, or, with `parts`, the parts joined by line
 * breaks, for the read's size and the audit line. `parts` is set when the phone sent the region as
 * ORDERED LITERAL PARTS (`PromptModel.bindParts`): rows it left out between them, because they redraw
 * by themselves, and `verifyPromptParts` checks the rest.
 */
type ExpectedPrompt =
  | { ok: true; present: false }
  | { ok: true; present: true; value: string; parts?: readonly string[] }
  | { ok: false };

/**
 * The optional `expected_prompt` body field: a string, or a list of 2 to `MAX_PROMPT_PARTS` non-empty
 * strings. The list form arrived after 1.29.0-edge.3. A bridge from before it answers a list with
 * 400 "bad expected_prompt" (it accepted a string only) and types nothing, which is why the phone
 * sends a list only when the dialog holds a row that redraws by itself, and the plain string always
 * else. A list refines nothing: it cannot be combined with `expected_styled` or `expected_columns`.
 */
function expectedPrompt(body: JsonObject): ExpectedPrompt {
  if (!Object.prototype.hasOwnProperty.call(body, "expected_prompt")) {
    return { ok: true, present: false };
  }
  const value = body.expected_prompt;
  if (Array.isArray(value)) {
    if (value.length < 2 || value.length > MAX_PROMPT_PARTS) return { ok: false };
    const parts: string[] = [];
    for (const part of value) {
      if (typeof part !== "string" || part.length === 0) return { ok: false };
      parts.push(part);
    }
    const whole = parts.join("\n");
    if (whole.length > MAX_EXPECTED_PROMPT_CHARS) return { ok: false };
    if (body.expected_styled !== undefined || body.expected_columns !== undefined) return { ok: false };
    return { ok: true, present: true, value: whole, parts };
  }
  if (typeof value !== "string" || value.length > MAX_EXPECTED_PROMPT_CHARS) {
    return { ok: false };
  }
  return { ok: true, present: true, value };
}

type ExpectedStyled = { ok: true; value: string | undefined } | { ok: false };

/**
 * The optional `expected_styled` body field (ADR 0080 point 7): the canonical styled lines of the
 * region `expected_prompt` names, for a grammar whose pointer is drawn only as a style. It is
 * honoured only WITH `expected_prompt`, which it refines and never replaces, so a body that names it
 * alone is malformed. Absent = `{ ok: true, value: undefined }`.
 */
function expectedStyled(body: JsonObject, promptPresent: boolean): ExpectedStyled {
  if (!Object.prototype.hasOwnProperty.call(body, "expected_styled")) {
    return { ok: true, value: undefined };
  }
  const value = body.expected_styled;
  if (!promptPresent || typeof value !== "string" || value.length > MAX_EXPECTED_STYLED_CHARS) {
    return { ok: false };
  }
  return { ok: true, value };
}

type ExpectedColumns = { ok: true; value: ColumnRange | undefined } | { ok: false };

/**
 * The optional `expected_columns` body field: `{ "start": s, "end": e }`, the display columns of each
 * row of `expected_prompt` (`PromptModel.bindColumns`, web/src/lib/column-range.ts). The fresh read is
 * cut to those columns before it is compared, so something that moves on its own beside the region
 * (Oh My Pi's side panel) does not refuse the tap. Like `expected_styled`, it refines
 * `expected_prompt` and never replaces it, so alone it is malformed, and so is a range that is not
 * whole numbers with `0 <= start < end <= 4096`. Absent = `{ ok: true, value: undefined }`: whole rows.
 */
function expectedColumns(body: JsonObject, promptPresent: boolean): ExpectedColumns {
  if (!Object.prototype.hasOwnProperty.call(body, "expected_columns")) {
    return { ok: true, value: undefined };
  }
  const range = asJsonRecord(body.expected_columns);
  if (!promptPresent || range === null) return { ok: false };
  const { start, end } = range;
  if (typeof start !== "number" || typeof end !== "number") return { ok: false };
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return { ok: false };
  if (start < 0 || start >= end || end > MAX_BIND_COLUMN) return { ok: false };
  // A fresh object: only the two numbers the check reads reach it and the audit line.
  return { ok: true, value: { start, end } };
}

type ExpectedTailLines = { ok: true; value: number | undefined } | { ok: false };

/**
 * The optional `expected_tail_lines` body field: how many of the fresh read's last non-blank rows the
 * `expected_prompt` match may end in (`PromptModel.bindTail`, web/src/lib/tail-lines.ts). A grammar
 * names it when its harness paints live chrome of its own under the dialog (Hermes's spinner, hint,
 * status bar and input row), which would otherwise push a live region out of the default window.
 * Like `expected_columns` it refines `expected_prompt` and never replaces it, so alone it is
 * malformed, and so is anything but a whole number from `DEFAULT_PROMPT_TAIL_LINES` to
 * `MAX_TAIL_LINES`: it can widen the window, never narrow it. Absent = the default window.
 */
function expectedTailLines(body: JsonObject, promptPresent: boolean): ExpectedTailLines {
  if (!Object.prototype.hasOwnProperty.call(body, "expected_tail_lines")) {
    return { ok: true, value: undefined };
  }
  const value = body.expected_tail_lines;
  if (!promptPresent || typeof value !== "number" || !Number.isSafeInteger(value)) return { ok: false };
  if (value < DEFAULT_PROMPT_TAIL_LINES || value > MAX_TAIL_LINES) return { ok: false };
  return { ok: true, value };
}

type PromptBindingCheck =
  | {
      ok: true;
      // `styled` is present only when the phone sent `expected_styled`: `checked`, or
      // `skipped_unknown_version` when the text check alone decided (ADR 0080 point 7). `columns` is
      // present only when the phone sent `expected_columns`, `tailLines` only with `expected_tail_lines`.
      // `shadow` is present only when a shadow check would have refused (M56 spec 03,
      // `composerBelowShadow`). It never refuses; the audit line carries it for the counters.
      audit: {
        checked: true;
        passed: true;
        expected: string;
        styled?: StyledOutcome;
        columns?: ColumnRange;
        shadow?: BindingShadow;
        tailLines?: number;
      };
    }
  | {
      ok: false;
      error: string;
      detail?: ApiErrorDetail;
      status: 409 | 502;
      code: ErrorCode;
      audit: {
        checked: true;
        passed: false;
        expected: string;
        reason: Extract<PromptBindingVerdict, { ok: false }>["reason"] | "read_failed";
        columns?: ColumnRange;
        tailLines?: number;
      };
    };

/**
 * The binding check's "the read didn't happen" answer, for both ways it can not happen — a refusal
 * the adapter returned and an exception it let escape. One shape, one wording, one audit reason.
 */
function readFailed(
  herdr: MuxAdapter,
  expected: string,
  detail: string,
): Extract<PromptBindingCheck, { ok: false }> {
  return {
    ok: false,
    ...apiError("prompt.read_failed", { mux: herdr.mux, detail }),
    status: 502,
    audit: { checked: true, passed: false, expected, reason: "read_failed" },
  };
}

// There is deliberately no expected_blocked flag. agent_status is not carried by pane.read, only by
// session.snapshot, so checking it would cost a second RPC before the write and widen the very
// window this feature exists to shrink. The region check already subsumes it: if the exact prompt
// text is still on screen, that prompt is still what the pane is showing.
async function checkPromptBinding(
  herdr: MuxAdapter,
  cfg: Config,
  paneId: string,
  expected: string,
  expectedStyledLines?: string,
  columns?: ColumnRange,
  tailLines?: number,
  hint?: MuxReadHint,
  parts?: readonly string[],
): Promise<PromptBindingCheck> {
  const tailWindow = tailLines ?? DEFAULT_PROMPT_TAIL_LINES;
  let fresh: MuxGrid;
  try {
    // A list binding leaves rows out between its parts; the read must hold them too.
    const leftOut = parts === undefined ? 0 : (parts.length - 1) * MAX_PART_GAP_ROWS;
    const expectedRawLines = expected.split(/\r\n?|\n/).length + leftOut;
    const bindingReadLines = Math.min(
      MAX_READ_LINES,
      Math.max(
        cfg.readLines,
        expectedRawLines + tailWindow + PROMPT_BINDING_BLANK_LINE_HEADROOM,
      ),
    );
    // Keep this coupled to readPane(): use its recent scope and preserved styling so the bridge
    // verifies the same kind of pane data the GET handler serves. The line count deliberately does
    // not follow cfg.readLines alone because a small legal setting may not contain the expected
    // region; include room for the accepted tail and for blank separator lines normalization drops.
    const read = await herdr.readGrid(paneId, recentRead(bindingReadLines, hint));
    if (!read.ok) return readFailed(herdr, expected, read.detail);
    fresh = read.value;
  } catch (err) {
    return readFailed(herdr, expected, errorText(err));
  }

  // One verdict over the one read: the text check, and, when the phone sent `expected_styled`, the
  // style check at the same place in the same text. It adds no RPC and no latency before the send. It
  // exists for a pointer drawn only as a style (opencode's chips), which the text check cannot see.
  // The phone read its `expected` off the MASKED mirror, so the fresh read is masked the same way
  // before the two are compared. The mask is deterministic and the same width, so a prompt with no
  // secret in it compares exactly as before, and one with a secret still matches itself.
  const freshText = cfg.redact ? redactAnsi(fresh.text) : fresh.text;
  // With `expected_columns`, both checks run on the read cut to those columns (verifyPromptBinding).
  // With `expected_tail_lines`, the match may end that many non-blank rows from the read's end.
  // A list binding (`parts`) is checked part by part, in order (verifyPromptParts); it never carries a
  // style or a column range (expectedPrompt refuses that body).
  const result: PromptBindingVerdict = parts === undefined ? verifyPromptBinding(freshText, expected, expectedStyledLines, columns, tailWindow) : verifyPromptParts(freshText, parts, tailWindow);
  if (!result.ok) {
    const refused: Extract<PromptBindingCheck, { ok: false }>["audit"] = {
      checked: true,
      passed: false,
      expected,
      reason: result.reason,
    };
    // Assigned, never conditionally spread: a binding without `expected_columns` records no `columns` key.
    if (columns !== undefined) refused.columns = columns;
    if (tailLines !== undefined) refused.tailLines = tailLines;
    return { ok: false, ...apiError("prompt_changed"), status: 409, audit: refused };
  }

  // This is a mitigation, not a guarantee. The re-read and the send_keys are two separate herdr
  // RPCs, so a TOCTOU window remains by construction; it shrinks from seconds (poll interval + push
  // latency + human reaction time) to the few milliseconds between two local RPCs. It removes the
  // human-latency portion of the window, which is where essentially all of the real risk lives.
  // That holds for a pointer drawn only as a style as well: the style check judges the colours of the
  // very read the text check used, so such a pointer's window is this same read-to-send gap
  // and no longer reaches back to the phone's own read. Closing the window completely would need a
  // conditional-input primitive in herdr (send_keys with a precondition rejected atomically
  // server-side), which does not exist today.
  const passed: Extract<PromptBindingCheck, { ok: true }>["audit"] = { checked: true, passed: true, expected };
  // Assigned, never conditionally spread: a bound send without `expected_styled` records no `styled` key.
  if (result.styled !== undefined) passed.styled = result.styled;
  if (columns !== undefined) passed.columns = columns;
  if (tailLines !== undefined) passed.tailLines = tailLines;
  // Shadow mode only: a box under the region is recorded, never refused (composerBelowShadow says why).
  // A throw in the shadow check must never cost the tap, so it records nothing then.
  let shadow: BindingShadow | undefined;
  try {
    shadow = composerBelowShadow(freshText, parts === undefined ? expected : parts.at(-1)!, columns);
  } catch {
    shadow = undefined;
  }
  if (shadow !== undefined) passed.shadow = shadow;
  return { ok: true, audit: passed };
}

function promptBindingFailure(
  result: Extract<PromptBindingCheck, { ok: false }>,
  acceptEncoding: string | null,
): Response {
  const failure: ActionResponse = { ok: false, error: result.error, code: result.code };
  // Assigned, never conditionally spread: a refusal with nothing to interpolate carries no `detail`.
  if (result.detail !== undefined) failure.detail = result.detail;
  // The reason code of a changed prompt, and nothing else: never pane content. A 502 (the read
  // itself failed) already says so in its own code.
  if (result.status === 409) failure.reason = result.audit.reason;
  return json(failure, acceptEncoding, result.status);
}

/**
 * A phone just changed this herd's shape or its names — take a fresh look before answering.
 *
 * WHY EVERY MUTATING ROUTE ENDS HERE. The phone's next act after a tab rename is to revalidate, and
 * what it revalidates is the STATE ENGINE's snapshot. Without this the engine would still be holding
 * the pre-change herd, and the strip would keep the old label until the adapter's census caught up —
 * up to the bound the adapter declares (`topologyLatency`), which on a censusing multiplexer is long
 * enough for an operator to conclude the rename did not work and do it again.
 *
 * The create routes already hand back the identity they created, and that stays: it is what lets the
 * phone navigate into a new pane at once. This is about the STRIP being right, which no create
 * response can carry.
 *
 * Cheap where it is already fresh — a pushing adapter's `refresh()` resolves immediately (see the
 * port) — so this costs a listing only on the adapters that actually needed one.
 *
 * IT STARTS THE ENGINE'S RE-READ AND DOES NOT WAIT FOR IT. `pokeNow()` fires a poll, so the route
 * answers before that poll lands, and a phone that revalidates on the answer can still read the old
 * herd. Measured on the dev lane on 2026-10-21: a new pane label reached `/api/snapshot` 100 to
 * 117 ms after the answer, and a read sent within 100 ms of it missed the label 44 times in 44. So the
 * phone also stamps a topology burst after a create, a close or a rename (web/src/lib/poll-intent.ts
 * `stampTopology`), which reads again 300 ms on.
 */
async function settleTopology(herdr: Pick<MuxAdapter, "refresh">, engine: Pick<StateEngine, "pokeNow">): Promise<void> {
  try {
    await herdr.refresh();
  } catch (err) {
    // A refresh that could not happen leaves the herd exactly as stale as it already was, and the
    // write it follows SUCCEEDED — reporting a failure here would tell the operator their rename
    // did not land when it did.
    console.warn(`[refresh] after a write: ${errorText(err)}`);
  }
  engine.pokeNow();
}

// Close a pane ("kill the agent"). Structural op — strictly less powerful than the text/keys
// injection the bridge already allows, so it stays within the existing remote-shell threat model.
async function closePane(
  herdr: MuxAdapter,
  engine: StateEngine,
  paneId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  const closed = await herdr.closePane(paneId);
  if (!closed.ok) {
    return json(
      { ok: false, ...apiError("pane.close_failed", { reason: closed.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  audit.record({ action: "pane.close", paneId, session, device, detail: {} });
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

/**
 * Put a pane on the OPERATOR's own screen — the "Show in terminal" row, and nothing else.
 *
 * The only route in the bridge that moves a human's terminal, and it exists because the alternative
 * — following the phone's navigation automatically — would move it as a side effect of scrolling a
 * list. It is a write like any other: same device gate, same audit line, no body to validate.
 *
 * `unsupported` arrives here as a failure with the adapter's own sentence, and that is correct
 * BEHIND a UI that hides the row when the capability is absent: the row is gone, so this answer is
 * only ever seen by a client whose config is stale.
 */
async function focusPane(
  herdr: MuxAdapter,
  engine: StateEngine,
  paneId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  const focused = await herdr.setFocus(paneId);
  if (!focused.ok) {
    return json(
      { ok: false, ...apiError("pane.focus_failed", { reason: focused.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  audit.record({ action: "pane.focus", paneId, session, device, detail: {} });
  // `focused` is a fact the snapshot reports, so moving it is a change the phone's next poll must
  // carry — otherwise the pane the operator just showed on their terminal would keep reading as
  // unfocused for as long as the adapter's declared bound (ADR 0031).
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

/** Attach ledger activity timestamps and optional `manualUnseen` flag at serialise time. */
export function withPaneActivity(pane: AgentView, entry: PaneActivity | undefined): AgentView {
  if (!entry) return pane;
  const next: AgentView = { ...pane, lastActiveAt: entry.activeAt, lastSeenAt: entry.seenAt };
  // The newest bell no attached terminal had in front (ADR 0206); newer than `lastSeenAt` reads unseen.
  if (entry.bellAt !== undefined) next.lastBellAt = entry.bellAt;
  if (entry.unreadAt !== undefined && entry.activeAt > entry.seenAt) next.manualUnseen = true;
  return next;
}

/**
 * The answer of `POST /api/pane/:id/seen` (ADR 0201): the state the pane has now, and whether this call
 * changed it. `requestId` is echoed when the caller named one. The route SETS A VALUE: a repeat leaves the
 * same state, so it needs no once-per-id store and a client token's call may omit the id (bridge/owner-client.ts
 * leaves it out of ONCE_PATHS on purpose).
 */
export interface SeenAnswer {
  ok: true;
  seen: boolean;
  changed: boolean;
  requestId?: string;
}

/** A refusal of the seen route: the real status of {@link SEEN_STATUS} and the body `{ ok: false, code, error }`. */
function seenRefusal(code: SeenStatusCode, acceptEncoding: string | null): Response {
  return json({ ok: false, ...apiError(code) } satisfies ActionResponse, acceptEncoding, SEEN_STATUS[code]);
}

export async function seenPane(
  activity: Pick<ActivityLedger, "setSeen">,
  engine: Pick<StateEngine, "current" | "pokeNow">,
  paneId: string,
  req: Request,
  audit: Pick<AuditLog, "record">,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; `seen` is checked below.
    body = (await req.json()) as JsonValue;
  } catch {
    return seenRefusal("seen.bad_body", ae);
  }
  const fields = asJsonRecord(body) ?? {};
  if (typeof fields.seen !== "boolean") return seenRefusal("seen.bad_body", ae);
  const now = engine.current();
  const pane = realAgentPanes(now.agents).find((p) => p.paneId === paneId);
  // A shell or a trick's page is a row of this machine that never has a seen mark: a code of its own, so a
  // client stops offering the mark there instead of reading the list again for a session that is gone.
  const known = pane !== undefined || [...now.agents, ...now.shellPanes].some((p) => p.paneId === paneId);
  if (!known) return seenRefusal("seen.not_found", ae);
  if (pane === undefined || pane.kind === "shell") return seenRefusal("seen.not_agent", ae);
  if (pane.status !== "done" && pane.status !== "idle") return seenRefusal("seen.not_settled", ae);
  const changed = activity.setSeen(session, paneId, fields.seen);
  audit.record({ action: "pane.seen", paneId, session, device, detail: { seen: fields.seen } });
  engine.pokeNow();
  const requestId = typeof fields.requestId === "string" && REQUEST_ID.test(fields.requestId) ? fields.requestId : undefined;
  const answer: SeenAnswer = requestId === undefined ? { ok: true, seen: fields.seen, changed } : { ok: true, seen: fields.seen, changed, requestId };
  return json(answer, ae);
}

// Set or clear a pane's label. Structural metadata op — strictly less powerful than the text/keys
// injection the bridge already allows, so it stays within the existing remote-shell threat model.
// The body's `label` must be a string or null; a blank string clears (so a user can wipe a label by
// saving an empty field), which we send to Herdr as `label: null`.
export async function renamePane(
  herdr: Pick<MuxAdapter, "renamePane" | "renameTab" | "refresh" | "capabilities">,
  engine: Pick<StateEngine, "current" | "pokeNow">,
  paneId: string,
  req: Request,
  audit: Pick<AuditLog, "record">,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  if (fields.label !== null && typeof fields.label !== "string") return text("bad label", 400);
  const trimmed = typeof fields.label === "string" ? fields.label.trim() : "";
  const label = trimmed.length > 0 ? trimmed : null;
  const renamed = await herdr.renamePane(paneId, label);
  if (!renamed.ok) {
    return json(
      { ok: false, ...apiError("pane.rename_failed", { reason: renamed.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  const tabRenamed = label !== null && (await renameSoleTab(herdr, engine, paneId, label));
  audit.record({ action: "pane.rename", paneId, session, device, detail: { label, tabRenamed } });
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

/**
 * A pane renamed from the phone also renames its tab when the pane is alone in it. A launcher row names the
 * tab it starts after the row's label ("cc danger"), and the terminal's tab bar shows the tab name, so a
 * pane renamed on the phone would keep showing the row's label there. With one pane the tab and the pane are
 * one thing to the person; a tab with two or more panes keeps its name. Returns whether the tab was renamed.
 */
async function renameSoleTab(
  herdr: Pick<MuxAdapter, "renameTab" | "capabilities">,
  engine: Pick<StateEngine, "current">,
  paneId: string,
  label: string,
): Promise<boolean> {
  if (!supportsCapability(herdr.capabilities, "renameTab")) return false;
  const snapshot = engine.current();
  const pane = [...snapshot.agents, ...snapshot.shellPanes].find((p) => p.paneId === paneId);
  if (pane === undefined) return false;
  const tab = snapshot.tabs.find((t) => t.tabId === pane.tabId);
  if (tab === undefined || tab.paneCount !== 1) return false;
  // Best effort: a tab left with its old name costs a label, never the pane rename that already landed.
  try {
    const renamed = await herdr.renameTab(tab.tabId, label);
    return renamed.ok;
  } catch {
    // Swallowed: the pane is renamed; the tab name is cosmetic.
    return false;
  }
}

/**
 * Validate an untrusted tab-rename body's `label`. A tab label is a NON-null, NON-empty string:
 * herdr's `tab.rename` rejects `null`, and an empty string is stored literally (a blank tab chip)
 * rather than clearing to the default number — both live-verified 2026-07-19. So, unlike a pane label
 * (where a blank field clears to `null`), Collie has no "clear" for a tab and rejects a blank label.
 * Pure + exported so the rule is unit-testable without standing up Bun.serve.
 */
export function normalizeTabLabel(
  v: JsonValue | undefined,
): { ok: true; label: string } | { ok: false; error: string } {
  if (typeof v !== "string") return { ok: false, error: "bad label" };
  const label = v.trim();
  if (!label) return { ok: false, error: "label required" };
  return { ok: true, label };
}

// Set a tab's label. Structural metadata op — strictly less powerful than the text/keys injection the
// bridge already allows, so it stays within the existing remote-shell threat model. A tab has no
// "clear" (see normalizeTabLabel): a blank label is a 400, not a reset to the tab number.
//
// The tab is all it renames. A one-pane tab's name already names its session through the name rule
// (pane-name.ts `givenName`: a person's names come before the agent's title, #815), so no pane label is
// copied from it; a copy would go stale at the next rename made anywhere else.
export async function renameTab(
  herdr: Pick<MuxAdapter, "renameTab" | "refresh">,
  engine: Pick<StateEngine, "pokeNow">,
  tabId: string,
  req: Request,
  audit: Pick<AuditLog, "record">,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const parsed = normalizeTabLabel(asJsonRecord(body)?.label);
  if (!parsed.ok) return text(parsed.error, 400);
  const renamed = await herdr.renameTab(tabId, parsed.label);
  if (!renamed.ok) {
    return json(
      { ok: false, ...apiError("tab.rename_failed", { reason: renamed.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  audit.record({ action: "tab.rename", session, device, detail: { tabId, label: parsed.label } });
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

/** The refusal for an adapter that cannot name a space: it has no `renameSpace` (capabilities.ts). */
const NO_SPACE_RENAME = "This multiplexer does not take a new name for a space from here.";

// Set a space's name, on an adapter that declares `renameSpace`. The same body and the same rule as a tab: a
// blank label is a 400. Only a durable program has the method today, and it answers with its own refusal
// (`rename-refused`) when it will not take the name.
export async function renameSpace(
  herdr: Pick<MuxAdapter, "renameSpace" | "refresh">,
  engine: Pick<StateEngine, "pokeNow">,
  spaceId: string,
  req: Request,
  audit: Pick<AuditLog, "record">,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; the label is checked below.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const parsed = normalizeTabLabel(asJsonRecord(body)?.label);
  if (!parsed.ok) return text(parsed.error, 400);
  const renamed =
    herdr.renameSpace === undefined
      ? muxUnsupported("renameSpace", NO_SPACE_RENAME)
      : await herdr.renameSpace(spaceId, parsed.label);
  if (!renamed.ok) {
    return json(
      { ok: false, ...apiError("space.rename_failed", { reason: renamed.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  audit.record({ action: "space.rename", session, device, detail: { spaceId, label: parsed.label } });
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

// Close a tab, killing every pane inside it (live-verified 2026-07-19: the tab's panes disappear with
// it — see HERDR_API.md). Structural op — no more powerful than closing those panes one-by-one, which
// the bridge already allows via pane.close — so it stays within the existing remote-shell threat
// model. No body: the tab id is in the path.
async function closeTab(
  herdr: MuxAdapter,
  engine: StateEngine,
  tabId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  const closed = await herdr.closeTab(tabId);
  if (!closed.ok) {
    return json(
      { ok: false, ...apiError("tab.close_failed", { reason: closed.detail }) } satisfies ActionResponse,
      ae,
    );
  }
  audit.record({ action: "tab.close", session, device, detail: { tabId } });
  await settleTopology(herdr, engine);
  return json({ ok: true } satisfies ActionResponse, ae);
}

// Create a new tab in a workspace, opening a fresh shell pane (you then launch your own agent in
// it). Structural — no more privilege than typing into an existing pane (you can already spawn a
// shell that way). `cwd` omitted => inherits the workspace dir. session.* stays unexposed.
export async function createTab(
  herdr: MuxAdapter,
  engine: StateEngine,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  deps: CreateDeps = {},
): Promise<Response> {
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  // Each field is CHECKED rather than declared: a non-string `workspaceId` used to reach `.trim()`
  // and throw a TypeError out of the handler.
  const workspaceId = typeof fields.workspaceId === "string" ? fields.workspaceId.trim() : undefined;
  const tabLabel = typeof fields.label === "string" ? fields.label : undefined;
  const cwd = typeof fields.cwd === "string" ? fields.cwd : undefined;
  const ae = req.headers.get("accept-encoding");
  if (!workspaceId) {
    return json({ ok: false, ...apiError("tab.workspace_required") } satisfies CreateResponse, ae);
  }
  const receipts = deps.receipts ?? memoryLaunchReceipts();
  const rawId = fields.requestId;
  if (rawId !== undefined && !isRequestId(rawId)) return text("bad requestId", 400);
  const requestId = rawId;
  const clock = deps.wait ?? {};
  const deadline = deps.deadline ?? {};
  const earlier = requestId === undefined ? null : earlierLaunch(receipts, requestId);
  if (earlier !== null) return launchJson(await withinDeadline(earlier, deadline), ae);
  const work = (async (): Promise<LaunchAnswer> => {
    const made = await createRecorded({
      herdr,
      receipts,
      requestId,
      wanted: { kind: "tab", spaceId: workspaceId, cwd, label: tabLabel },
      failed: "tab.create_failed",
      clock,
      call: () => herdr.createTab({ spaceId: workspaceId, label: tabLabel, cwd }),
    });
    if (!made.ok) return made.answer;
    const created = made.pane;
    return guardPending(receipts, requestId, async () => {
      // The adapter answers with the space id when the create call doesn't carry a label back; the
      // snapshot we already hold knows the real one, and that lookup is cheaper than a round trip.
      const workspaceLabel =
        engine.current().workspaces.find((w) => w.workspaceId === created.spaceId)?.label ??
        created.spaceLabel;
      audit.record({
        action: "tab.create",
        paneId: created.paneId,
        session,
        device,
        detail: { workspaceId, label: tabLabel, cwd, requestId },
      });
      await settleTopology(herdr, engine);
      await settleCreate(receipts, requestId, created, workspaceLabel);
      return {
        ok: true,
        pane: {
          paneId: created.paneId,
          workspaceId: created.spaceId,
          workspaceLabel,
          tabId: created.tabId,
          cwd: created.cwd,
        },
      } satisfies LaunchAnswer;
    });
  })();
  if (requestId !== undefined) receipts.track(requestId, work);
  return launchJson(await withinDeadline(work, deadline), ae);
}

// Create a new workspace ("space") with a fresh shell pane. `cwd` defaults to the session's folder
// from `spaces.toml` `[folders]`, else the user's home dir, when the client doesn't specify one (typing a path on a phone is painful), it's a shell, so you
// can cd from there. Same structural-only threat model as createTab.
//
// A create that WORKED, and that named a folder, puts the folder the multiplexer REPORTED for the new
// pane at the top of this machine's Recent list (#289, bridge/folders.ts). The reported one, not the
// typed text: a typo that failed never gets here, and two spellings of one folder that the multiplexer
// resolves alike are one entry. A blank field means home, and home is never an entry, so it records
// nothing — and neither does a refusal. The request body is unchanged: the phone sends nothing extra for this. Exported so
// `bun test` can drive it with a fake adapter, exactly as `launch` below is.
export async function createWorkspace(
  herdr: MuxAdapter,
  engine: StateEngine,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  folders?: Pick<FolderSurface, "recordRecent">,
  // The operator's folder for this session (`spaces.toml` `[folders]`), already checked to exist.
  sessionFolder?: string,
  deps: CreateDeps = {},
): Promise<Response> {
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction. Every field is checked below
    // before it is used — which is the point: the shape this used to be *declared* as was the
    // client's claim, never a fact.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  // Checked, not declared — see createTab.
  const typed = typeof fields.cwd === "string" ? fields.cwd.trim() : "";
  const cwd = typed || sessionFolder || homedir();
  const label = typeof fields.label === "string" ? fields.label : undefined;
  const ae = req.headers.get("accept-encoding");
  const receipts = deps.receipts ?? memoryLaunchReceipts();
  const rawId = fields.requestId;
  if (rawId !== undefined && !isRequestId(rawId)) return text("bad requestId", 400);
  const requestId = rawId;
  const clock = deps.wait ?? {};
  const deadline = deps.deadline ?? {};
  const earlier = requestId === undefined ? null : earlierLaunch(receipts, requestId);
  if (earlier !== null) return launchJson(await withinDeadline(earlier, deadline), ae);
  const work = (async (): Promise<LaunchAnswer> => {
    const made = await createRecorded({
      herdr,
      receipts,
      requestId,
      wanted: { kind: "space", cwd, label },
      failed: "workspace.create_failed",
      clock,
      call: () => herdr.createSpace({ cwd, label }),
    });
    if (!made.ok) return made.answer;
    const created = made.pane;
    return guardPending(receipts, requestId, async () => {
      audit.record({
        action: "workspace.create",
        paneId: created.paneId,
        session,
        device,
        detail: { label, cwd, requestId },
      });
      // Never throws: a list that could not be saved costs a Recent entry, never the space just made.
      if (typed !== "" && folders !== undefined) await folders.recordRecent(created.cwd);
      await settleTopology(herdr, engine);
      await settleCreate(receipts, requestId, created, created.spaceLabel);
      return {
        ok: true,
        pane: {
          paneId: created.paneId,
          workspaceId: created.spaceId,
          workspaceLabel: created.spaceLabel,
          tabId: created.tabId,
          cwd: created.cwd,
        },
      } satisfies LaunchAnswer;
    });
  })();
  if (requestId !== undefined) receipts.track(requestId, work);
  return launchJson(await withinDeadline(work, deadline), ae);
}

/** What a tab or space create reaches beyond its request. Every field defaults for a test. */
export interface CreateDeps {
  /** The receipts of launches and creates that carry a request id. Absent: an in-memory store. */
  receipts?: LaunchReceiptSurface;
  /** The clock the look at the snapshot runs on (bridge/create-confirm.ts); production passes nothing. */
  wait?: LookClock;
  /** The clock the member's one deadline ({@link MEMBER_DEADLINE_MS}) runs on; production passes nothing. */
  deadline?: LookClock;
}

/**
 * How a create that may have timed out came out. `looked` is set when the pane was NOT the create's own
 * answer but one found in the snapshot, and holds what the snapshot called its agent: a pane found that way
 * is a guess until the route has read that it is a bare shell.
 */
type CreateMade =
  | { readonly ok: true; readonly pane: MuxCreatedPane; readonly looked: { readonly agent: string } | null }
  | { readonly ok: false; readonly answer: LaunchAnswer };

/**
 * The part of a launch, a tab or a space create that asks the multiplexer for the pane (M100 spec 04).
 * A receipt `pending` is written first when the request carries an id. A fresh snapshot is read right
 * before the create, as the look's "before". The create then runs; one that timed out (`unconfirmed`) is
 * looked up in the snapshot (bridge/create-confirm.ts). The result is the pane, or the answer to give: a
 * plain failure only when the multiplexer REFUSED the create (the receipt is forgotten, so the id may run
 * again), or `write_outcome_unknown` when it did not answer and the look did not find the pane (the receipt
 * becomes `unknown` and stays: "not seen in 4 s" is a time-out, and the create may land after it). A throw
 * settles the receipt too: `unknown` once the multiplexer was asked, forgotten before.
 */
/**
 * What a create asks for: a tab or a space, which a lost answer is looked up by (bridge/create-confirm.ts), or a
 * pane beside a pane, which is NEVER looked up (M110, ADR 0193). The type keeps a split away from the look:
 * `lookForCreated` takes a {@link CreateWanted}, and that union has no pane.
 */
type RecordedWanted = CreateWanted | { readonly kind: "pane" };

/** One create, as {@link createRecorded} runs it. */
interface CreateJob {
  herdr: Pick<MuxAdapter, "snapshot">;
  receipts: LaunchReceiptSurface;
  requestId: string | undefined;
  wanted: RecordedWanted;
  failed: "workspace.create_failed" | "tab.create_failed" | "pane.create_failed";
  clock: LookClock;
  call: () => Promise<MuxOutcome<MuxCreatedPane>>;
}

/**
 * The answer to a create the multiplexer refused. A split names its anchor, so its refusals say what they mean
 * (M110): an anchor closed between the check and the split is `launch.pane_unknown`, a split the adapter does
 * not have is `launch.place_unsupported`, and anything else is `pane.create_failed` with the multiplexer's own
 * sentence. A tab and a space answer `failed` with that sentence, as they always did.
 */
function refusedCreate(job: Pick<CreateJob, "wanted" | "failed">, outcome: MuxRefusalOutcome): LaunchAnswer {
  if (job.wanted.kind === "pane" && outcome.reason === "gone") return { ok: false, ...apiError("launch.pane_unknown") };
  if (job.wanted.kind === "pane" && outcome.reason === "unsupported") {
    return { ok: false, ...apiError("launch.place_unsupported", { reason: "no_capability", capability: outcome.capability }) };
  }
  return { ok: false, ...apiError(job.failed, { reason: outcome.detail }) };
}

async function createRecorded(job: CreateJob): Promise<CreateMade> {
  const { receipts, requestId, wanted } = job;
  let written = false;
  let asked = false;
  let handedOn = false;
  try {
    if (requestId !== undefined) {
      await receipts.record({ requestId, at: Date.now(), state: "pending" });
      written = true;
    }
    // A split is never looked up, so it reads no "before": `before` is the look's input, and a pane has none.
    const before = wanted.kind === "pane" ? { look: false as const } : { look: true as const, wanted, known: await snapshotBefore(job.herdr, job.clock) };
    asked = true;
    const outcome = await job.call();
    if (outcome.ok) {
      handedOn = true;
      return { ok: true, pane: outcome.value, looked: null };
    }
    if (outcome.reason === "unconfirmed") {
      if (!before.look) {
        // A SPLIT IS NEVER ADOPTED BY A LOOK (ADR 0193). No look in the snapshot, nothing typed: the answer is
        // unknown at once, and the receipt keeps the id from ever splitting again. A tab or a space is found
        // again by its folder or its label; a pane has neither, and "the one new pane in that tab" may be one
        // another caller or the person at the desk made a moment ago. A line typed into it would run in their pane.
        if (requestId !== undefined) await receipts.record({ requestId, at: Date.now(), state: "unknown" });
        handedOn = true;
        return { ok: false, answer: unknownCreate(outcome.detail) };
      }
      // A tab or a space. Without a "before" (`null`: the snapshot could not be read) nothing can be told apart
      // from what was already there, so the look is not run.
      const look = before.known === null ? ({ kind: "unread" } as const) : await lookForCreated(job.herdr, before.known, before.wanted, job.clock);
      if (look.kind === "found") {
        handedOn = true;
        return { ok: true, pane: look.pane, looked: { agent: look.agent } };
      }
      // Nothing found is not nothing made: the look ended at its bound, and the adapter's own call may land
      // after it. The receipt is kept as `unknown`, so the same id answers unknown and never creates again.
      if (requestId !== undefined) await receipts.record({ requestId, at: Date.now(), state: "unknown" });
      handedOn = true;
      return { ok: false, answer: unknownCreate(outcome.detail) };
    }
    if (requestId !== undefined) await receipts.forget(requestId);
    handedOn = true;
    return { ok: false, answer: refusedCreate(job, outcome) };
  } finally {
    // A throw (an adapter that did not answer, a disk that did not write) must not leave `pending` behind.
    if (written && !handedOn && requestId !== undefined) {
      if (asked) await receipts.record({ requestId, at: Date.now(), state: "unknown" });
      else await receipts.forget(requestId);
    }
  }
}

/**
 * Run the steps after a create that made a pane. A throw in one leaves the receipt `pending` for ever:
 * the pane is there and the id must not run again, so it becomes `unknown` and the throw goes on.
 */
async function guardPending<T>(receipts: LaunchReceiptSurface, requestId: string | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const held = requestId === undefined ? undefined : receipts.get(requestId);
    if (requestId !== undefined && held !== undefined && isUnsettled(held) && held.state === "pending") {
      await receipts.record({ requestId, at: Date.now(), state: "unknown" });
    }
    throw err;
  }
}

/**
 * One deadline on the member's whole run of a launch, a tab or a space create ({@link MEMBER_DEADLINE_MS}).
 * Past it the answer is `write_outcome_unknown` at once, and the run goes on: it settles its own receipt as
 * the pane or as unknown, and a retap with the same id joins it or replays it.
 */
async function withinDeadline(run: Promise<LaunchAnswer>, clock: LookClock): Promise<LaunchAnswer> {
  const answer = await withinTime(run, MEMBER_DEADLINE_MS, clock);
  return answer === "timeout" ? unknownCreate(LAUNCH_UNKNOWN_TEXT) : answer;
}

/** The create that made a pane, settled: the pending receipt becomes the pane it names. */
async function settleCreate(
  receipts: LaunchReceiptSurface,
  requestId: string | undefined,
  created: MuxCreatedPane,
  workspaceLabel: string,
  placed?: LaunchPlace,
): Promise<void> {
  if (requestId === undefined) return;
  const receipt: LaunchReceipt = { requestId, at: Date.now(), workspaceId: created.spaceId, workspaceLabel, paneId: created.paneId, tabId: created.tabId, cwd: created.cwd };
  // Assigned, never spread: a tab's or a space's own route stores no placement and its receipt is as before.
  if (placed !== undefined) receipt.placed = placed;
  await receipts.record(receipt);
}

/** A create nobody could confirm: it says so and carries the multiplexer's own sentence. */
function unknownCreate(detail: string): LaunchAnswer {
  return { ok: false, code: "write_outcome_unknown", error: detail };
}

/**
 * A launch or create answer as a response. A refusal whose code is in {@link LAUNCH_STATUS} takes that status
 * (`write_outcome_unknown` is the crew link's 504 body); every other refusal of a create is a 200 with
 * `ok: false`, as it always was (`tab.create_failed`, `workspace.create_failed`).
 */
function launchJson(answer: LaunchAnswer, acceptEncoding: string | null): Response {
  if (!answer.ok && "code" in answer && answer.code === "write_outcome_unknown") {
    return forwardError("write_outcome_unknown", answer.error, launchStatus("write_outcome_unknown"));
  }
  const status = answer.ok ? undefined : launchStatusOf(answer.code);
  return json(answer, acceptEncoding, status);
}

// ── Worktrees ────────────────────────────────────────────────────────────────
//
// A branch is made from a FOLDER the New sheet names (ADR 0093): `repoForBranch` finds the repo from
// it, and the folder rule (bridge/worktree-folder.ts) runs at plan and again at create. The older
// routes scoped to a SPACE (ADR 0032) had no caller left and were removed in 1.20.0.

/**
 * What an earlier create with the same `requestId` answered, rebuilt from its receipt (ADR 0089).
 *
 * The label and tab come off the snapshot when the pane is still there; a pane that is gone keeps the
 * receipt's own facts, and the phone's navigation then finds out the usual way.
 */
function replayOf(receipt: WorktreeReceipt, engine: StateEngine): WorktreeCreateResponse {
  const snap = engine.current();
  const pane = [...snap.agents, ...snap.shellPanes].find((p) => p.paneId === receipt.paneId);
  const space = snap.workspaces.find((w) => w.workspaceId === receipt.workspaceId);
  return {
    ok: true,
    alreadyOpen: false,
    replayed: true,
    launcherStarted: receipt.launcherStarted,
    pane: {
      paneId: receipt.paneId,
      workspaceId: receipt.workspaceId,
      workspaceLabel: space?.label ?? receipt.branch,
      tabId: pane?.tabId ?? "",
      cwd: receipt.path,
    },
  };
}

/** A create's answer while another request with the same id is still running it: the same answer. */
async function joined(running: Promise<WorktreeCreateResponse>): Promise<WorktreeCreateResponse> {
  const answer = await running;
  return answer.ok ? { ...answer, replayed: true } : answer;
}

/**
 * The half of a create that touches the disk and the multiplexer, run at most once per `requestId`.
 *
 * Git makes the checkout on this host (bridge/worktree-add.ts, M81), and the multiplexer is asked
 * only to open the folder as a space, so the same create works on every multiplexer that opens one.
 */
async function runWorktreeCreate(
  herdr: MuxAdapter,
  engine: StateEngine,
  repoRoot: string,
  branch: string,
  base: string | undefined,
  // The row to start once the space is open, and `lead` when it is a lead row this member was sent.
  launcher: Pick<PickedLaunch, "row" | "source" | "afterTyped">,
  requestId: string | undefined,
  audit: AuditLog,
  device: string | null,
  session: string,
  receipts: WorktreeReceiptSurface,
  bases: WorktreeBaseSurface,
  wait: PaneReadyOptions,
  // The folder the checkout is made in (ADR 0093), already checked; absent is Herdr's default folder.
  path: string | undefined,
  // Where Herdr's default folder is read from: the home folder and Herdr's own config.
  folderDeps: WorktreeAddDeps,
  // Run once the checkout is open, before the answer: the New sheet's memory of this repo's choices.
  afterCreate?: () => Promise<void>,
): Promise<WorktreeCreateResponse> {
  // `base` and `path` join the request only when there is one.
  let request: WorktreeAddRequest = { repoRoot, branch };
  if (base !== undefined) request = { ...request, base };
  if (path !== undefined) request = { ...request, path };
  const added = await addWorktree(folderDeps, request);
  if (!added.ok && added.code === "worktree.target_exists") {
    return { ok: false, ...apiError(added.code, { path: added.path, reason: added.detail }) };
  }
  if (!added.ok) return { ok: false, ...apiError(added.code, { reason: added.detail }) };
  // `worktree` tells the adapter the folder is a linked checkout of this repo, so a multiplexer that
  // keeps its own worktree record (Herdr) files the space under it. One that does not ignores it.
  // A retry on a finished checkout (`existed`) first looks for the space that already shows it, so a
  // multiplexer with no memory of the folder is never asked to open it twice (bridge/worktree-reuse.ts).
  const reused = added.existed ? await spaceShowing(herdr, added.path) : null;
  const opened =
    reused !== null
      ? muxOk(reused.pane)
      : await herdr.createSpace({ cwd: added.path, label: branchSlug(branch), worktree: { repoRoot } });
  if (!opened.ok) {
    // The half-done case gets its OWN code, because the recovery is the opposite one: the checkout is
    // on disk and only the opening failed. It stays, and a retry finds it (`existed`) and only opens.
    return {
      ok: false,
      ...apiError("worktree.created_not_opened", { reason: `${opened.detail} (the checkout is at ${added.path})` }),
    };
  }
  const created = opened.value;
  // Written only now, once the checkout is open: a half-done create records it on the retry that opens it.
  // The branch rides with it, so a folder made again later on another branch shows no stale base.
  if (base !== undefined) await bases.record(created.cwd, { base, branch, createdAt: Date.now() });
  if (afterCreate !== undefined) await afterCreate();
  let launcherStarted = false;
  let launcherError: string | undefined;
  const row = launcher.row;
  if (row !== undefined && reused !== null && !reused.fresh) {
    // The space was open before this request and its pane is not a bare shell: never type into it.
    launcherError = "this folder was already open and its pane is in use, so the launcher was not started";
  } else if (row !== undefined) {
    const sent = await typeIntoFreshShell(herdr, created.paneId, row.command, wait, "worktree");
    launcherStarted = sent.ok;
    if (sent.ok) launcher.afterTyped?.(session, created.paneId);
    if (!sent.ok) launcherError = sent.error;
  }
  // `launcher` redacts under COLLIE_AUDIT_CONTENT=none like `command` on a launch; `requestId` is an
  // id the phone minted and survives it (audit.ts METADATA_KEYS).
  audit.record({
    action: "worktree.create",
    paneId: created.paneId,
    session,
    device,
    detail: {
      branch,
      base,
      repoRoot,
      requestId,
      launcher: row?.command,
      launcherStarted: row === undefined ? undefined : String(launcherStarted),
      path,
      source: launcher.source,
      reusedSpace: reused === null ? undefined : "true",
    },
  });
  if (requestId !== undefined) {
    await receipts.record({
      requestId,
      at: Date.now(),
      workspaceId: created.spaceId,
      paneId: created.paneId,
      path: created.cwd,
      branch,
      launcherStarted,
    });
  }
  await settleTopology(herdr, engine);
  const answer: WorktreeCreateResponse = {
    ok: true,
    alreadyOpen: false,
    launcherStarted,
    pane: {
      paneId: created.paneId,
      workspaceId: created.spaceId,
      workspaceLabel: created.spaceLabel,
      tabId: created.tabId,
      cwd: created.cwd,
    },
  };
  if (launcherError !== undefined) answer.launcherError = launcherError;
  return answer;
}

// ── A branch from a FOLDER: the New sheet's Where field (M48, ADR 0093) ──────────────────────────
//
// The New sheet names a FOLDER (typed, or from Recent and Favourites), which may be open in no space
// at all, so these two find the repo from the folder: the nearest `.git` at or above it, then git's
// own `--git-common-dir` to reach the MAIN checkout of a linked worktree, the folder Herdr calls the
// repo root. Git runs hardened and argv only (`askGit`, bridge/worktree-base.ts). On the host the
// request addresses, like every worktree route (ADR 0126 point 6).

/** The repo a folder belongs to, as real paths. */
interface FolderRepo {
  /** The real path of the folder's own work tree (the folder `.git` was found in). */
  workTree: string;
  /** The real path of the repo's main checkout. */
  repoRoot: string;
}

/** What the folder routes reach beyond the route's arguments. Every field defaults for a test. */
export interface FolderWorktreeDeps {
  ask?: GitAsk;
  fs?: FolderFs;
  home?: string;
  readHerdrConfig?: HerdrConfigRead;
  /** The "Worktree folder" setting: when set, it is where the default puts a branch. Absent is unset. */
  folderSetting?: Pick<WorktreeFolderSettingSurface, "get">;
}

/** The repo `folder` sits in, or `null` when it is in none (or is not there). */
async function repoForBranch(folder: string, deps: FolderWorktreeDeps): Promise<FolderRepo | null> {
  const fs = deps.fs ?? diskFolderFs;
  let real: string;
  try {
    real = await fs.realpath(folder);
    if (!(await fs.isDirectory(real))) return null;
  } catch {
    return null;
  }
  const workTree = await nearestWorkTree(real, fs);
  if (workTree === null) return null;
  const common = await (deps.ask ?? askGit)(workTree, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common === null || common === "") return null;
  // Git for Windows answers `C:/Users/…/.git`, with forward slashes: normalised first, or no path
  // ends in `\.git` and a linked worktree would pass for its own main checkout.
  const commonDir = normalize(common);
  const main = commonDir.endsWith(`${sep}.git`) ? dirname(commonDir) : workTree;
  try {
    return { workTree, repoRoot: await fs.realpath(main) };
  } catch {
    return null;
  }
}

/** The branch the folder's own checkout is on, when it is a NAMED one. */
async function currentBranchOf(workTree: string, ask: GitAsk): Promise<string | null> {
  const name = await ask(workTree, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return name !== null && isValidWorktreeBranch(name) ? name : null;
}

/** Whether git itself accepts `branch` as a new branch name. Checked after the static rule. */
async function gitAcceptsBranch(repoRoot: string, branch: string, ask: GitAsk): Promise<boolean> {
  if (!isValidWorktreeBranch(branch)) return false;
  return (await ask(repoRoot, ["check-ref-format", "--branch", branch])) !== null;
}

/**
 * `GET /api/worktree/plan?cwd=<folder>[&branch=<name>][&parent=<folder>]` — what a branch from this
 * folder would be, before Start: the repo, its default branch and the folder's own branch, this
 * repo's remembered choices, Herdr's default folder for the branch, and the "Other folder" target or
 * the rule it breaks. A read: it creates nothing, and the create runs every check again.
 */
export async function planWorktree(
  req: Request,
  choices: WorktreeChoiceSurface,
  deps: FolderWorktreeDeps = {},
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  const url = new URL(req.url);
  const home = deps.home ?? homedir();
  const ask = deps.ask ?? askGit;
  const cwd = askedFolder(url.searchParams.get("cwd") ?? undefined, home);
  if (cwd === undefined || cwd === false) {
    return json({ ok: false, ...apiError("worktree.folder_invalid") } satisfies WorktreePlanResponse, ae, 400);
  }
  const repo = await repoForBranch(cwd, deps);
  if (repo === null) {
    return json(
      { ok: false, ...apiError("worktree.not_a_repo", { reason: "this folder is not in a Git work tree" }) } satisfies WorktreePlanResponse,
      ae,
    );
  }
  const [defaultBranch, currentBranch] = await Promise.all([
    resolveDefaultBranch(repo.repoRoot, ask),
    currentBranchOf(repo.workTree, ask),
  ]);
  const answer: WorktreePlanResponse = {
    ok: true,
    repoRoot: repo.repoRoot,
    defaultBranch,
    currentBranch,
  };
  const remembered = choices.get(repo.repoRoot);
  if (remembered !== undefined) {
    answer.remembered = { base: remembered.base, folder: remembered.folder };
    if (remembered.parent !== undefined) answer.remembered.parent = remembered.parent;
  }
  const branch = (url.searchParams.get("branch") ?? "").trim();
  if (branch !== "") {
    answer.branchValid = await gitAcceptsBranch(repo.repoRoot, branch, ask);
    if (answer.branchValid) {
      const fs = deps.fs ?? diskFolderFs;
      const dir = deps.folderSetting?.get();
      if (dir === undefined) {
        const path = await herdrDefaultTarget(repo.repoRoot, branch, home, deps.readHerdrConfig);
        answer.defaultTarget = await defaultTargetOf(repo.repoRoot, path, branch, fs);
        answer.defaultSource = "rule";
      } else {
        // The setting runs the folder rule here as it does at create, so the sheet never promises a
        // folder the create would refuse. A folder the child rule refuses is still where the default
        // WOULD put it: shown as existing, with git's state, the way Herdr's own default is.
        const set = await resolveSetFolderTarget({ dir, branch, repoRoot: repo.repoRoot, home, fs });
        answer.defaultSource = "setting";
        if (set.ok) answer.defaultTarget = await defaultTargetOf(repo.repoRoot, set.path, branch, fs);
        else if (set.code === "worktree.target_exists" && set.path !== undefined) {
          answer.defaultTarget = { path: set.path, exists: true };
          if (set.detail !== undefined) answer.defaultTarget.reason = set.detail;
        } else {
          answer.defaultRefusal = apiError(set.code, folderRefusalDetail(set, dir));
        }
      }
      const parent = (url.searchParams.get("parent") ?? "").trim();
      if (parent !== "") {
        const outcome = await resolveParentTarget({ parent, branch, repoRoot: repo.repoRoot, home, fs: deps.fs });
        answer.parentTarget = outcome.ok
          ? { ok: true, path: outcome.path }
          : { ok: false, ...apiError(outcome.code, folderRefusalDetail(outcome, parent)) };
      }
    }
  }
  return json(answer, ae);
}

/**
 * The plan's verdict on Herdr's default folder, asked of git the way the parent path is (spec 08).
 * `exists` is true only when the create would refuse the folder: one git lists as the same finished
 * worktree on this branch reads false, because the create then only opens it, so a retry after a
 * half-done create is not blocked on the phone. Another state git lists comes with its `reason`; a
 * plain folder that git does not list has none.
 */
async function defaultTargetOf(
  repoRoot: string,
  path: string,
  branch: string,
  fs: Pick<FolderFs, "exists">,
): Promise<{ path: string; exists: boolean; reason?: string }> {
  if (!(await fs.exists(path))) return { path, exists: false };
  const match = await worktreeMatchOf(repoRoot, path, branch);
  if (match === null || match.kind === "absent") return { path, exists: true };
  if (match.kind === "same") return { path, exists: false };
  return { path, exists: true, reason: targetExistsDetail(match) };
}

/** The detail of a folder refusal: the folder it names, and git's state of it when there is one. */
function folderRefusalDetail(outcome: { path?: string; detail?: string }, parent: string): ApiErrorDetail {
  const path = outcome.path ?? parent;
  return outcome.detail === undefined ? { path } : { path, reason: outcome.detail };
}

/**
 * `POST /api/worktree` — a new branch in a new folder, opened as its own space, from the folder the
 * New sheet names, and optionally an agent or a row started in it.
 *
 * The body is `{ cwd, branch, base?, folder?, requestId?, harness? | command? | shell? }`. `base` is
 * `parseBase`'s shape (ADR 0089). `folder` is `{ kind: "default" }` (absent means the same: the
 * checkout goes in Herdr's default folder, bridge/worktree-add.ts) or `{ kind: "parent", parent }`,
 * which runs the whole folder rule (bridge/worktree-folder.ts) right here, every time. Git makes the
 * checkout and the multiplexer opens it as a space (M81). The launch kinds are `POST /api/launch`'s;
 * none at all is a plain shell. `requestId` replays through the worktree receipts (ADR 0089).
 */
export async function createWorktreeAt(
  herdr: MuxAdapter,
  engine: StateEngine,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  getLaunchers: () => Promise<Launcher[]>,
  deps: FolderWorktreeDeps & {
    /**
     * True when the call came over the crew link from this machine's lead. A carried `row` is taken
     * only then AND with the lead's `X-Collie-Lead-Row` mark on the request (ADR 0127 point 3).
     */
    viaCrew?: boolean;
    receipts: WorktreeReceiptSurface;
    bases?: WorktreeBaseSurface;
    choices?: WorktreeChoiceSurface;
    harnesses?: Pick<HarnessProbe, "launch">;
    folders?: Pick<FolderSurface, "recordRecent">;
    wait?: PaneReadyOptions;
    /** This machine's accounts (M101): an `account` on the body starts the agent under it. */
    accounts?: Accounts;
  },
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; every field is checked below.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  const home = deps.home ?? homedir();
  const ask = deps.ask ?? askGit;
  const receipts = deps.receipts;
  const refuse = (code: ErrorCode, detail: ApiErrorDetail = {}, status = 400): Response =>
    json({ ok: false, ...apiError(code, detail) } satisfies WorktreeCreateResponse, ae, status);

  const rawId = fields.requestId;
  if (rawId !== undefined && !isRequestId(rawId)) return text("bad requestId", 400);
  const requestId = rawId;
  if (requestId !== undefined) {
    const stored = receipts.get(requestId);
    if (stored) return json(replayOf(stored, engine), ae);
    const running = receipts.inflight(requestId);
    if (running) return json(await joined(running), ae);
  }

  // Everything that can be refused without a disk or a git process, first.
  const branch = typeof fields.branch === "string" ? fields.branch.trim() : "";
  if (branch === "") return refuse("worktree.branch_required", {}, 200);
  if (!isValidWorktreeBranch(branch)) return refuse("worktree.invalid_branch");
  const parsedBase = parseBase(fields.base);
  if (!parsedBase.ok) return refuse("worktree.invalid_base");
  const folder = parseFolderChoice(fields.folder);
  if (folder === null) return refuse("worktree.folder_invalid");
  // `run` counts as named so a one-off line on a branch is refused (ADR 0095), never read as a shell, and
  // so do `account` and `signIn` (M101): alone they name no agent, and `pickLaunch` refuses them.
  const named = ["command", "harness", "shell", "run", "account", "signIn"].some((k) => fields[k] !== undefined && fields[k] !== null && fields[k] !== false);
  const picked = named
    ? await pickLaunch(fields, getLaunchers, deps.harnesses, null, leadRowGate(req, deps.viaCrew, home), deps.accounts)
    : ({ kind: "shell", row: undefined } as const);
  if (picked instanceof Response) return picked;
  const cwd = askedFolder(fields.cwd, home);
  if (cwd === undefined || cwd === false) return refuse("worktree.folder_invalid");

  // The repo, the branch as git reads it, and the starting point.
  const repo = await repoForBranch(cwd, deps);
  if (repo === null) return refuse("worktree.not_a_repo", { reason: "this folder is not in a Git work tree" }, 200);
  if (!(await gitAcceptsBranch(repo.repoRoot, branch, ask))) return refuse("worktree.invalid_branch");
  const resolved = await resolveBase(parsedBase.base, repo.repoRoot, ask);
  if (!resolved.ok) return refuse("worktree.invalid_base");

  // The folder rule, at use time, every time (ADR 0093).
  let path: string | undefined;
  if (folder.kind === "parent") {
    const outcome = await resolveParentTarget({ parent: folder.parent, branch, repoRoot: repo.repoRoot, home, fs: deps.fs });
    if (!outcome.ok) return refuse(outcome.code, folderRefusalDetail(outcome, folder.parent));
    path = outcome.path;
  }

  // The default folder when the machine's "Worktree folder" setting is set: the same rule, run now.
  // `path` stays the explicit parent only (it is what the sheet remembers); `target` is what is made.
  let target = path;
  const settingDir = folder.kind === "default" ? deps.folderSetting?.get() : undefined;
  if (settingDir !== undefined) {
    const outcome = await resolveSetFolderTarget({ dir: settingDir, branch, repoRoot: repo.repoRoot, home, fs: deps.fs });
    if (!outcome.ok) return refuse(outcome.code, folderRefusalDetail(outcome, settingDir));
    target = outcome.path;
  }

  // Checked again with no await between it and `track`, so two requests with one id that both got
  // past the check above cannot both start a create.
  if (requestId !== undefined) {
    const stored = receipts.get(requestId);
    if (stored) return json(replayOf(stored, engine), ae);
    const running = receipts.inflight(requestId);
    if (running) return json(await joined(running), ae);
  }
  const baseKind: BaseKind = parsedBase.base?.kind === "ref" ? "current" : "default";
  const choices = deps.choices;
  const remember =
    choices === undefined
      ? undefined
      : () => {
          const choice: WorktreeChoice = { base: baseKind, folder: folder.kind, at: Date.now() };
          if (path !== undefined) choice.parent = dirname(path);
          return choices.record(repo.repoRoot, choice);
        };
  const work = runWorktreeCreate(
    herdr,
    engine,
    repo.repoRoot,
    branch,
    resolved.ref,
    picked,
    requestId,
    audit,
    device,
    session,
    receipts,
    deps.bases ?? memoryWorktreeBases(),
    deps.wait ?? {},
    target,
    { home, readHerdrConfig: deps.readHerdrConfig },
    remember,
  );
  if (requestId !== undefined) receipts.track(requestId, work);
  return json(await work, ae);
}

/** A create body's `folder`: absent or `{ kind: "default" }`, or a parent string; `null` for anything else. */
function parseFolderChoice(
  raw: JsonValue | undefined,
): { kind: "default" } | { kind: "parent"; parent: string } | null {
  if (raw === undefined || raw === null) return { kind: "default" };
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.kind === "default") return { kind: "default" };
  if (raw.kind === "parent" && typeof raw.parent === "string" && raw.parent.trim() !== "") {
    return { kind: "parent", parent: raw.parent };
  }
  return null;
}

// GET /api/launchers — this host's own rows, read live off its `launchers.toml`. Exported and
// pulled out of the inline route so it's directly testable with a fake `getLaunchers`, exactly like
// `launch` below: the route registration (gate, `?host=` forward) stays pinned by
// server.test.ts's "every session-scoped route resolves through the gate" source read, and this
// function is what answers once that has already happened.
//
// `harnesses` rides along when the route is built with a probe (ADR 0091): the agents this host can
// start by id and whether each binary is on its login PATH. A bridge that predates the New sheet
// sends no such field, and that absence is how the phone recognises an older crew member.
//
// `folders` is the lead's folder questions (ADR 0127), passed only for a call over the crew link: each
// is answered with whether that path is a folder here, `~` read as this machine's home.
export async function launchersRoute(
  getLaunchers: () => Promise<Launcher[]>,
  acceptEncoding: string | null,
  harnesses?: Pick<HarnessProbe, "list">,
  adding?: { merged: () => Promise<MergedLaunchers>; file: string; recent?: () => Promise<RecentRun[]> },
  starters?: () => Promise<MuxStarters>,
  folders?: readonly string[],
): Promise<Response> {
  const rows = await getLaunchers();
  const body: LaunchersResponse = { launchers: rows, home: homedir() };
  if (folders !== undefined && folders.length > 0) body.folders = folderAnswers(folders, body.home);
  if (harnesses !== undefined) body.harnesses = await harnesses.list();
  // ADR 0094: the switches, this machine's `launchers.toml` path, the recipes, the rows held back, and
  // the one list the New page draws, each item with its availability here and its reason code.
  if (adding !== undefined) {
    const merged = await adding.merged();
    body.adding = addingBody(merged, adding.file);
    body.items = launcherItems(body.harnesses, merged);
    // ADR 0102: what a durable program offers to start, ahead of the rest of the agents. A program that
    // cannot be reached lists none, so a failed read is no row, never a failed list.
    if (starters !== undefined) body.items = [...starterItems(await starters().catch(() => ({ hostName: "", starters: [], reachable: false }))), ...body.items];
    // ADR 0095: the one-off lines run here, listed even while `[phone] run` is off, each then unavailable.
    if (adding.recent !== undefined) body.recentRuns = recentRunsWire(await adding.recent(), merged.switches.run);
  }
  return json(body, acceptEncoding);
}

// ── Rows a phone added (ADR 0094, bridge/launcher-adds.ts) ─────────────────────────────────────────
//
// Three writes, one per act: add, remove, rename. The ORDER is the folder routes' and is what makes
// them safe: the caller's write gate first, then its resolver, and only then THIS machine's own store.
// Since ADR 0127 point 4 the lead answers all three from its own store whatever `?host=` says: the
// browser's resolver for them never forwards (see `ADDED_LAUNCHER_PATHS`), so the row joins the
// crew's rows instead of landing on one member. A member a phone reaches directly keeps its own store.

/** The three phone writes the lead answers itself for any `?host=` (ADR 0127 point 4). */
export const ADDED_LAUNCHER_PATHS: ReadonlySet<string> = new Set([
  "/api/launchers/added",
  "/api/launchers/added/remove",
  "/api/launchers/added/rename",
]);

/** The crew-only forget: the lead tells a member to drop the rows a revoked device added through it. */
export const FORGET_DEVICE_PATH = "/api/launchers/added/forget-device";

/** What the added-launcher routes need of their caller. */
export type AddedRouteCaller = Pick<RouteCaller, "gate" | "resolve" | "device" | "audit" | "via">;

/** Serve one of the three added-launcher writes, or `null` when `pathname` is none of them. */
export async function serveAddedLauncherRoute(
  req: Request,
  pathname: string,
  caller: AddedRouteCaller,
  sources: LauncherSources,
): Promise<Response | null> {
  const act =
    pathname === "/api/launchers/added"
      ? addLauncher
      : pathname === "/api/launchers/added/remove"
        ? removeLauncher
        : pathname === "/api/launchers/added/rename"
          ? renameLauncher
          : null;
  if (act === null || req.method !== "POST") return null;
  const denied = caller.gate("write");
  if (denied) return denied;
  const rt = await caller.resolve();
  if (rt instanceof Response) return rt;
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; each act checks every field.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const answer: RouteAnswer = await act(body, {
    sources,
    device: caller.device(),
    via: caller.via === "crew" ? "crew" : "local",
    audit: caller.audit,
    session: rt.name,
  });
  return json(answer.body, req.headers.get("accept-encoding"), answer.status);
}

// ── The one-off command history (ADR 0095, bridge/recent-runs.ts) ───────────────────────────────
//
// Two writes: remove one line, or clear the list. The added-launcher routes' order, for their reason:
// the write gate first, then the resolver (which forwards a `?host=` call to the member whose history
// it is), and only then THIS machine's own file. Any paired write device may change it.

/** Serve one of the two history writes, or `null` when `pathname` is neither. */
export async function serveRecentRunRoute(
  req: Request,
  pathname: string,
  caller: Pick<RouteCaller, "gate" | "resolve" | "device" | "audit">,
  recent: RecentRunSurface,
): Promise<Response | null> {
  const act =
    pathname === "/api/launch/recent/remove" ? removeRecentRun : pathname === "/api/launch/recent/clear" ? clearRecentRuns : null;
  if (act === null || req.method !== "POST") return null;
  const denied = caller.gate("write");
  if (denied) return denied;
  const rt = await caller.resolve();
  if (rt instanceof Response) return rt;
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; each act checks every field.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const answer: RecentRouteAnswer = await act(body, { recent, device: caller.device(), audit: caller.audit, session: rt.name });
  return json(answer.body, req.headers.get("accept-encoding"), answer.status);
}

// ── Sent (ADR 0107) ─────────────────────────────────────────────────────────────────────────────
//
// `GET /api/sent` reads this machine's record of shell lines; `POST /api/sent/remove` and
// `/api/sent/clear` change it. All three are session-scoped so `?host=` forwards them to the member
// whose file it is, and all three need the paired token (reads since 1.18.0). The pure halves are in
// bridge/sent.ts; this owns the gates, the forward and the response.

/** What {@link serveSentRoute} reads beyond the request. */
export interface SentRouteDeps {
  sent: SentSurface;
  self: () => SentSelf;
  redact: boolean;
  home: string;
  /** A lead's members, for `scope=all`; `null` on a bridge that leads no crew, or answers its lead. */
  members: (() => SentMember[]) | null;
}

/** Serve the three Sent routes, or `null` when `url` is none of them. */
export async function serveSentRoute(
  req: Request,
  url: URL,
  caller: Pick<RouteCaller, "gate" | "resolve" | "device" | "audit">,
  deps: SentRouteDeps,
): Promise<Response | null> {
  const { pathname } = url;
  const ae = req.headers.get("accept-encoding");
  if (pathname === "/api/sent" && req.method === "GET") {
    const denied = caller.gate("read");
    if (denied) return denied;
    // A `?host=` call is answered by that member, scope and all: a member has no members of its own.
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    const query = parseSentQuery(url.searchParams);
    if (typeof query === "string") return text(query, 400);
    const local = await sentAnswerHere(deps.sent, query, deps.self(), deps.redact, deps.home);
    if (query.scope !== "all" || deps.members === null) return json(local, ae);
    return json(await mergeSentAnswers(local, deps.members(), query, deps.redact), ae);
  }
  const act = pathname === "/api/sent/remove" ? removeSent : pathname === "/api/sent/clear" ? clearSent : null;
  if (act === null || req.method !== "POST") return null;
  const denied = caller.gate("write");
  if (denied) return denied;
  const rt = await caller.resolve();
  if (rt instanceof Response) return rt;
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; each act checks every field.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const answer: SentWriteAnswer = await act(body, { sent: deps.sent, device: caller.device(), audit: caller.audit, session: rt.name });
  return answer.status === 200 ? json(answer.body, ae) : text(answer.text, answer.status);
}

/**
 * Every member of a lead's crew as Sent asks it: `GET /api/sent?scope=here` through the ordinary
 * forward, with the phone's device and the lead's own mask. A member the registry cannot resolve to
 * a link answers a 503, which reads as `unreachable`.
 */
export function sentMembersOf(lead: Pick<CrewLead, "contributions" | "resolve" | "forward">, device: string | null, redact: boolean): SentMember[] {
  return lead.contributions().map(({ state, name }) => ({
    host: state.memberId,
    label: name,
    ask: async (params, signal) => {
      const resolved = lead.resolve({ kind: "member", id: state.memberId });
      if (resolved === undefined || resolved.kind !== "peer") return new Response("host unreachable", { status: 503 });
      const url = new URL(`http://collie.invalid/api/sent?${params.toString()}`);
      url.searchParams.set("host", state.memberId);
      // The merge's own signal rides the forward: at its budget the member's read is aborted, also while
      // the lead's mask is still reading the whole answer (review round 9).
      return lead.forward(new Request(url, { signal }), url, resolved, { device, mask: redact ? maskForwardedAnswer : undefined });
    },
  }));
}

// ── Check a typed line (ADR 0095, amendment) ────────────────────────────────────────────────────
//
// `POST /api/launch/check { run }` answers `{ ok: true, noPrompts, problem? }` and nothing else: the
// character rule and the no-prompts scan, on the line as a run would clean it. It is a READ, so it
// stands on the read gate and, with `?host=`, the resolver forwards it to the member whose scan it
// is. It touches no multiplexer, no history and no audit log, and it does not look at `[phone] run`
// or at a paired device: the run itself still does both.

/** Serve the line check, or `null` when `pathname` is not its path. */
export async function serveLaunchCheckRoute(
  req: Request,
  pathname: string,
  caller: Pick<RouteCaller, "gate" | "resolve">,
): Promise<Response | null> {
  if (!(pathname === "/api/launch/check" && req.method === "POST")) return null;
  const denied = caller.gate("read");
  if (denied) return denied;
  const rt = await caller.resolve();
  if (rt instanceof Response) return rt;
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; the check reads one string.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const asked = asJsonRecord(body);
  if (asked === null) return text("bad body", 400);
  const line = typeof asked.run === "string" ? asked.run : undefined;
  return json(checkRunLine(line) satisfies LaunchCheckResponse, req.headers.get("accept-encoding"));
}

// ── Accounts (M101, ADR 0141, bridge/accounts-routes.ts) ──────────────────────────────────────────
//
// Three routes: `GET /api/accounts` reads this machine's accounts, `POST /api/accounts` adds one and
// `POST /api/accounts/remove` forgets one. The gate first, then the resolver (which forwards a `?host=`
// call to the member whose folders they are), then THIS machine's own service. A bridge built with no
// service, and every Windows host, answers the read with `accounts.unavailable`, and the app hides the
// feature as it does for an older bridge.

/** The accounts routes, or `null` when `pathname` is none of them. */
export async function serveAccountsRoute(
  req: Request,
  pathname: string,
  caller: Pick<RouteCaller, "gate" | "resolve" | "device" | "audit">,
  accounts: Accounts | undefined,
): Promise<Response | null> {
  const ae = req.headers.get("accept-encoding");
  if (pathname === "/api/accounts" && req.method === "GET") {
    const denied = caller.gate("read");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    const body = accounts === undefined ? null : await accounts.body();
    if (body === null) return json({ ok: false, ...apiError("accounts.unavailable") }, ae, 404);
    return json(body, ae);
  }
  const act = pathname === "/api/accounts" ? "add" : pathname === "/api/accounts/remove" ? "remove" : null;
  if (act === null || req.method !== "POST") return null;
  const denied = caller.gate("write");
  if (denied) return denied;
  const rt = await caller.resolve();
  if (rt instanceof Response) return rt;
  if (accounts === undefined) return json({ ok: false, ...apiError("accounts.unavailable") }, ae, 404);
  let body: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; the service checks every field.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const who = { device: caller.device(), audit: caller.audit, session: rt.name };
  const answer = act === "add" ? await accounts.add(body, who) : await accounts.remove(body, who);
  return json(answer.body, ae, answer.status);
}

// ── The "Worktree folder" setting (ADR 0093, note of 2026-11-13) ──────────────────────────────────
//
// Two routes: `GET /api/worktree/folder` reads this machine's setting and `POST /api/worktree/folder/set`
// saves or clears it. The write is gated like every write (a read-only device sees it and cannot change
// it) and chooses where checkouts land, so it is one audit line, with the act and never the path. Both
// are session-scoped like the folder list: `caller.resolve()` forwards a `?host=` call to the member
// whose disk the folder is on. The gate first, then the resolver, then this machine's own store.

/** The setting's routes, or `null` when `pathname` is neither. */
export async function serveWorktreeFolderRoute(
  req: Request,
  pathname: string,
  caller: Pick<RouteCaller, "gate" | "resolve" | "device" | "audit">,
  setting: WorktreeFolderSettingSurface,
  deps: { home?: string; fs?: FolderFs; readHerdrConfig?: HerdrConfigRead } = {},
): Promise<Response | null> {
  const ae = req.headers.get("accept-encoding");
  if (pathname === "/api/worktree/folder" && req.method === "GET") {
    const denied = caller.gate("read");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    return json(await worktreeFolderAnswer(setting, deps), ae);
  }
  if (pathname === "/api/worktree/folder/set" && req.method === "POST") {
    const denied = caller.gate("write");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    let body: JsonValue;
    try {
      // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseWorktreeFolderBody`
      // accepts one storable string or null and nothing else.
      body = (await req.json()) as JsonValue;
    } catch {
      return text("bad body", 400);
    }
    const parsed = parseWorktreeFolderBody(body);
    if (parsed === undefined) return text("bad body", 400);
    const { saved, answer } = await saveWorktreeFolder(setting, parsed, deps);
    if (!answer.ok) return json(answer, ae);
    if (!saved) return text("could not save", 500);
    caller.audit.record({
      action: "worktree.folder",
      session: rt.name,
      device: caller.device(),
      detail: { act: parsed.dir === null ? "clear" : "set" },
    });
    return json(answer, ae);
  }
  return null;
}

// ── The new-space folder list (#289, bridge/folders.ts) ──────────────────────────
//
// Two routes, one per act: `GET /api/folders` reads this machine's list, `POST /api/folders/star`
// stars or unstars one of its folders. A read and a write, gated as such: a read-only device can see
// the list and cannot change it, exactly as it can see a pane and cannot type into it.
//
// Pulled out of `serveSessionRoute` into one exported function so `bun test` can hold the ORDER that
// makes it safe with a fake caller: the gate first, then the resolver (which forwards a `?host=`
// call to the peer that owns the folders and hands back its answer untouched), and only then this
// machine's own store. `server.test.ts`'s "every session-scoped route resolves through the gate"
// read counts the two `caller.resolve()` calls below with the rest.

/** What the folder routes need of their caller: its gate and its resolver, and nothing else. */
export type FolderRouteCaller = Pick<RouteCaller, "gate" | "resolve">;

/** The list as the phone reads it: both lists, plus the home dir they were never allowed to hold. */
export function foldersBody(folders: FolderSurface): FoldersResponse {
  return { ...folders.current(), home: folders.home };
}

/**
 * Validate an untrusted `POST /api/folders/star` body: `{ folder, starred }`, a non-empty folder
 * string no longer than {@link MAX_FOLDER_CHARS} and a boolean. Anything else is `null` → 400. The
 * folder is only a string to compare: the store refuses one that is not already in its lists, so a
 * phone can star what a multiplexer reported and nothing else (bridge/folders.ts).
 */
export function parseStarFolderRequest(v: JsonValue | undefined): { folder: string; starred: boolean } | null {
  const o = asJsonRecord(v);
  if (o === null || typeof o.folder !== "string" || typeof o.starred !== "boolean") return null;
  if (o.folder === "" || o.folder.length > MAX_FOLDER_CHARS) return null;
  return { folder: o.folder, starred: o.starred };
}

/** The folder routes, or `null` when `pathname` is none of them. `folders` absent answers the list and the star with 404, `browse` absent the browser. */
export async function serveFolderRoute(
  req: Request,
  pathname: string,
  caller: FolderRouteCaller,
  folders: FolderSurface | undefined,
  browse?: FolderBrowseContext,
): Promise<Response | null> {
  const ae = req.headers.get("accept-encoding");
  // The folder browser (#467, bridge/folder-browse.ts): the sub-folders of the folder the field names,
  // under home, with the Files view's bound and its gate (`device-read`, ADR 0083), because it shows
  // what is on the disk rather than what this bridge recorded. Session-scoped for `/api/folders`'
  // reason: `?host=` lists THAT member's disk. The text goes through the New page's own resolver.
  if (pathname === "/api/folders/browse" && req.method === "GET") {
    const denied = caller.gate("device-read");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    if (browse === undefined) return text("not found", 404);
    const raw = new URL(req.url).searchParams.get("path") ?? "";
    if (raw.length > MAX_FOLDER_CHARS) return unknownPath();
    const asked = askedFolder(raw, browse.home);
    if (asked === false) return unknownPath();
    const answer = await browseFolders(browse, asked ?? browse.home);
    if (answer === UNKNOWN_PATH) return unknownPath();
    return json(answer satisfies FolderBrowseResponse, ae);
  }
  // The Folder field's completion while a person types (bridge/folder-browse.ts, `completeFolders`):
  // the browser's bound, gate and `?host=` forward, so a member lists its own disk, and a member that
  // predates the route answers its 404, which the phone takes as no list. `device-read` is the device
  // half of the Start gate (`write`) without the `Origin` rule a GET cannot meet: a device that may not
  // start an agent here gets the 403 and no folders. Every refusal past the gate is the EMPTY answer,
  // never a reason, and a listing that has not answered after {@link COMPLETE_TIMEOUT_MS} is empty too.
  if (pathname === "/api/folders/complete" && req.method === "GET") {
    const denied = caller.gate("device-read");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    if (browse === undefined) return text("not found", 404);
    const raw = new URL(req.url).searchParams.get("path") ?? "";
    if (raw.trim() === "" || raw.length > MAX_FOLDER_CHARS) return json(NO_COMPLETION satisfies FolderCompleteResponse, ae);
    const { folder, fragment } = splitCompleteText(raw, browse.host);
    const asked = askedFolder(folder, browse.home);
    if (asked === false) return json(NO_COMPLETION satisfies FolderCompleteResponse, ae);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Readonly<FolderCompleteResponse>>((resolve) => {
      timer = setTimeout(() => resolve(NO_COMPLETION), COMPLETE_TIMEOUT_MS);
    });
    const answer = await Promise.race([completeFolders(browse, asked ?? browse.home, fragment), late]).finally(() => clearTimeout(timer));
    return json(answer satisfies FolderCompleteResponse, ae);
  }
  if (pathname === "/api/folders" && req.method === "GET") {
    const denied = caller.gate("read");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    if (folders === undefined) return text("not found", 404);
    return json(foldersBody(folders), ae);
  }
  if (pathname === "/api/folders/star" && req.method === "POST") {
    const denied = caller.gate("write");
    if (denied) return denied;
    const rt = await caller.resolve();
    if (rt instanceof Response) return rt;
    if (folders === undefined) return text("not found", 404);
    let body: JsonValue;
    try {
      // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseStarFolderRequest`
      // rejects anything that is not one bounded folder string and one boolean.
      body = (await req.json()) as JsonValue;
    } catch {
      return text("bad body", 400);
    }
    const parsed = parseStarFolderRequest(body);
    if (parsed === null) return text("bad body", 400);
    let outcome: Awaited<ReturnType<FolderSurface["star"]>>;
    try {
      outcome = await folders.star(parsed.folder, parsed.starred);
    } catch (err) {
      console.warn(`[folders] star not saved: ${errorText(err)}`);
      return text("the folder list could not be saved", 500);
    }
    if (!outcome.ok) {
      const refusal =
        outcome.code === "folders.unknown"
          ? apiError(outcome.code, { folder: parsed.folder })
          : apiError(outcome.code, { max: MAX_FAVOURITES });
      return jsonError(refusal, 409, ae);
    }
    return json(foldersBody(folders), ae);
  }
  return null;
}

/** Who is asking `POST /api/notifications/clear`: the read gate, and the paired device it names. */
export interface NotificationsClearCaller {
  gate(): Response | null;
  /** The requesting device's pairing label, or `null` (the host's own CLI credential names none). */
  device(): string | null;
}

/** One session of this collie, as clear-all reaches it: its coordinator, its slot, its seen ledger. */
export interface ClearSession {
  /** The session's herd slot (`herdTagFor`), whose pane slots are `paneTag(herdTag, paneId)`. */
  herdTag: string;
  coordinator: Pick<NotificationCoordinator, "retractFinished" | "outstandingPaneIds">;
  /** Stamp every pane of the session seen (`ActivityLedger.noteAllSeen`), answering the panes. */
  markAllSeen(): string[];
}

/**
 * `POST /api/notifications/clear`: what opening every pane of this collie through Collie does, as
 * one request, and nothing that path does not.
 *
 * A pane read the page marks as seen does three things on the bridge: it stamps the pane seen (ADR
 * 0003), the next poll's `retractSeen` then retracts a finished alert of that pane, and it tells push
 * that the reading device's slot for the pane is shut (`Push.noteSeen`, rule 2, on a row whose page
 * said `closesOwn`). This does the same for every pane of every session here: `noteAllSeen`, then
 * `retractFinished` at once rather than at the next poll, then `noteSeen` for the asker. A pane whose
 * alert is still out after that (blocked on the operator) is left as it is, slot included: its
 * question stands, and its count stays in the icon.
 *
 * Read-level, like snooze: clearing what you have been told is not driving a terminal. A crew
 * member's panes are not reached: their seen lives on that machine (ADR 0003) and this route is not
 * forwarded (CREW_PROTOCOL.md §5). Answers the slots it cleared, for the page to close and zero as a
 * pane read does (web/src/lib/clear-notifications.ts). Exported so the gate and the attribution are
 * tested without a server.
 */
export function serveNotificationsClear(
  caller: NotificationsClearCaller,
  sessions: () => ClearSession[],
  push: Pick<Push, "noteSeen">,
  acceptEncoding: string | null,
): Response {
  const denied = caller.gate();
  if (denied) return denied;
  const device = caller.device();
  const clearedSlots: string[] = [];
  for (const { herdTag, coordinator, markAllSeen } of sessions()) {
    const panes = markAllSeen();
    coordinator.retractFinished();
    const still = new Set(coordinator.outstandingPaneIds());
    for (const paneId of panes) if (!still.has(paneId)) clearedSlots.push(paneTag(herdTag, paneId));
  }
  // After every retraction, as a read's `noteSeen` follows its own: a clear queued in the same burst
  // finds the asker's slot shut when it flushes.
  if (device !== null) for (const tag of clearedSlots) push.noteSeen(device, tag);
  const body: NotificationsClearResponse = { clearedSlots };
  return json(body, acceptEncoding);
}

// ── Machines (ADR 0084) ──────────────────────────────────────────────────────────
//
// Three routes, none forwardable: the lead (or a solo collie) holds every machine's last sample, its
// day of minutes and its alert rules, so a `?host=` addresses nothing here. A peer has no watch and
// refuses all three with the `/api/crew` refusal, for that route's reason. Pulled out of the inline
// dispatch so `bun test` can drive the gate, the refusals and the audit line with a fake caller.

/** What the machine routes need of their caller: the gate, who is asking, and the audit trail. */
export interface MachineRouteCaller {
  gate(level: "read" | "write"): Response | null;
  /** The requesting device's name across both gates, or `null` when neither names one. */
  device(): string | null;
  audit(entry: AuditEntry): void;
}

/** A whole number from the query between `min` and `max`, or `null` when absent or anything else. */
function queryCount(req: Request, key: string, min: number, max: number): number | null {
  const raw = new URL(req.url).searchParams.get(key);
  if (raw === null || !/^\d{1,16}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

/** The three machine routes, or `null` when `pathname` is none of them. */
export async function serveMachinesRoute(
  req: Request,
  pathname: string,
  caller: MachineRouteCaller,
  machines: MachineSurface | undefined,
): Promise<Response | null> {
  const ae = req.headers.get("accept-encoding");
  if (pathname === "/api/machines") {
    if (req.method !== "GET") return text("method not allowed", 405);
    // Read-level, like `/api/crew`: a report from memory that dials nobody.
    const denied = caller.gate("read");
    if (denied) return denied;
    if (machines === undefined) return jsonError(apiError("crew.not_lead"), 404, ae);
    // `?spark=N` (1..60) adds each row's last N complete minutes for the dashboard's small charts.
    // Opt-in, so the answer without it is the one the Machines pages always had.
    const spark = queryCount(req, "spark", 1, SPARK_MAX_MINUTES);
    return json(spark === null ? machines.rows() : machines.rows({ spark }), ae);
  }
  const route = MACHINE_ROUTE.exec(pathname);
  if (route === null) return null;
  const id = route[1]!;
  const isHistory = route[2] === "history";
  if (req.method !== (isHistory ? "GET" : "POST")) return text("method not allowed", 405);
  // The history is a read. A rule is a WRITE: it decides what every subscribed device is told, so it
  // takes the device gates a send takes, and it is audited.
  const denied = caller.gate(isHistory ? "read" : "write");
  if (denied) return denied;
  if (machines === undefined) return jsonError(apiError("crew.not_lead"), 404, ae);
  const unknownMachine = () => jsonError(apiError("host.unknown", { host: id }), 404, ae);
  if (isHistory) {
    // `?since=<ms>` keeps the minutes starting at or after it: the page reads the day once, then
    // only what it has not seen. Anything that is not a whole, non-negative number is ignored.
    const since = queryCount(req, "since", 0, Number.MAX_SAFE_INTEGER);
    const body = since === null ? machines.history(id) : machines.history(id, since);
    return body === null ? unknownMachine() : json(body, ae);
  }
  const entry = machines.entry(id);
  if (entry === undefined) return unknownMachine();
  let raw: JsonValue;
  try {
    // SAFETY: `Request.json()` output IS a JsonValue by construction; `parseMachineAlerts` re-checks
    // every field of it before any of it is used.
    raw = (await req.json()) as JsonValue;
  } catch {
    return text("bad request", 400);
  }
  const alerts = parseMachineAlerts(raw);
  if (alerts === null) return text("bad alerts", 400);
  const stored = await machines.setAlerts(id, alerts);
  if (stored === null) return unknownMachine();
  // The machine rides the envelope's `host`, absent for this collie's own machine as on every other
  // line, and the rule rides as numbers, which no `audit.content` setting redacts.
  const detail: AuditDetail = {};
  if (stored.cpu !== undefined) {
    detail.cpuAbove = stored.cpu.above;
    detail.cpuForMin = stored.cpu.forMin;
  }
  if (stored.mem !== undefined) {
    detail.memAbove = stored.mem.above;
    detail.memForMin = stored.mem.forMin;
  }
  if (stored.disk !== undefined) {
    detail.diskAbove = stored.disk.above;
    detail.diskForMin = stored.disk.forMin;
  }
  const row: AuditEntry = { action: "machine.alerts", detail };
  const device = caller.device();
  if (device !== null) row.device = device;
  if (!entry.isLead) row.host = id;
  caller.audit(row);
  return json({ alerts: stored } satisfies MachineAlertsResponse, ae);
}

// GET /api/cache-rules — the rule catalog behind every cache chip on THIS host, plus the overrides
// the operator's own `cache-rules.toml` applies right now.
//
// A READ, and a cheap one: a dozen object literals and one mtime-checked file read. ETagged because
// the catalog only moves on a release or a file edit, so a phone that has it re-asks with one
// `if-none-match` and gets 304 for the rest of its boot.
//
// NOT FORWARDED ACROSS THE CREW LINK, and that is a decision rather than an omission. A peer may hold
// its own override, so quoting the lead's catalog for a peer's number would cite a page that peer never
// read. The sheet on a peer's pane says where the number was read instead (ADR 0041, Decision 11).
export async function cacheRulesRoute(
  getOverrides: () => Promise<readonly CacheOverride[]>,
  acceptEncoding: string | null,
  ifNoneMatch: string | null,
): Promise<Response> {
  const overrides = await getOverrides();
  const byId = new Map(overrides.map((o) => [o.ruleId, o]));
  const rules: CacheRuleWire[] = allCacheRules().map((rule) => {
    const row: CacheRuleWire = {
      id: rule.id,
      label: rule.label,
      ttlSeconds: rule.ttlSeconds.value,
      confidence: rule.ttlSeconds.confidence,
      sourceTitle: rule.ttlSeconds.source.title,
      sourceUrl: rule.ttlSeconds.source.url,
      retrievedAt: rule.ttlSeconds.source.retrievedAt,
      slidingWindow: rule.slidingWindow,
      automatic: rule.automatic,
    };
    // One line, not the whole list: the sheet has room for the caveat that changes how the number is
    // read, and `notes` is written caveat-first.
    const note = rule.ttlSeconds.note ?? rule.notes?.[0];
    if (note !== undefined) row.note = note;
    const moved = byId.get(rule.id);
    if (moved !== undefined) {
      const overridden = { ttlSeconds: moved.ttlSeconds, sourceUrl: moved.sourceUrl, retrieved: moved.retrieved };
      row.overridden = moved.note === undefined ? overridden : { ...overridden, note: moved.note };
    }
    return row;
  });
  const body: CacheRulesResponse = { rules };
  const etag = computeEtag(JSON.stringify(body));
  if (notModified(ifNoneMatch, etag)) {
    // RFC 7232 §4.1: a 304 MUST echo the ETag and MUST carry no body.
    return new Response(null, { status: 304, headers: { etag, "cache-control": "no-store" } });
  }
  return gzipJsonResponse(body, acceptEncoding, { etag });
}


// Launch one allowlisted command, either in a new throwaway Space (from the dashboard, no pane
// context) or as a new tab beside a pane the client names (from a pane, the swipe-up switcher). The
// configured list doubles as the allowlist `POST /api/launch` matches: the client names a row by its
// `command` string and the bridge checks for exact equality against the current rows before the
// multiplexer is touched at all — the client never supplies a command line. That is the whole
// security story of the route, and why `command` is an identity and not a free-text argument.
//
// THE NEW SHEET'S THREE KINDS (ADR 0091). The body names exactly one of:
//   `command`      a `launchers.toml` row, matched exactly, as it always was;
//   `harness`      an agent id from this host's own list (`bridge/harness-launch.ts`), which the bridge
//                  turns into the line it types; an id it does not start is a 400;
//   `shell: true`  a plain shell, nothing typed;
//   `run`          a one-off line the person wrote (ADR 0095): a paired device, the operator's
//                  `[phone] run` switch and the character rule first, then typed exactly as a row
//                  is. A run that works joins this machine's history (bridge/recent-runs.ts).
// `cwd` is the folder the sheet's Where field names. It is a place to open a shell, the thing
// `POST /api/workspace` has always taken from the client, never a path anything here reads; a row's
// pinned `cwd` still wins over it. `requestId` is a UUID the phone mints per intent: a known one
// answers the pane the first request made (`replayed: true`) and runs nothing, one still in flight is
// joined (`bridge/launch-receipts.ts`). `createSpace`/`createTab` allocates the pane;
// `typeIntoFreshShell` then waits for that pane's shell to finish drawing and types the line and
// Enter into it, the same step a worktree create with a launcher takes (ADR 0089).
export async function launch(
  herdr: MuxAdapter,
  engine: StateEngine,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
  getLaunchers: () => Promise<Launcher[]>,
  // The clock this route waits on, injected so the tests drive the wait on a fake one. Production
  // passes nothing and gets the real timers.
  wait: PaneReadyOptions = {},
  deps: LaunchDeps = {},
): Promise<Response> {
  let body: JsonValue;
  try {
    // SAFETY: as createWorkspace — checked below, never trusted as declared.
    body = (await req.json()) as JsonValue;
  } catch {
    return text("bad body", 400);
  }
  const fields = asJsonRecord(body) ?? {};
  const ae = req.headers.get("accept-encoding");
  const receipts = deps.receipts ?? memoryLaunchReceipts();

  // Where the start lands (M110, ADR 0193): ONE parser turns `place` and the legacy `paneId` into ONE
  // placement, and nothing below reads either field again. A `place` it cannot read is refused first, before
  // any other field is looked at, so a later build's `place` never reaches a create as something else.
  const placed = parsePlacement(fields);
  if (!placed.ok) return startRefusal("launch.bad_place", { problem: placed.problem }, ae);
  const placement = placed.placement;
  // A start with `place` names a request id, whoever calls (M110 round 2): the receipt is what keeps a lost
  // split from being made twice, and a caller with no id would split again on its retry.
  if (placed.fromPlace && fields.requestId === undefined) return startRefusal("launch.bad_place", { problem: "no_request_id" }, ae);

  // A starter (ADR 0102) has its own receipt and never touches the multiplexer's create calls, so it
  // is handed over before the launch's own receipt and kinds are read. A starter has no terminal, so a `place`
  // that needs one (a tab or a pane) is refused: a fact about the start, before any fact about the moment.
  if (isStarterBody(fields)) {
    if (placed.fromPlace && placement.kind !== "space") return startRefusal("launch.place_unsupported", { reason: "no_terminal" }, ae);
    return launchStarter(fields, {
      mux: herdr,
      receipts: deps.starterReceipts ?? memoryStarterReceipts(),
      audit,
      device,
      session,
      json: (answer, status) => json(answer, ae, status),
      text,
    });
  }

  // The id first: a known one answers without any other field being looked at again.
  const rawId = fields.requestId;
  if (rawId !== undefined && !isRequestId(rawId)) return text("bad requestId", 400);
  const requestId = rawId;
  const replay = requestId === undefined ? null : earlierLaunch(receipts, requestId);
  if (replay !== null) return launchJson(await withinDeadline(replay, deps.deadline ?? {}), ae);

  const picked = await pickLaunch(
    fields,
    getLaunchers,
    deps.harnesses,
    { device, switches: deps.switches ?? (() => Promise.resolve({ ...DEFAULT_SWITCHES })) },
    leadRowGate(req, deps.viaCrew, deps.home ?? homedir()),
    deps.accounts,
  );
  if (picked instanceof Response) return picked;

  // The client never sends a command line, except as a one-off `run`, which met its gates above. It
  // may send where the launch opens (`placement`, parsed above), and the folder the sheet's Where field names.
  const asked = askedFolder(fields.cwd, deps.home ?? homedir());
  if (asked === false) return json({ ok: false, ...apiError("launch.bad_folder") } satisfies CreateResponse, ae, 400);
  // A folder the person named must be a directory on THIS machine's disk (on a crew the member runs
  // this, so it checks its own), before anything runs. An own row's pinned folder wins over it and is
  // this machine's operator's; a carried lead row's pinned folder was written on the lead and is
  // judged where it runs (ADR 0145 point 11). A pane's folder and home are where the multiplexer
  // already is: none is checked.
  const named = picked.source === "lead" ? (picked.row?.cwd ?? asked) : picked.row?.cwd === undefined ? asked : undefined;
  if (named !== undefined && !(await (deps.fs ?? diskFolderFs).isDirectory(named).catch(() => false))) {
    return json({ ok: false, ...apiError("launch.folder_missing", { folder: named }) } satisfies CreateResponse, ae, 400);
  }

  // Resolved here, once, so both the create call and the audit line agree on what actually ran —
  // and so a tab beside an unknown pane 404s before the multiplexer is touched at all, exactly like
  // an unlisted command does. A split also needs the multiplexer to declare `splitPane`, checked here too.
  const target = placementTarget(placement, engine, herdr, ae);
  if (target instanceof Response) return target;
  const anchorPane = target.kind === "space" ? undefined : target.anchor;
  const row = picked.row;
  // A sign-in start names no folder of the person's and runs in Collie's own empty one, never home or a
  // neighbour's (M101). An explicit `cwd`, and a row's pinned folder, still win.
  const signInDir = fields.signIn === true && deps.stateDir !== undefined ? signInFolder(deps.stateDir) : undefined;
  if (signInDir !== undefined && row?.cwd === undefined && asked === undefined) {
    const made = await (deps.fs?.makeDir ?? diskFolderFs.makeDir)(signInDir, 0o700).then(
      () => true,
      () => false,
    );
    if (!made) return json({ ok: false, ...apiError("launch.folder_missing", { folder: signInDir }) } satisfies CreateResponse, ae, 400);
  }
  const resolvedCwd = signInDir !== undefined ? (row?.cwd ?? asked ?? signInDir) : (row?.cwd ?? asked ?? anchorPane?.cwd ?? deps.sessionFolder ?? homedir());

  // Checked again with no await between it and `track`, so two requests with one id that both got
  // past the check above cannot both start a launch.
  if (requestId !== undefined) {
    const again = earlierLaunch(receipts, requestId);
    if (again !== null) return launchJson(await withinDeadline(again, deps.deadline ?? {}), ae);
  }
  const work = runLaunch(herdr, engine, {
    row,
    kind: picked.kind,
    cwd: resolvedCwd,
    target,
    requestId,
    audit,
    device,
    session,
    receipts,
    wait,
    harness: picked.harness,
    launchWindow: deps.launchWindow,
    source: picked.source,
    afterTyped: picked.afterTyped,
  });
  if (requestId !== undefined) receipts.track(requestId, work);
  // What follows a launch that worked runs when the run ends, also after the deadline below has answered.
  const afterLaunch = async (answer: LaunchAnswer): Promise<void> => {
    // A folder the sheet named that worked joins Recent, as a space created there does. Never a row's
    // pinned folder, which the operator already wrote down, and never on a failure.
    if (answer.ok && asked !== undefined && row?.cwd === undefined && deps.folders !== undefined) {
      await deps.folders.recordRecent(answer.pane.cwd);
    }
    if (!answer.ok || picked.kind !== "run" || row === undefined) return;
    // A one-off run that worked joins this machine's history, at the top (ADR 0095). Only here: a
    // refusal returned above, and a replay or a joined retry never reaches this line. A history that
    // cannot be written does not undo a run that happened.
    // A line that seems to carry a secret ran, and is not kept (bridge/recent-runs.ts).
    if (deps.recentRuns !== undefined && !looksSecret(row.command)) {
      const where = asked ?? anchorPane?.cwd ?? null;
      try {
        const recorded = await deps.recentRuns.record({ line: row.command, cwd: where, at: Date.now(), noPrompts: picked.noPrompts === true });
        if (recorded === "unwritable") console.warn("[launch] the one-off run is not in the history: commands-recent.json cannot be written");
      } catch (err) {
        console.warn(`[launch] the one-off run is not in the history: ${errorText(err)}`);
      }
    }
    // The same run joins Sent as kind `run` (ADR 0107), on this machine, after the line was typed and
    // Enter sent. The skip rules read the line as the phone sent it, before the run's own trim, so a
    // leading space keeps it out here too. The store never throws and logs no line.
    if (deps.sent !== undefined) {
      await deps.sent.record(typeof fields.run === "string" ? fields.run : row.command, asked ?? anchorPane?.cwd ?? null, "run");
    }
  };
  const answer = await withinDeadline(
    work.then(async (made) => {
      await afterLaunch(made);
      return made;
    }),
    deps.deadline ?? {},
  );
  if (!answer.ok || picked.kind !== "run" || row === undefined) return launchJson(answer, ae);
  return json({ ...answer, noPrompts: picked.noPrompts === true } satisfies CreateResponse, ae);
}

/** What `launch` needs beyond the route's own arguments. Every field defaults for a test. */
export interface LaunchDeps {
  /**
   * True when the call came over the crew link from this machine's lead (`caller.via === "crew"`).
   * A carried `row` is then run when this machine's own list has no match AND the request carries the
   * lead's `X-Collie-Lead-Row` mark (ADR 0127 point 3). Otherwise a body with `row` and no own match
   * is `launch.row_not_from_lead`.
   */
  viaCrew?: boolean;
  /** The agents this host starts by id. Absent: no `harness` body is accepted. */
  harnesses?: Pick<HarnessProbe, "launch">;
  /** Absent: an in-memory store. */
  receipts?: LaunchReceiptSurface;
  /** The receipts of starter runs (ADR 0102). Absent: an in-memory store. */
  starterReceipts?: StarterReceiptSurface;
  /** Where a launch into a named folder is recorded as Recent. Absent: nothing is recorded. */
  folders?: Pick<FolderSurface, "recordRecent">;
  /** This machine's home, for a leading `~` in `cwd`. */
  home?: string;
  /** The disk, for "is that folder there". Absent: the real one. */
  fs?: Pick<FolderFs, "isDirectory"> & Partial<Pick<FolderFs, "makeDir">>;
  /** This instance's state folder: a sign-in start with no folder runs in `sign-in` under it. Absent: as any other start. */
  stateDir?: string;
  /** The operator's `[phone]` switches; only `run` is read here. Absent: the defaults (run on). */
  switches?: () => Promise<LauncherSwitches>;
  /** Where a one-off run that worked is recorded (ADR 0095). Absent: nothing is recorded. */
  recentRuns?: Pick<RecentRunSurface, "record">;
  /** Sent, where the same run is kept as kind `run` (ADR 0107). Absent: nothing is kept. */
  sent?: Pick<SentSurface, "record">;
  /** The launch window (bridge/launch-window.ts): a `harness` launch marks its pane. Absent: nothing is marked. */
  launchWindow?: Pick<LaunchWindow, "mark"> | undefined;
  /** The operator's folder for this session (`spaces.toml` `[folders]`), checked to exist. Absent: home. */
  sessionFolder?: string;
  /** The clock the member's one deadline ({@link MEMBER_DEADLINE_MS}) runs on; production passes nothing. */
  deadline?: LookClock;
  /** This machine's accounts (M101). Absent: a launch that names one is `accounts.unavailable`. */
  accounts?: Accounts;
}

/**
 * The answer an earlier request with this id gave, or the one it is still working on; `null` for a
 * new id. SYNCHRONOUS up to that `null` on purpose: the caller's second check must not yield between
 * the look and its `track`, or two requests with one id could both start a launch.
 */
function earlierLaunch(receipts: LaunchReceiptSurface, requestId: string): Promise<LaunchAnswer> | null {
  // The run in flight first: while it goes its receipt is `pending`, and a second request joins it.
  const running = receipts.inflight(requestId);
  if (running !== undefined) return running.then((answer) => (answer.ok ? { ...answer, replayed: true } : answer));
  const stored = receipts.get(requestId);
  if (stored === undefined) return null;
  // No run in flight and no pane to name (the bridge stopped, or the create could not be confirmed): the
  // pane may exist, and a second create under this id would make a second one.
  // The retap answers the words the first answer ended with.
  if (isUnsettled(stored)) return Promise.resolve(unknownCreate(stored.text ?? LAUNCH_UNKNOWN_TEXT));
  return Promise.resolve(launchReplay(stored));
}

/** Which of the four kinds a launch body names, and the line it types. */
type PickedLaunch = {
  kind: "row" | "harness" | "shell" | "run";
  row: Launcher | undefined;
  noPrompts?: boolean;
  /** The harness id a `harness` launch named: the launch window's mark ({@link LaunchWindow}). */
  harness?: string;
  /** `lead` when the row is one the lead carried over the crew link (ADR 0127 point 3). */
  source?: "lead";
  /** Runs once the line is typed into the new pane: a launch with an account notes the pane (M101). */
  afterTyped?: (session: string, paneId: string) => void;
};

/** Whether a carried lead row is taken, and the home its `~` is read under (ADR 0127 point 3). */
interface LeadRowGate {
  fromLead: boolean;
  home: string;
  /** The call came over the crew link, from this member's lead: a sign-in start is then refused (M101 spec 06). */
  viaCrew: boolean;
}

/**
 * A body `row` is the lead's only when BOTH hold: the call came over the crew link (`viaCrew`, which on
 * a member means its lead) AND the lead marked the request with `X-Collie-Lead-Row`. The mark is what
 * an old lead never adds: it forwards a phone's body, `row` and all, unchanged.
 */
function leadRowGate(req: Request, viaCrew: boolean | undefined, home: string): LeadRowGate {
  return { fromLead: viaCrew === true && leadRowMarked(req.headers), home, viaCrew: viaCrew === true };
}

/** What a one-off `run` is checked against: who asks, and the operator's switch (ADR 0095). */
interface RunGate {
  device: string | null;
  switches: () => Promise<Pick<LauncherSwitches, "run">>;
}

/**
 * The launch a body names: exactly one of `command`, `harness`, `shell: true` and `run`. None or two
 * is a plain 400; a row or an id the host does not have is the catalogued refusal, before anything
 * runs. `run` is checked in its own order, every step before anything runs: a paired device, the
 * operator's switch, then the character rule. `runGate` is `null` where a run is never taken (a new
 * branch), and a body naming one there is refused rather than read as a plain shell.
 *
 * A `command` this host does not hold may come with the lead's `row` (ADR 0127 point 3). It is run
 * only when `leadGate.fromLead` (the crew link and the lead's mark, {@link leadRowGate}); otherwise it
 * is `launch.row_not_from_lead`. This host's own row on the same `command` wins, and `row` is then not
 * read.
 */
async function pickLaunch(
  fields: JsonObject,
  getLaunchers: () => Promise<Launcher[]>,
  harnesses: Pick<HarnessProbe, "launch"> | undefined,
  runGate: RunGate | null,
  leadGate: LeadRowGate,
  accounts?: Accounts,
): Promise<PickedLaunch | Response> {
  const command = typeof fields.command === "string" ? fields.command.trim() : "";
  const harness = typeof fields.harness === "string" ? fields.harness.trim() : "";
  const shell = fields.shell === true;
  // Any value counts as naming a run, an empty or a wrong one too, so it is refused for what it is.
  const run = fields.run !== undefined && fields.run !== null;
  const named = [command !== "", harness !== "", shell, run].filter(Boolean).length;
  if (named !== 1) return text("bad body", 400);
  // An account (M101) is only ever a built-in start: never a shell, a one-off line or a hand-written row.
  const accountField = fields.account;
  if (accountField !== undefined && accountField !== null && (typeof accountField !== "string" || accountField === "")) return text("bad body", 400);
  const account = typeof accountField === "string" ? accountField : undefined;
  const signIn = fields.signIn === true;
  const withAccount = account !== undefined || signIn;
  if (withAccount && (shell || run)) return text("bad body", 400);
  // A sign-in start is for the machine the phone talks to (M101 spec 06, decision 1): one that came over
  // the crew link is refused like any other misuse of the field, before anything runs. An account alone
  // still crosses, and is resolved below against THIS machine's own accounts.
  if (signIn && leadGate.viaCrew) return text("bad body", 400);
  if (shell) return { kind: "shell", row: undefined };
  if (run) return pickRun(fields.run, runGate);
  if (harness !== "") {
    const known = harnesses?.launch(harness);
    if (known === undefined) {
      return json({ ok: false, ...apiError("launch.unknown_harness", { harness }) } satisfies CreateResponse, null, 400);
    }
    // No account and no sign-in: the line it always was, byte for byte.
    if (!withAccount) return { kind: "harness", row: { command: known.binary, label: known.label }, harness };
    const start = await accountStart(accounts, { harness, base: known.binary, account, signIn });
    if (start instanceof Response) return start;
    return { kind: "harness", row: { command: start.command, label: known.label }, harness, afterTyped: start.afterTyped };
  }
  // Live read, behind the same mtime cache the other operator files use — a new row in
  // `launchers.toml` is live on the bridge without a restart (an already-open tab needs a reload to
  // re-fetch its rows, the same property `commands.toml` has).
  const row = (await getLaunchers()).find((r) => r.command === command);
  if (row && withAccount) {
    // Only a recipe row a phone built from the bridge's own table (ADR 0094) takes an account: its line
    // is Collie's, so the variable goes in front of it. A hand-written or operator row is never rewritten.
    if (signIn || row.source !== "added" || row.addedAs !== "recipe" || row.harness === undefined) return text("bad body", 400);
    const start = await accountStart(accounts, { harness: row.harness, base: row.command, account, signIn: false });
    if (start instanceof Response) return start;
    return { kind: "row", row: { ...row, command: start.command }, afterTyped: start.afterTyped };
  }
  if (row) return { kind: "row", row };
  if (withAccount) return text("bad body", 400);
  const carried = fields[ROW_FIELD];
  if (carried === undefined || carried === null) {
    return json({ ok: false, ...apiError("launch.not_allowlisted") } satisfies CreateResponse, null, 400);
  }
  if (!leadGate.fromLead) return json({ ok: false, ...apiError("launch.row_not_from_lead") } satisfies CreateResponse, null, 400);
  const lead = rowFromLead(carried, command, leadGate.home);
  if (lead === null) return text("bad body", 400);
  return { kind: "row", row: lead, source: "lead" };
}

/** The line a start with an account types, or the refusal, before anything runs (M101). */
async function accountStart(
  accounts: Accounts | undefined,
  input: { harness: string; base: string; account: string | undefined; signIn: boolean },
): Promise<{ command: string; afterTyped?: (session: string, paneId: string) => void } | Response> {
  if (accounts === undefined) {
    if (input.account === undefined) return { command: input.base };
    return json({ ok: false, ...apiError("accounts.unavailable") } satisfies CreateResponse, null, 404);
  }
  const start = await accounts.startLine(input);
  if (!start.ok) return json({ ok: false, ...apiError(start.code, start.detail) } satisfies CreateResponse, null, start.status);
  const row = start.account;
  const signInFor = start.signInFor;
  if (row === undefined && signInFor === undefined) return { command: start.command };
  return {
    command: start.command,
    afterTyped: (session, paneId) => {
      if (row !== undefined) accounts.noteLaunch(session, paneId, row.harness, row.id);
      // A sign-in start drops the account's identity and watches its pane (spec 04, decision 6).
      if (signInFor !== undefined) accounts.noteSignIn(session, paneId, signInFor);
    },
  };
}

/** A one-off run's gates, in order, and the line it types (ADR 0095). */
async function pickRun(raw: JsonValue | undefined, gate: RunGate | null): Promise<PickedLaunch | Response> {
  const refuse = (code: ErrorCode, status: number, detail: ApiErrorDetail = {}): Response =>
    json({ ok: false, ...apiError(code, detail) } satisfies CreateResponse, null, status);
  if (gate === null) return refuse("launch.run_no_branch", 400);
  if (gate.device === null || gate.device === "") return refuse("launch.no_device", 403);
  if (!(await gate.switches()).run) return refuse("launch.run_off", 403);
  if (typeof raw !== "string") return refuse("launch.bad_line", 400, { problem: "empty", max: MAX_COMMAND_CHARS });
  const line = cleanLauncherText(raw, MAX_COMMAND_CHARS);
  if (!line.ok) return refuse("launch.bad_line", 400, { problem: line.problem, max: MAX_COMMAND_CHARS });
  // The space is named after the command word, never after an assignment's value (`runProgram`).
  return { kind: "run", row: { command: line.text, label: runProgram(line.text) }, noPrompts: scanNoPrompts(line.text) };
}

/**
 * The folder a body's `cwd` names: `undefined` when it names none, `false` when what it names cannot
 * be a folder (a control character, a `..` segment, or `~name`). `~` and `~/x` are under home, an
 * absolute path is itself, and a path with no leading `/` or `~` is a folder under home, as `cd
 * projects` is in a fresh shell. One rule for every client (M48): the page shows the full path
 * before Start, so nothing is rewritten silently.
 */
function askedFolder(raw: JsonValue | undefined, home: string): string | undefined | false {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  for (const ch of trimmed) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  // On the string as sent: `join` below would quietly resolve a `..` away.
  if (trimmed.split(/[\\/]+/u).includes("..")) return false;
  if (trimmed.startsWith("~") && trimmed !== "~" && expandHome(trimmed, home) === trimmed) return false;
  const expanded = expandHome(trimmed, home);
  return isAbsolute(expanded) ? expanded : join(home, expanded);
}

/** `name`, or `name-2`, `name-3`, … : the first one no space on this machine already carries. */
export function freeSpaceName(name: string, spaces: readonly { label: string }[]): string {
  const taken = new Set(spaces.map((space) => space.label));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name}-${n}`)) n++;
  return `${name}-${n}`;
}

/**
 * A placement resolved against this machine's snapshot (M110): the pane it names is there, and a split is
 * declared. `anchor` is the pane a tab opens beside or a split divides.
 */
type LaunchTarget =
  | { readonly kind: "space" }
  | { readonly kind: "tab"; readonly spaceId: string; readonly anchor: AgentView }
  | { readonly kind: "pane"; readonly anchor: AgentView; readonly direction: SplitDirection };

/**
 * The checks of a placement before anything is touched, a fact about the machine before a fact about the
 * moment: a split needs the multiplexer's `splitPane` (`launch.place_unsupported`, `no_capability`), then the
 * anchor pane is in this session's snapshot (`launch.pane_unknown`). Statuses from {@link LAUNCH_STATUS}.
 */
function placementTarget(placement: Placement, engine: StateEngine, herdr: Pick<MuxAdapter, "capabilities">, acceptEncoding: string | null): LaunchTarget | Response {
  if (placement.kind === "space") return { kind: "space" };
  if (placement.kind === "pane" && !supportsCapability(herdr.capabilities, "splitPane")) {
    return startRefusal("launch.place_unsupported", { reason: "no_capability", capability: "splitPane" }, acceptEncoding);
  }
  const { agents, shellPanes } = engine.current();
  const anchor = [...agents, ...shellPanes].find((p) => p.paneId === placement.anchorPaneId);
  if (anchor === undefined) return startRefusal("launch.pane_unknown", undefined, acceptEncoding);
  if (placement.kind === "tab") return { kind: "tab", spaceId: anchor.workspaceId, anchor };
  return { kind: "pane", anchor, direction: placement.direction };
}

/** A start refused before anything is touched, with the one status {@link LAUNCH_STATUS} gives its code. */
function startRefusal(code: Exclude<LaunchStatusCode, "write_outcome_unknown">, detail: ApiErrorDetail | undefined, acceptEncoding: string | null): Response {
  return json({ ok: false, ...apiError(code, detail) } satisfies CreateResponse, acceptEncoding, launchStatus(code));
}

/** What an answer's `placed` says was done: the placement, in the wire form of `place` (M110 round 2). */
function placedOf(target: LaunchTarget): LaunchPlace {
  if (target.kind === "space") return { kind: "space" };
  if (target.kind === "tab") return { kind: "tab", anchorPaneId: target.anchor.paneId };
  return { kind: "pane", anchorPaneId: target.anchor.paneId, direction: target.direction };
}

/** The half of a launch that touches the multiplexer, run at most once per `requestId`. */
interface RunLaunchJob {
  row: Launcher | undefined;
  kind: PickedLaunch["kind"];
  cwd: string;
  target: LaunchTarget;
  requestId: string | undefined;
  audit: AuditLog;
  device: string | null;
  session: string;
  receipts: LaunchReceiptSurface;
  wait: PaneReadyOptions;
  /** The harness id of a `harness` launch, and where its pane is marked once the line is typed. */
  harness: string | undefined;
  launchWindow: Pick<LaunchWindow, "mark"> | undefined;
  /** `lead` for a row the lead carried (ADR 0127 point 3): the audit line says so. */
  source?: "lead" | undefined;
  /** Runs once the line is typed (M101): a launch with an account notes its pane. */
  afterTyped?: ((session: string, paneId: string) => void) | undefined;
}

async function runLaunch(herdr: MuxAdapter, engine: StateEngine, job: RunLaunchJob
): Promise<LaunchAnswer> {
  const { row, target, cwd } = job;
  const label = row?.label;
  // A row or an agent started in a NEW space names the space after its folder, the way Herdr names a
  // space opened by hand, and puts its own name on the tab, as the tab path already does. Named after
  // the row, a "Claude danger" row became the name of the operator's workspace, which the phone cannot
  // rename (2026-10-14). A one-off run keeps ADR 0095's rule: its space is named after the command word.
  // The name must also be free: tmux refuses a second session of the same name, so a second launch
  // from one folder would fail there, and on Herdr two equal names cannot be told apart.
  const folder = basename(cwd);
  const folderNamed = target.kind === "space" && row !== undefined && job.kind !== "run" && folder !== "";
  // The receipt goes down `pending` before the create and settles after it (M100 spec 04); a create of a tab
  // or a space that timed out is looked up in the snapshot, never read as a failure. A split is never looked
  // up (createRecorded).
  const spaceLabel = folderNamed ? freeSpaceName(folder, engine.current().workspaces) : label;
  // ONE switch at the create step, on the placement. A split names no label: it never names a tab or a space.
  let create: Pick<CreateJob, "wanted" | "failed" | "call">;
  switch (target.kind) {
    case "space":
      create = { wanted: { kind: "space", cwd, label: spaceLabel }, failed: "workspace.create_failed", call: () => herdr.createSpace({ cwd, label: spaceLabel }) };
      break;
    case "tab":
      create = { wanted: { kind: "tab", spaceId: target.spaceId, cwd, label }, failed: "workspace.create_failed", call: () => herdr.createTab({ spaceId: target.spaceId, label, cwd }) };
      break;
    case "pane":
      create = { wanted: { kind: "pane" }, failed: "pane.create_failed", call: () => herdr.splitPane({ paneId: target.anchor.paneId, direction: target.direction, cwd }) };
      break;
  }
  const made = await createRecorded({ herdr, receipts: job.receipts, requestId: job.requestId, clock: job.wait, ...create });
  if (!made.ok) return made.answer;
  return guardPending(job.receipts, job.requestId, () => finishLaunch(herdr, engine, job, made));
}

/** The steps of a launch after its pane exists: the tab's name, the typed line, the audit line, the receipt. */
async function finishLaunch(
  herdr: MuxAdapter,
  engine: StateEngine,
  job: RunLaunchJob,
  made: Extract<CreateMade, { ok: true }>,
): Promise<LaunchAnswer> {
  const { row, target, cwd } = job;
  const folder = basename(cwd);
  // Only a new space is named after its folder: a tab keeps the row's label it was created with, and a split
  // never renames the tab it lands in (M110).
  const folderNamed = target.kind === "space" && row !== undefined && job.kind !== "run" && folder !== "";
  const label = row?.label;
  const created = made.pane;
  if (folderNamed && label !== undefined && supportsCapability(herdr.capabilities, "renameTab")) {
    // Best effort: a tab left with the multiplexer's own name costs a label, never the launch.
    try {
      await herdr.renameTab(created.tabId, label);
    } catch {
      // Swallowed: the pane exists and the command is about to be typed; the tab name is cosmetic.
    }
  }
  if (row !== undefined) {
    // A pane the create's own answer named is the one this launch made. A pane found in the snapshot is a
    // guess, and a line typed into an agent's input box would be a message: it must read as a shell with
    // no agent in it first, or nothing is typed and the outcome is unknown.
    if (made.looked !== null) {
      const shell =
        made.looked.agent === "shell" && (await awaitPaneReady(herdr, created.paneId, { ...job.wait, accepts: endsInShellPrompt })).ready;
      if (!shell) {
        // The pane is there and nothing was typed: its own sentence, and the receipt keeps it for a retap.
        if (job.requestId !== undefined) await job.receipts.record({ requestId: job.requestId, at: Date.now(), state: "unknown", text: LAUNCH_NO_PROMPT_TEXT });
        return unknownCreate(LAUNCH_NO_PROMPT_TEXT);
      }
    }
    const sent =
      made.looked === null
        ? await typeIntoFreshShell(herdr, created.paneId, row.command, job.wait, job.kind === "run" ? "run" : "launch")
        : await sendReplySteps(herdr, created.paneId, row.command, true, ["Enter"]);
    if (!sent.ok) {
      // Best-effort rollback: a half-born pane whose command did not fully start must not linger as
      // an empty shell nobody asked for. The rollback's own failure is not the result the client needs:
      // the original send error is, and there is no safe second recovery action to take here.
      let closed = false;
      try {
        closed = (await herdr.closePane(created.paneId)).ok;
      } catch {
        // Swallowed: the failed send is the result the client needs; a second failure only obscures it.
      }
      // The pane is closed again, so the id may run again. A pane that could not be closed is still
      // there, and the id must not make a second one: the receipt stays, as unknown.
      if (job.requestId !== undefined) {
        if (closed) await job.receipts.forget(job.requestId);
        else await job.receipts.record({ requestId: job.requestId, at: Date.now(), state: "unknown" });
      }
      return { ok: false, error: sent.error, code: sent.code, detail: sent.detail };
    }
    // The line is typed and the agent is booting: until its input box is on screen, a send to this pane
    // waits for the agent's input box instead of going into the shell (the Send Protocol, `starting`).
    if (job.harness !== undefined) job.launchWindow?.mark(job.session, created.paneId, job.harness);
    job.afterTyped?.(job.session, created.paneId);
  }
  // `command` is deliberately NOT added to `METADATA_KEYS` in audit.ts. Under
  // `COLLIE_AUDIT_CONTENT=none` it therefore redacts like every other content-bearing detail, and
  // the line still answers the question a launch raises: who started something, in which pane and
  // Space, when. Which shell line ran is recoverable from `launchers.toml` in a way a reply's text
  // never is. A shell types nothing, so it is recorded as the create it is.
  //
  // A one-off run is the exception to "recoverable from launchers.toml": its line is the person's own,
  // and a history line may hold a secret they typed. Pane input is never kept whole either (a reply is
  // a bounded preview, Type mode keeps no character at all), so a run records its command word and its
  // length, never the line (ADR 0095).
  //
  // A split's line is `pane.create`, `pane.launch` or `pane.run` (a run comes only from a paired device: a token
  // never runs a line, bridge/owner-client.ts). It carries the placement, the side and the anchor, all ids and
  // enums, kept under `COLLIE_AUDIT_CONTENT=none` (audit.ts METADATA_KEYS), and no text a line did not hold.
  const where = target.kind === "space" ? "workspace" : target.kind;
  let detail: AuditDetail;
  if (row === undefined) detail = { cwd, requestId: job.requestId };
  else if (job.kind === "run") detail = { program: row.label, length: [...row.command].length, cwd, requestId: job.requestId };
  else detail = { command: row.command, label: row.label, cwd, requestId: job.requestId, harness: job.kind === "harness" ? row.command : undefined, source: job.source };
  if (target.kind === "tab") detail.besidePaneId = target.anchor.paneId;
  if (target.kind === "pane") {
    detail.placement = "pane";
    detail.direction = target.direction;
    detail.anchorPaneId = target.anchor.paneId;
  }
  job.audit.record({
    action: row === undefined ? `${where}.create` : job.kind === "run" ? `${where}.run` : `${where}.launch`,
    paneId: created.paneId,
    session: job.session,
    device: job.device,
    detail,
  });
  await settleTopology(herdr, engine);
  // The tab path's create call doesn't answer with the space's own label (mirrors createTab above), and
  // neither does a split: the snapshot already knows it, and that lookup is cheaper than a round trip.
  const workspaceLabel =
    target.kind === "space"
      ? created.spaceLabel
      : (engine.current().workspaces.find((w) => w.workspaceId === created.spaceId)?.label ?? created.spaceLabel);
  const placed = placedOf(target);
  await settleCreate(job.receipts, job.requestId, created, workspaceLabel, placed);
  return {
    ok: true,
    pane: {
      paneId: created.paneId,
      workspaceId: created.spaceId,
      workspaceLabel,
      tabId: created.tabId,
      cwd: created.cwd,
    },
    placed,
  };
}

/**
 * The two numbers an oversize refusal carries: the exact byte cap for a client that computes, and
 * the whole megabytes the sentence itself is written in. Both come off THIS host's config, so a
 * phone talking to a crew reads each member's own limit rather than the lead's.
 */
function uploadLimitDetail(cfg: Config) {
  return {
    maxBytes: cfg.maxUploadBytes,
    maxMb: Math.round(cfg.maxUploadBytes / (1024 * 1024)),
  } satisfies ApiErrorDetail;
}

// Save an uploaded attachment to a host file and return its absolute path. The client then
// references that path in a message; the agent reads the file by path (the terminal can't take a
// pasted file over the socket). What may be written is `uploadExt`'s decision — bytes for an image,
// name plus signature for a PDF, name plus a binary veto for a text file — and the filename is
// server-generated, so nothing the client sent becomes a path component.
async function uploadPane(
  cfg: Config,
  paneId: string,
  req: Request,
  audit: AuditLog,
  device: string | null,
  session: string,
): Promise<Response> {
  const ae = req.headers.get("accept-encoding");
  // Reject an oversize upload by its declared Content-Length BEFORE buffering — req.formData()
  // reads the whole body into memory first, so a 100 MB "image" would be materialised just to fail
  // the size check below. Multipart adds a boundary + part headers, so allow a small slack.
  if (uploadTooLarge(req.headers.get("content-length"), cfg.maxUploadBytes)) {
    return secure(
      new Response(
        JSON.stringify({
          ok: false,
          ...apiError("upload.too_large", uploadLimitDetail(cfg)),
        } satisfies UploadResponse),
        { status: 413, headers: { "content-type": "application/json; charset=utf-8" } },
      ),
    );
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return text("expected multipart form data", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return json({ ok: false, ...apiError("upload.no_file") } satisfies UploadResponse, ae);
  }
  const head = new Uint8Array(await file.slice(0, TEXT_SNIFF_BYTES).arrayBuffer());
  const ext = uploadExt(file.name, head, cfg.uploadExtraTypes);
  if (!ext) {
    // The client's own Content-Type rides along as the DETAIL only — it names what the operator
    // thought they sent, and the decision above never consulted it.
    return json(
      { ok: false, ...apiError("upload.bad_type", { type: file.type || "unknown" }) } satisfies UploadResponse,
      ae,
    );
  }
  if (file.size > cfg.maxUploadBytes) {
    return json(
      { ok: false, ...apiError("upload.too_large", uploadLimitDetail(cfg)) } satisfies UploadResponse,
      ae,
    );
  }
  try {
    const dir = join(cfg.stateDir, "uploads");
    // 0700 — uploads (and the state dir they live under) may hold sensitive images; keep them
    // owner-only. recursive:true applies the mode to any intermediate dirs it creates too.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const safePane = paneId.replace(/[^A-Za-z0-9_-]/g, "_");
    const filename = `${safePane}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
    const fullPath = join(dir, filename);
    await Bun.write(fullPath, file);
    audit.record({
      action: "upload",
      paneId,
      session,
      device,
      detail: { filename: file.name, size: file.size, saved: filename },
    });
    return json({ ok: true, path: fullPath } satisfies UploadResponse, ae);
  } catch (err) {
    return json(
      { ok: false, ...apiError("upload.write_failed", { reason: errorText(err) }) } satisfies UploadResponse,
      ae,
    );
  }
}

/**
 * Access gate for the API:
 *  - Host allowlist (fail-closed): the request's Host header must be a loopback form, an explicit
 *    COLLIE_PUBLIC_HOSTS entry, a ctl-discovered Tailscale host (COLLIE_TAILSCALE_HOSTS), or the
 *    host of an allowed origin — otherwise rejected, BEFORE any Origin logic. This defeats DNS
 *    rebinding (Host==Origin==evil.example). COLLIE_ALLOW_ANY_HOST=1 is the explicit opt-out.
 *  - Same-origin only (Origin host must equal Host) — defeats cross-site requests/CSRF. Browsers
 *    omit Origin on same-origin GETs (so the snapshot poll passes); they send it on POSTs.
 *    Explicitly-configured origins (COLLIE_ALLOWED_ORIGINS) are the only other ones allowed. A
 *    loopback Origin is NOT trusted by itself: on a phone, any app can serve a page from its own
 *    localhost, and that page's requests to this collie carry `Origin: http://localhost…`. Trusting
 *    the name let such a page drive every collie the phone could reach (2026-10-07).
 *  - Origin required for writes: a state-changing (`level === "write"`) request with no Origin is
 *    trusted only from loopback (curl on the host). Browsers always send Origin on fetch/SW POSTs,
 *    so a missing Origin on a remote write is a non-browser or Origin-stripped request — reject it.
 *  - Tailscale identity: when a trusted user is configured under `tailscale serve`, the request
 *    must carry a matching `Tailscale-User-Login`. A missing header is rejected too — serve injects
 *    none for tagged nodes. Under COLLIE_SKIP_SERVE=1 or COLLIE_TRUSTED_USER_OPTIONAL=1, only a
 *    mismatch is rejected.
 */
export function checkAccess(
  req: Request,
  cfg: Config,
  level: "read" | "write" = "read",
  opts: { readonly bearerClient?: boolean } = {},
): { ok: true } | { ok: false; reason: string } {
  const host = req.headers.get("host") ?? "";

  // Host-header allowlist — ALWAYS ON, before the Origin logic, so a rebinding request
  // (Host==Origin==evil) never reaches it. COLLIE_ALLOW_ANY_HOST=1 is the operator's explicit opt-out.
  if (!cfg.allowAnyHost && !isHostAllowed(host, cfg)) {
    return { ok: false, reason: "host not allowed" };
  }

  const origin = req.headers.get("origin");
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host;
    } catch {
      return { ok: false, reason: "bad origin" };
    }
    // The collie's own origin, or one the operator listed. Nothing else, a loopback name included.
    const allowed = originHost === host || cfg.allowedOrigins.includes(origin);
    if (!allowed) return { ok: false, reason: "cross-origin rejected" };
  } else if (level === "write" && !LOOPBACK_HOST.test(host) && opts.bearerClient !== true) {
    // A write with no Origin header from a non-loopback Host isn't a real browser request — refuse.
    // EXCEPT a request whose bearer is a valid, live client token (M109 spec 01): `guard` sets
    // `bearerClient` only after the client store resolved it, never on an open route (`/api/pair`
    // calls this with no flag). Why that is not a CSRF hole: a cross-site page cannot attach an
    // `Authorization` header without a CORS preflight, this bridge answers no CORS and sets no cookie,
    // so the credential is never ambient. A present Origin still must match the Host (above), and the
    // Host allowlist (DNS rebinding) ran first for every request.
    return { ok: false, reason: "origin required" };
  }

  if (cfg.trustedUser) {
    const login = req.headers.get("tailscale-user-login");
    if (login) {
      if (login !== cfg.trustedUser) return { ok: false, reason: "identity not trusted" };
    } else if (!cfg.skipServe && !cfg.trustedUserOptional) {
      // Fail closed: `tailscale serve` injects no Tailscale-User-* for TAGGED nodes, so an absent
      // header is not "a loopback caller" — it is any tagged node on the tailnet.
      return { ok: false, reason: "identity required" };
    }
  }
  return { ok: true };
}

/**
 * Whether a Host header is one the bridge will answer to under the fail-closed host allowlist: a
 * loopback form, an explicit COLLIE_PUBLIC_HOSTS entry, a discovered Tailscale host (bare or with
 * port), or the host of a configured allowed origin. Pure + exported for tests.
 */
export function isHostAllowed(host: string, cfg: Config): boolean {
  if (!host) return false;
  if (LOOPBACK_HOST.test(host)) return true;
  if (cfg.publicHosts.includes(host)) return true;
  const bare = host.replace(/:\d+$/, "");
  if (cfg.tailscaleHosts.some((h) => h === host || h === bare)) return true;
  return cfg.allowedOrigins.some((o) => {
    try {
      return new URL(o).host === host;
    } catch {
      return false;
    }
  });
}

/**
 * Combined API gate used by every handler. A request must always pass {@link checkAccess}
 * (same-origin / CSRF + optional Tailscale identity) and, at EVERY level, the pairing credential
 * (M46 specs 03 and 06, ADR 0086: reads need the pairing token, and pairing is always on). A
 * `"write"` request — one that types into a terminal or creates panes — must additionally come from
 * an authorised device (see {@link deviceAuth}). A `"device-read"` (the Files view, ADR 0083) needs
 * that header factor too, but is checked for access as a read. A plain `"read"` does not: the header
 * gate stays write-only. Returns a 403 Response to short-circuit on denial, or null to proceed.
 *
 * Not every `/api/*` route comes through here, and the exceptions are by name: `/api/health` (the
 * updater's probe) and `/api/pair` (the bootstrap that mints the first token) answer before any
 * pairing check. The crew surface (`/crew/v1/*`) and the standby door have their own admission and
 * never reach this function.
 *
 * Exported for tests: {@link deviceAuth} being correct in isolation proves nothing if this wiring
 * regresses, and the write/read asymmetry below is exactly what a device gate stands or falls on.
 */
export function guard(
  req: Request,
  cfg: Config,
  level: GateLevel,
  pairing?: PairingGate,
): Response | null {
  // A request the local door's listener built (ADR 0181): the socket's mode and the kernel's uid check
  // were its admission, and it carries no Host, Origin or token to check. It still answers only on a route
  // of the door's allow-list, here as at the door's own dispatch, so a route reached by any other way stays
  // closed. A TCP request is never in the door's mark (bridge/door/mark.ts).
  if (doorCallerOf(req) !== null) {
    const { pathname } = new URL(req.url);
    return isDoorRoute(pathname, req.method) ? null : text("not found", 404);
  }
  // `device-read` (ADR 0083) is checked for ACCESS as a read: it changes nothing, so the `Origin`
  // rule for writes (a CSRF defence, and browsers send no `Origin` on a same-origin GET) does not
  // apply, and a cross-site page cannot read the answer anyway. Its DEVICE half is the write's.
  const token = pairing === undefined ? null : bearerToken(req.headers);
  // The local key first: a read credential that may, by chance of its random text, start like a client token.
  const local = pairing !== undefined && level === "read" && pairing.local?.(token, req) === true;
  // A client token (M109 spec 01) is read by its own store and never by the device registry. It is read
  // BEFORE the access check because a valid one skips the Origin rule for writes (`checkAccess`).
  const client = !local && isClientTokenText(token) && pairing !== undefined ? clientVerdictOf(pairing, token) : null;
  const gate = checkAccess(req, cfg, level === "write" ? "write" : "read", { bearerClient: client?.kind === "client" });
  if (!gate.ok) return text(gate.reason, 403);
  if (client !== null && pairing !== undefined && token !== null) return clientGuard(req, client, { level, pathname: routedPathOf(req, cfg) }, pairing, token);
  if (level !== "read" && !deviceAuth(req, cfg).authorized) return text("device not authorised", 403);
  // The pairing credential, on every level: a read needs the token as much as a write does, and an
  // empty registry is not a pass (ADR 0086). Distinct refusal text on purpose: "not authorised" is
  // the operator's proxy allowlist, "not paired" is this device's own missing credential, and the two
  // are fixed in completely different places. "expired" is a third (M46 spec 01): the credential is
  // real and was the operator's own, but its lifetime ran out — the phone says "pair again", not
  // "pair", and the operator knows no-one guessed at a token.
  if (pairing !== undefined) {
    // The host's own CLI (`<stateDir>/local-secret`, bridge/local-secret.ts): a READ credential and
    // nothing else, from this host through no proxy only (`browserPairingGate`) — `local` answers
    // false otherwise. Asked first, so a
    // `collie doctor` still reads while the registry is the thing that is broken. Which reads it
    // reaches is `apiFrontGate`'s question: only the routes in LOCAL_KEY_ROUTES (bridge/local-key.ts).
    if (local) return null;
    try {
      if (pairing.resolve(token) === null) {
        const expired = pairing.expired?.(token) === true;
        // An unknown bearer counts toward the brake (M109 spec 01); an expired device keeps its own answer.
        if (!expired && token !== null) {
          const limited = pairing.badBearer?.(req, token) ?? null;
          if (limited !== null) return limited;
        }
        return pairingRefusal(expired ? "device expired" : "device not paired");
      }
    } catch {
      // The registry could not be read (RegistryUnreadableError, bridge/pairing.ts). Whether this
      // token is paired is NOT KNOWN, so neither answer is true: not a pass, and never the 403 that
      // tells a phone its pairing is over and makes it wipe what it stored. An outage, retried.
      return pairingUnavailable();
    }
  }
  return null;
}

/** The route of a program's message (M109 spec 04): the session id is the one path part. */
const CLIENT_MESSAGE_ROUTE = /^\/api\/pane\/([^/]+)\/message$/u;
/** `GET` and `DELETE /api/client/ask/<ask id>` (M109 spec 04, build 2). */
const CLIENT_ASK_ROUTE = /^\/api\/client\/ask\/([^/]+)$/u;
/** The largest body of a program's message: 4,000 characters of text and a subject, as JSON. */
const CLIENT_MESSAGE_BODY_MAX = 64 * 1024;

/** One `POST /api/pane/<session id>/message`: the body read, the host named, the send run. */
async function clientMessageOf(req: Request, client: ClientPrincipal, rawSession: string, host: HostSelector, send: ClientSend): Promise<ClientAnswer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CLIENT_MESSAGE_BODY_MAX) return clientRefusal("send.bad_body");
  const raw = await req.arrayBuffer();
  if (raw.byteLength > CLIENT_MESSAGE_BODY_MAX) return clientRefusal("send.bad_body");
  const fields = asJsonObject(parseJson(new TextDecoder().decode(raw)));
  if (fields === undefined) return clientRefusal("send.bad_body");
  let session: string;
  try {
    session = decodeURIComponent(rawSession);
  } catch {
    return clientRefusal("api.session_unknown");
  }
  if (host.kind !== "local" && host.kind !== "member") return clientRefusal("send.no_crew");
  return send.send({ client: { id: client.id, name: client.name }, session, host: host.kind === "member" ? host.id : null, text: fields.text, subject: fields.subject, requestId: fields.requestId });
}

/**
 * On a member, the crew dispatch's route for a program's message from the lead (M109 spec 04, client path version
 * 2), or null for any other request. `client` is the label the router read on the client path, absent on the plain
 * path: a program's message comes only with one, for a client that is no owner. The dispatch runs it inside the
 * client's context, so the audit line names the lead and the client.
 */
export async function clientMessageFromLead(req: Request, pathname: string, from: string, client: ClientRecord | undefined, send: ClientSend | undefined): Promise<Response | null> {
  const route = req.method === "POST" ? CLIENT_MESSAGE_ROUTE.exec(pathname) : null;
  if (route === null) return null;
  if (send === undefined) return jsonError({ error: "not found" }, 404, null);
  if (client === undefined || client.kind === "owner") return text("a program's message comes only on the client path, from a client that is no owner", 403);
  return clientAnswerResponse(await clientFromLeadOf(req, from, client, route[1]!, send));
}

/** A program's message the lead sent this member on the client path (M109 spec 04): its body read, capped and handed on. */
async function clientFromLeadOf(req: Request, lead: string, client: ClientRecord, rawPane: string, send: ClientSend): Promise<ClientAnswer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CLIENT_MESSAGE_BODY_MAX) return clientRefusal("send.bad_body");
  const raw = await req.arrayBuffer();
  if (raw.byteLength > CLIENT_MESSAGE_BODY_MAX) return clientRefusal("send.bad_body");
  const fields = asJsonObject(parseJson(new TextDecoder().decode(raw)));
  if (fields === undefined) return clientRefusal("send.bad_body");
  let paneId: string;
  try {
    paneId = decodeURIComponent(rawPane);
  } catch {
    return clientRefusal("api.session_unknown");
  }
  return send.fromLead({ lead, client: { id: client.id, name: client.name }, paneId, fields });
}

/**
 * The MCP door of a program's message, mailbox and asks (M109 spec 04): a `send` token's, bound to it; none for
 * any other. A message names its session by the id alone, and the bridge finds the machine (build 2).
 */
export function mcpClientDoor(client: ClientPrincipal, send: ClientSend | undefined, claimWait: () => (() => void) | null, asks?: ClientAsks): McpClientDoor | undefined {
  if (send === undefined || client.owner === true || !holds(client.level, "send")) return undefined;
  const who = { id: client.id, name: client.name };
  const door: McpClientDoor = {
    send: (input) => send.sendBySession({ client: who, session: input.session, text: input.text, subject: input.subject, requestId: input.requestId }),
    inbox: (input) => send.inbox({ client: who, after: input.after, wait: String(input.wait), limit: String(input.limit), signal: input.signal, claimWait }),
  };
  if (asks === undefined) return door;
  return {
    ...door,
    askPost: (fields) => Promise.resolve(asks.post({ client: who, fields })),
    askStatus: (input) => asks.status({ client: who, id: input.id, wait: String(input.wait), signal: input.signal, claimWait }),
    askWithdraw: (input) => Promise.resolve(asks.withdraw({ client: who, id: input.id })),
  };
}

/** A program's ask from its body (M109 spec 04, build 2): read, capped and handed on. */
async function clientAskOf(req: Request, client: { readonly id: string; readonly name: string }, asks: ClientAsks): Promise<AskAnswer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CLIENT_ASK_BODY_MAX) return askRefusal("ask.bad_body");
  const raw = await req.arrayBuffer();
  if (raw.byteLength > CLIENT_ASK_BODY_MAX) return askRefusal("ask.bad_body");
  const fields = asJsonObject(parseJson(new TextDecoder().decode(raw)));
  if (fields === undefined) return askRefusal("ask.bad_body");
  return asks.post({ client, fields });
}

/** The HTTP answer of a program's message, mailbox read or ask. */
function clientAnswerResponse(answer: ClientAnswer | AskAnswer): Response {
  if (answer.ok) return secure(new Response(JSON.stringify(answer.body), { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }));
  const body: JsonObject = { ok: false, error: answer.error, code: answer.code };
  if (answer.reason !== undefined) body.reason = answer.reason;
  const res = new Response(JSON.stringify(body), { status: answer.status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  if (answer.retryAfterSeconds !== undefined) res.headers.set("retry-after", String(answer.retryAfterSeconds));
  return secure(res);
}

/** `POST /api/client/session/<session id>/stop` (M109 spec 05). */
const CLIENT_STOP_ROUTE = /^\/api\/client\/session\/([^/]+)\/stop$/u;
/** The largest body of a control token's start: a command and a folder, as JSON. */
const CLIENT_START_BODY_MAX = 16 * 1024;
/** The audit of the launch a control token's start runs: none; the start writes its own line, with no body text. */
const SILENT_AUDIT = new AuditLog(() => undefined);

/** One `POST /api/client/session`: the body read and capped, then handed on unchecked. */
async function clientStartOf(req: Request, client: ControllingClient, control: ClientControl): Promise<ControlAnswer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CLIENT_START_BODY_MAX) return controlRefusal("control.bad_body");
  const raw = await req.arrayBuffer();
  if (raw.byteLength > CLIENT_START_BODY_MAX) return controlRefusal("control.bad_body");
  const fields = asJsonObject(parseJson(new TextDecoder().decode(raw)));
  if (fields === undefined) return controlRefusal("control.bad_body");
  return control.start({ client, fields });
}

/** The HTTP answer of a control token's list, start or stop. */
function controlResponse(answer: ControlAnswer): Response {
  const body = answer.ok ? answer.body : controlRefusalBody(answer);
  const res = new Response(JSON.stringify(body), { status: answer.ok ? 200 : answer.status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  if (!answer.ok && answer.retryAfterSeconds !== undefined) res.headers.set("retry-after", String(answer.retryAfterSeconds));
  return secure(res);
}

/**
 * A control token's start (M109 spec 05): `body`, which holds a command, a folder and a request id and nothing
 * else, is the whole launch request; `launch()` checks the command against `rows` and the folder by the phone's
 * rule. No harness list, account, switch, state folder, folder history, run history or Sent is handed in, so no
 * other kind of start can run, and nothing of the start lands in the person's lists. Exported for a test.
 */
export async function clientLaunch(input: {
  readonly rt: Pick<SessionRuntime, "herdr" | "engine" | "name">;
  readonly body: ControlLaunchBody;
  readonly actor: string;
  readonly rows: () => Promise<Launcher[]>;
  readonly deps: Pick<LaunchDeps, "receipts" | "launchWindow" | "sessionFolder" | "home" | "fs" | "deadline">;
  readonly wait?: PaneReadyOptions;
}): Promise<LaunchOutcome> {
  const req = new Request("http://collie/api/launch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input.body) });
  const res = await launch(input.rt.herdr, input.rt.engine, req, SILENT_AUDIT, input.actor, input.rt.name, input.rows, input.wait ?? {}, { ...input.deps, viaCrew: false });
  const raw = await res.text();
  const body = asJsonObject(parseJson(raw));
  if (res.status === 200 && body?.ok === true) {
    const paneId = asJsonString(asJsonObject(body.pane)?.paneId);
    if (paneId === undefined) return { ok: false, status: 502, code: "control.start_failed", error: CONTROL_REFUSALS["control.start_failed"].error };
    return { ok: true, muxSession: input.rt.name, paneId, replayed: body.replayed === true };
  }
  const detail = asJsonObject(body?.detail);
  const failed: LaunchOutcome = {
    ok: false,
    status: res.status === 200 ? 502 : res.status,
    code: asJsonString(body?.code) ?? "control.start_failed",
    error: asJsonString(body?.error) ?? (body === undefined && raw !== "" ? raw : CONTROL_REFUSALS["control.start_failed"].error),
  };
  return detail === undefined ? failed : { ...failed, detail };
}

/** A control token's stop (M109 spec 05): the close path every close takes, as the token. Exported for a test. */
export async function clientClose(rt: Pick<SessionRuntime, "herdr" | "engine" | "name">, paneId: string, actor: string, audit: AuditLog): Promise<CloseOutcome> {
  const res = await closePane(rt.herdr, rt.engine, paneId, new Request("http://collie/"), audit, actor, rt.name);
  const body = asJsonObject(parseJson(await res.text()));
  return body?.ok === true ? { ok: true } : { ok: false, error: asJsonString(body?.error) ?? "the pane could not be closed" };
}

/** A control operation's answer as the MCP door gives it: the body, or the code and sentence, with the wait of a cap. */
function controlDoorAnswer(answer: ControlAnswer): ClientDoorAnswer {
  if (answer.ok) return answer;
  if (answer.retryAfterSeconds === undefined) return { ok: false, code: answer.code, error: answer.error };
  return { ok: false, code: answer.code, error: answer.error, reason: `retry after ${String(answer.retryAfterSeconds)} seconds` };
}

/** The MCP door of a control token's list, start and stop (M109 spec 05): a `control` token's, bound to it; none for any other. */
export function mcpControlDoor(client: ClientPrincipal, control: ClientControl | undefined): McpControlDoor | undefined {
  if (control === undefined || client.owner === true || !holds(client.level, "control")) return undefined;
  const who: ControllingClient = { id: client.id, name: client.name };
  const door = controlDoorAnswer;
  return {
    launchers: async () => door(await control.launchers()),
    start: async (input) => door(await control.start({ client: who, fields: input.cwd === null ? { command: input.command } : { command: input.command, cwd: input.cwd } })),
    stop: async (input) => door(await control.stop({ client: who, session: input.session })),
  };
}

/** A client bearer as its store read it, or `unreadable` while the token file cannot be read. */
type ClientRead = ClientVerdict | { readonly kind: "unreadable" };

/** Read a `ct_` bearer through the gate's client store. No store: an unknown token. */
function clientVerdictOf(pairing: PairingGate, token: string): ClientRead {
  if (pairing.client === undefined) return { kind: "unknown" };
  try {
    return pairing.client(token);
  } catch {
    return { kind: "unreadable" };
  }
}

/** The pathname the dispatcher routes `req` on: the mount stripped as the front door's `fetch` strips it. */
function routedPathOf(req: Request, cfg: Pick<Config, "basePath">): string {
  const { pathname } = new URL(req.url);
  return cfg.basePath === "/" ? pathname : stripMount(pathname, cfg.basePath);
}

/**
 * The rest of {@link guard} for a client token (M109 spec 01). An unknown, wrong or expired token is one
 * answer, and counts toward the brake; the off switch is its own answer; an unreadable token file is 503
 * for a client bearer and for nobody else. A client is never authorised at `write` or `device-read`,
 * whatever the header gate says: no client row of the rights table needs more than `read`, and this is
 * the second wall behind `apiFrontGate`'s table. TWO exceptions: the owner's client (spec 04a) passes at
 * `write` and `device-read` on a row marked `owner` (bridge/api/http-routes.ts) and on no other row; a client
 * at level `send` (spec 04) passes at `write` on a row whose level is `send` and on no other row, and a client at
 * level `control` (spec 05) on a row whose level is `send` or `control` and on no other row. The table is
 * read here too, at every level, so this wall holds without the front gate. The header-device gate
 * (`deviceAuth`) is never asked for a client: the token is the credential.
 */
function clientGuard(
  req: Request,
  client: ClientRead,
  at: { readonly level: GateLevel; readonly pathname: string },
  pairing: PairingGate,
  token: string,
): Response | null {
  const { level } = at;
  switch (client.kind) {
    case "unreadable":
      return secure(new Response("client tokens unavailable", { status: 503, headers: { "retry-after": "5" } }));
    case "unknown":
      return pairing.badBearer?.(req, token) ?? text("token not valid", 403);
    case "off":
      return text("client tokens are off", 403);
    case "client": {
      const principal = client.principal;
      const owner = principal.owner === true;
      const may = owner ? ownerMay(at.pathname, req.method) : clientMay(at.pathname, req.method, principal.level);
      if (!may) return text("this token's level does not reach this route", 403);
      if (level === "read") return null;
      if (owner) return isOwnerRow(at.pathname, req.method) ? null : text("this token's level does not reach this route", 403);
      // A `send` row for a send token, a `control` row for a control token: `clientMay` above held the level.
      if (level === "write" && (isSendRow(at.pathname, req.method) || isControlRow(at.pathname, req.method))) return null;
      return text("this token's level does not reach this route", 403);
    }
    default: {
      const never: never = client;
      throw new TypeError(`guard: an unknown client verdict ${String(never)}`);
    }
  }
}

/** The client this request's bearer is, or null: no client token, an unknown one, the switch off, an unreadable file. */
export function clientOf(req: Request, pairing?: PairingGate): ClientPrincipal | null {
  if (pairing === undefined || doorCallerOf(req) !== null) return null;
  const token = bearerToken(req.headers);
  if (!isClientTokenText(token)) return null;
  const verdict = clientVerdictOf(pairing, token);
  return verdict.kind === "client" ? verdict.principal : null;
}

/** What the audit log keeps of a client: its name and id, and the program name it claims, cleaned. */
export function clientRecordOf(client: ClientPrincipal, req: Request): ClientRecord {
  const raw = req.headers.get(DOOR_CALLER_HEADER);
  const claims = raw === null ? null : doorLabel(raw);
  const who: ClientRecord = claims === null || claims === "unnamed" ? { name: client.name, id: client.id } : { name: client.name, id: client.id, claims };
  // The owner's client (spec 04a) says so in every line and record it writes: `{kind: "owner", ...}`.
  return client.owner === true ? { kind: "owner", ...who } : who;
}

/** The 429 of the bad-bearer brake. Not `device not paired`, so a phone never wipes what it stored on it. */
export function badBearerLimited(retryAfterMs: number | undefined): Response {
  const seconds = Math.max(1, Math.ceil((retryAfterMs ?? 60_000) / 1000));
  return secure(new Response("too many bad tokens; wait and try again", { status: 429, headers: { "retry-after": String(seconds) } }));
}

/**
 * The answer while the pairing registry cannot be read: `503 pairing unavailable`, retry in 5 s. A
 * torn or half-written `paired-devices.json` is a moment, not a verdict; the phone keeps its token and
 * its stored state, shows the bridge as unreachable, and the next poll after the repair goes through.
 */
export function pairingUnavailable(): Response {
  return secure(new Response("pairing unavailable", { status: 503, headers: { "retry-after": "5" } }));
}

/**
 * A peer or interface address in one spelling, so the two compare: lower case, no IPv6 zone
 * (`fe80::1%eth0`), and an IPv4 address a dual-stack listener reports in v4-mapped form
 * (`::ffff:100.64.10.3`) as the plain IPv4 one.
 */
export function normalizePeerAddress(address: string): string {
  const a = address.trim().toLowerCase().replace(/%.*$/, "");
  return a.startsWith("::ffff:") && a.includes(".") ? a.slice(7) : a;
}

/**
 * This host's own interface addresses, normalised, read fresh on every call. Fresh on purpose: a
 * tailnet address can arrive after the bridge started, and the gate asks only once the local secret
 * has already matched, so this costs one `getifaddrs` per CLI read and nothing for any phone.
 */
export function hostInterfaceAddresses(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) out.add(normalizePeerAddress(entry.address));
  }
  return out;
}

/**
 * Whether a bind host is one concrete, non-loopback IP address: the crew-peer case, where
 * `COLLIE_HOST` is the machine's tailnet or LAN address and nothing listens on loopback. False for
 * every loopback spelling, for a wildcard (`""`, `0.0.0.0`, `::`, which answer on loopback too, so the
 * CLI dials 127.0.0.1 there), and for a host NAME: what a name resolves to is not this function's to
 * guess, and a name bind keeps the strict loopback-only rule, which costs the CLI a refusal and
 * admits nobody.
 */
export function isConcreteNonLoopbackBind(host: string): boolean {
  const h = normalizePeerAddress(host.replace(/^\[|\]$/g, ""));
  if (isIP(h) === 0 || isLoopbackBindHost(h)) return false;
  // The unspecified address in every spelling: 0.0.0.0, ::, 0:0:0:0:0:0:0:0, ::0.
  return !(h === "0.0.0.0" || /^[0:]+$/.test(h));
}

/**
 * Whether a TCP peer is THIS host, for the local credential: loopback always, and one of this host's
 * own interface addresses ONLY when `bindHost` is a concrete non-loopback address
 * ({@link isConcreteNonLoopbackBind}). On a loopback bind (every lead, every single-machine install)
 * the rule is loopback-only, exactly as in 1.17.2. Strict: an address the runtime cannot name is not
 * this host, unlike {@link isLoopbackPeer}'s default for a missing one, because this admits a
 * credential rather than refusing a caller.
 */
export function isSameHostPeer(
  peer: string | null | undefined,
  bindHost: string,
  ownAddresses: () => ReadonlySet<string> = hostInterfaceAddresses,
): boolean {
  if (typeof peer !== "string" || peer.trim() === "") return false;
  if (isLoopbackPeer(normalizePeerAddress(peer))) return true;
  if (!isConcreteNonLoopbackBind(bindHost)) return false;
  return ownAddresses().has(normalizePeerAddress(peer));
}

/**
 * Headers a front door adds and the host's own CLI never sends: the forwarding set every proxy
 * writes (`tailscale serve`, Caddy, Traefik, nginx; {@link FORWARDING_HEADERS}), Cloudflare's edge
 * headers and Access token, and the two Tailscale identity headers `tailscale serve` adds for a user
 * node beside the login. A request carrying any of them came THROUGH something, so the local
 * credential is never admitted on it, from loopback or from an own address.
 *
 * `Tailscale-User-Login` is deliberately NOT here: `collie doctor` sends the configured login itself
 * (issue #238, `identityHeader` in cli/doctor.ts), because `checkAccess` fails closed without it
 * while `COLLIE_TRUSTED_USER` is set. `tailscale serve` adds `X-Forwarded-For` to every request it
 * proxies, so a request through serve is caught by that header, not by the login.
 */
export const PROXY_MARKER_HEADERS: readonly string[] = [
  ...FORWARDING_HEADERS,
  ...DOOR_PRESETS.cloudflare.edgeHeaders,
  DOOR_PRESETS.cloudflare.header,
  "tailscale-user-name",
  "tailscale-user-profile-pic",
];

/** Whether a request carries any {@link PROXY_MARKER_HEADERS} entry. */
export function carriesProxyMarker(headers: Headers): boolean {
  return PROXY_MARKER_HEADERS.some((h) => headers.has(h));
}

/**
 * The gate every browser-surface `guard` call asks: the pairing store, plus the host's local read
 * credential (bridge/local-secret.ts) when the request came from this host and through nothing.
 * `peerOf` is the listener's `requestIP`, injected so the peer rule is tested without a socket;
 * `bindHost` is the listener's own bind (`cfg.host`), passed explicitly so the rule never reads a
 * global; `ownAddresses` is injected so a test names the host's interfaces instead of reading the
 * real ones.
 *
 * THE RULE. The local credential is admitted when all three hold:
 *   1. the token matches the owner-only `local-secret` file;
 *   2. the request carries no proxy header ({@link carriesProxyMarker}): the CLI sends none, a front
 *      door always adds one;
 *   3. the kernel's TCP peer is loopback, or, ONLY when the listener is bound to one concrete
 *      non-loopback address, one of this host's own interface addresses ({@link isSameHostPeer}).
 *
 * WHY OWN ADDRESSES, AND ONLY ON A CONCRETE BIND. A crew peer binds one concrete address
 * (`COLLIE_HOST`, its tailnet or LAN address, CREW_PROTOCOL.md "The bind is `COLLIE_HOST`"), and
 * `Bun.serve` takes one hostname, so nothing answers on 127.0.0.1 there. `collie doctor` and
 * `collie crew update` dial the bound address, and a connection from this host to its own address
 * reports that address as the peer, not 127.0.0.1. Loopback-only refused the host's own CLI on every
 * deputy. On a loopback bind the CLI dials loopback and the wider rule buys nothing, so it is off:
 * a lead and a single-machine install keep 1.17.2's rule exactly.
 *
 * WHY THIS ADMITS NO OTHER MACHINE DIRECTLY. The peer is the kernel's, never a header. Another machine
 * connects from its OWN address, which is not in this host's set. It cannot borrow one of this host's
 * addresses: a TCP connection needs the handshake's reply, and a reply to this host's own address
 * stays on this host (and Linux drops an arriving packet whose source is a local address).
 *
 * THE RESIDUAL. A forwarder running ON THIS HOST (socat, `ssh -L`, Docker's userland proxy, a reverse
 * proxy that adds no header) connects to the bind FROM this host, so its peer is loopback or an own
 * address and rule 3 passes for whoever reached the forwarder. Rule 2 catches every forwarder that
 * says so (any HTTP proxy that writes `X-Forwarded-For` or `Forwarded`); a plain TCP relay says
 * nothing and passes. That is accepted: the same relay pointed at 127.0.0.1 always passed the
 * loopback rule too, and a relay only helps a caller who already HOLDS the secret. The peer rule was
 * never the boundary: the owner-only `local-secret` file is (bridge/local-secret.ts, ADR 0086's
 * amendment of 2026-10-08).
 */
export function browserPairingGate(
  store: Pick<PairingStore, "resolve" | "expired">,
  localCredential: LocalCredential | undefined,
  peerOf: (req: Request) => string | null | undefined,
  bindHost: string,
  ownAddresses: () => ReadonlySet<string> = hostInterfaceAddresses,
): PairingGate {
  return {
    resolve: (token) => store.resolve(token),
    expired: (token) => store.expired(token),
    local: (token, req) => {
      if (localCredential === undefined || !localCredential.matches(token)) return false;
      if (carriesProxyMarker(req.headers)) return false;
      return isSameHostPeer(peerOf(req), bindHost, ownAddresses);
    },
  };
}

/** The body of `GET /api/devices` and of a revoke's answer. */
interface DevicesResponseBody {
  enforced: boolean;
  current: string | null;
  currentExpired: boolean;
  devices: PairedDeviceWire[];
}

/**
 * The `/api/*` routes that answer without the pairing credential, and nothing else (ADR 0086):
 * `GET`/`HEAD /api/health`, which the updater and monitors ask before anyone has a token,
 * `POST /api/pair`, which is how a device gets one, and `POST /api/pair/request`, which is how an
 * unpaired browser asks a paired phone for one (ADR 0139). Every other `/api/` path, known or not, any
 * method, any spelling, is gated by {@link apiFrontGate} before the dispatcher routes it, except the
 * one shape in {@link OPEN_API_PATTERNS}.
 */
export const OPEN_API_ROUTES: readonly { readonly path: string; readonly methods: readonly string[] }[] = [
  { path: "/api/health", methods: ["GET", "HEAD"] },
  { path: "/api/pair", methods: ["POST"] },
  { path: "/api/pair/request", methods: ["POST"] },
];

/**
 * The open routes with an id in the path: `GET /api/pair/request/<id>`, the asking browser's poll, and
 * `DELETE` of the same path, its cancel (ADR 0139). Their credential is the poll secret in a header,
 * which only the request's creator holds; an unknown id and a wrong secret are the same 404.
 */
export const OPEN_API_PATTERNS: readonly { readonly pattern: RegExp; readonly methods: readonly string[] }[] = [
  { pattern: PAIR_REQUEST_ROUTE, methods: ["GET", "DELETE"] },
];

/** Whether this method and path are one of {@link OPEN_API_ROUTES} (exact path, exact method) or {@link OPEN_API_PATTERNS}. */
export function isOpenApiRoute(pathname: string, method: string): boolean {
  return (
    OPEN_API_ROUTES.some((r) => r.path === pathname && r.methods.includes(method)) ||
    OPEN_API_PATTERNS.some((r) => r.pattern.test(pathname) && r.methods.includes(method))
  );
}

/**
 * DENY BY DEFAULT: the one pairing check in front of the whole `/api/` dispatcher.
 *
 * Each route also calls {@link guard} for its own level, and that stays (a write's device factors and
 * `Origin` rule live there). This exists because per-route gating fails over time: a route added
 * without its `guard` call (the worktree list was one) is open to anybody who reaches the port. Here
 * every `/api/` path that is not exactly one of {@link OPEN_API_ROUTES} must pass a READ-level
 * `guard` first, whether or not any route below would answer it, so a new route is gated before
 * anyone remembers to gate it, and an unknown one answers the same 403 as a known one.
 *
 * `pathname` is the one the dispatcher routes on (after the mount is stripped), so no spelling can
 * reach a route without passing here: the check and the routing read the same string. `/crew/v1/*`
 * and `/standby/*` are not under `/api/` and keep their own admission. Null ⇒ carry on routing.
 */
export function apiFrontGate(
  req: Request,
  pathname: string,
  cfg: Config,
  pairing?: PairingGate,
): Response | null {
  if (!pathname.startsWith("/api/")) return null;
  if (isOpenApiRoute(pathname, req.method)) return null;
  const denied = guard(req, cfg, "read", pairing);
  if (denied) return pathname === MCP_PATH ? mcpAuthRefusal(req, cfg, denied, pairing) : denied;
  // The MCP endpoint (M109 spec 03) is for client tokens only: a paired device and the local key are refused
  // here, before the local key's own refusal, with the endpoint's one sentence.
  if (pathname === MCP_PATH && clientOf(req, pairing) === null) return text("this endpoint is for client tokens", 403);
  // The bridge's own local key reaches only the routes marked in LOCAL_KEY_ROUTES (bridge/local-key.ts).
  // Here, before any route matches and before any `?host=` forward, so the lead's key never reads a
  // member's pane either, and a route added later is closed to the key until someone marks it.
  if (isLocalRequest(req, pairing) && !isLocalKeyRoute(pathname, req.method)) return localKeyRefusal();
  // A client token reaches only what the rights table gives its level (bridge/api/http-routes.ts, M109
  // spec 01). Here, before any route matches and before any `?host=` forward, so a member is only ever
  // asked a declared client read. Deny by default: no row is a refusal.
  const client = clientOf(req, pairing);
  if (client !== null) {
    // The owner's client (spec 04a): the client rows at `read`, and the rows marked `owner`, nothing else.
    const may = client.owner === true ? ownerMay(pathname, req.method) : clientMay(pathname, req.method, client.level);
    if (!may) return text("this token's level does not reach this route", 403);
    pairing?.clientUsed?.(client.id);
  }
  return null;
}

/**
 * The front gate's refusal at the MCP endpoint (M109 spec 03). The gates are the same as on every route; only
 * the status of one answer moves: an unknown or missing bearer is 401 there, the MCP specification's status for
 * it, as a JSON-RPC error and with no `WWW-Authenticate` (Collie implements none of the specification's OAuth flow; a
 * static bearer is its "custom authentication"); the switch being off is a 401 of its own sentence. The brake's 429,
 * the 503 of an unreadable token file and a refused Host or Origin keep their own answers. The bad bearer was counted by `guard` already.
 */
function mcpAuthRefusal(req: Request, cfg: Config, denied: Response, pairing: PairingGate | undefined): Response {
  if (denied.status !== 403 || pairing === undefined || !checkAccess(req, cfg, "read").ok) return denied;
  const token = bearerToken(req.headers);
  if (token === null || !isClientTokenText(token)) return mcpUnauthorized(false);
  const verdict = clientVerdictOf(pairing, token).kind;
  if (verdict === "unknown") return mcpUnauthorized(false);
  return verdict === "off" ? mcpUnauthorized(true) : denied;
}

/** The 401 of the MCP endpoint: JSON-RPC, no `WWW-Authenticate` (why: {@link mcpAuthRefusalBody}). */
function mcpUnauthorized(off: boolean): Response {
  return secure(new Response(mcpAuthRefusalBody(off), { status: 401, headers: { "content-type": "application/json; charset=utf-8" } }));
}

/** The 404 of an OAuth discovery probe: JSON with the token hint (bridge/api/mcp.ts). */
function oauthDiscoveryNotFound(): Response {
  return secure(new Response(OAUTH_DISCOVERY_BODY, { status: 404, headers: { "content-type": "application/json" } }));
}

/** Whether this request is a client token's that gets the local key's view of the route's body (bridge/api/http-routes.ts). */
export function clientLocalView(req: Request, pathname: string, pairing?: PairingGate): boolean {
  const client = clientOf(req, pairing);
  return client !== null && clientGetsLocalView(pathname, req.method, client.level);
}

/** The 403 the local key meets on a route it may not reach: one code, whose sentence names the way in. */
export function localKeyRefusal(): Response {
  return jsonError(apiError("local.no_text"), 403, null);
}

/**
 * The bridge's dependency on {@link PairingStore}, structurally: the synchronous questions asked on
 * the request path. Named here rather than importing the class so the gate wiring below states
 * exactly what it needs — and so a test can pass a two-line object.
 *
 * There is no "is pairing on?" question any more: it always is (ADR 0086), so a gate that is present
 * is a gate that is enforced. Only a server built without a store at all (a unit test's) skips it.
 */
export interface PairingGate {
  /**
   * The device this token belongs to, or null. An expired token resolves to null. THROWS when the
   * registry cannot be read ({@link PairingStore.resolve}); the gate answers 503, never "not paired".
   */
  resolve(token: string | null): { label: string; tokenHash?: string } | null;
  /**
   * Whether this token belongs to a device whose expiry passed. Optional so a test may still pass a
   * two-line gate; {@link PairingStore} always answers it.
   */
  expired?(token: string | null): boolean;
  /**
   * Whether this token is the host's own local credential (bridge/local-secret.ts) AND this request
   * came from this host through nothing: no proxy header, and a loopback peer or, on a concrete
   * non-loopback bind only, one of the host's own addresses ({@link browserPairingGate}). A READ credential only: {@link guard} asks it for `"read"` and for no
   * other level, so it never types into a terminal and never opens the Files view. Optional: a gate
   * without it (a test's, or a bridge that could not write the file) knows no local credential.
   */
  local?(token: string | null, req: Request): boolean;
  /**
   * Who a `ct_` bearer is (M109 spec 01, bridge/client-tokens.ts). THROWS while the token file cannot be
   * read. Absent: every client token is unknown.
   */
  client?(token: string): ClientVerdict;
  /** Note a client token's use, throttled, into its own seen file. */
  clientUsed?(id: string): void;
  /**
   * Count one bearer that resolved to nobody, and answer the brake's 429 once the source is over its
   * limit, or null. A bearer that resolves is never counted.
   */
  badBearer?(req: Request, token: string): Response | null;
}

/**
 * Who this request is, across BOTH device gates — the value that lands in the audit log and in the
 * snapshot's `device` field.
 *
 * A pairing label is preferred over the header name because it is the stronger claim: the label was
 * chosen by someone holding a code the operator read off a terminal, whereas the header is whatever
 * the proxy asserts. Pairing is always on (ADR 0086), so with a store present this always reports
 * `enforced: true`. Without one (a unit test's server) it is exactly what {@link deviceAuth} says.
 */
export function requestDevice(req: Request, cfg: Config, pairing?: PairingGate): DeviceAuth {
  // A program through the local door (ADR 0181): no device of a person is named, and it may write on the
  // door's allow-list. The audit names it by `via: "door"` and its caller (bridge/audit.ts).
  if (doorCallerOf(req) !== null) return { enforced: true, device: null, authorized: true };
  // A client token (M109 spec 01) is named `token:<name>`, never authorised: the audit line, and the
  // `X-Crew-Device` of a forward, name it so, and `:` is in no token name, so the value never equals a
  // device name a member's header allowlist holds.
  const client = clientOf(req, pairing);
  if (client !== null) return { enforced: true, device: `token:${client.name}`, authorized: false };
  const header = deviceAuth(req, cfg);
  if (pairing === undefined) return header;
  const token = bearerToken(req.headers);
  // An unknown client bearer is nobody, and never reaches the device registry.
  if (isClientTokenText(token)) return { enforced: true, device: header.device, authorized: false };
  // The host's CLI reads under the synthetic label `local`, and is never authorised to write.
  if (pairing.local?.(token, req) === true) return { enforced: true, device: LOCAL_LABEL, authorized: false };
  let paired: { label: string } | null;
  try {
    paired = pairing.resolve(token);
  } catch {
    // The registry went unreadable after the gate let this request in. Attribution is not a gate:
    // nobody is named and nothing is authorised, and the next request meets the 503 at the gate.
    paired = null;
  }
  return {
    enforced: true,
    device: paired?.label ?? header.device,
    // Both gates apply, so authorisation is their conjunction — an allowlisted header on an unpaired
    // device is still read-only, and vice versa.
    authorized: header.authorized && paired !== null,
  };
}

/**
 * Whether `req` is the host's own CLI: the local read credential, from this host through no proxy
 * ({@link browserPairingGate}'s `local`). A paired phone is never this, nor a request with no token.
 */
export function isLocalRequest(req: Request, pairing?: PairingGate): boolean {
  if (pairing === undefined || doorCallerOf(req) !== null) return false;
  return pairing.local?.(bearerToken(req.headers), req) === true;
}

/**
 * The label of the paired device that sent `req`, or null: no pairing on this bridge, no token, an
 * expired or unknown one, the host's own local credential, or a registry that cannot be read. Used
 * where a change is credited by name on screen (Settings → Voice, "Last changed by"), so it is the
 * label the device's owner chose at pairing and never the token, an address or a header value.
 */
export function pairedLabel(req: Request, pairing?: PairingGate): string | null {
  // A door caller is a program, never a paired device of a person (ADR 0181).
  if (pairing === undefined || doorCallerOf(req) !== null) return null;
  const token = bearerToken(req.headers);
  if (pairing.local?.(token, req) === true) return null;
  // A client token is never a paired device: no push "is looking", no tricks watch, no "Last changed by".
  if (isClientTokenText(token)) return null;
  try {
    return pairing.resolve(token)?.label ?? null;
  } catch {
    return null;
  }
}

/**
 * The id of the paired device's record that sent `req`, for the hill's answer (M96): `hillDeviceId` of
 * its token hash, or null where {@link pairedLabel} is null or the gate names no record. Beside the label,
 * so an answer still says which pairing gave it after a rename. Attribution, never a signature.
 */
export function pairedDeviceId(req: Request, pairing?: PairingGate): string | null {
  if (pairing === undefined || doorCallerOf(req) !== null) return null;
  const token = bearerToken(req.headers);
  if (pairing.local?.(token, req) === true) return null;
  if (isClientTokenText(token)) return null;
  try {
    const tokenHash = pairing.resolve(token)?.tokenHash;
    return tokenHash === undefined ? null : hillDeviceId(tokenHash);
  } catch {
    return null;
  }
}

/**
 * Optional per-device authorisation, layered on top of {@link checkAccess}. Off by default; enabled
 * by setting COLLIE_DEVICE_HEADER to the header a trusted upstream proxy injects, carrying an opaque
 * device identifier. The header is trusted only because the bridge binds loopback behind the proxy,
 * so a direct client can't forge it (the same trust basis as the Tailscale identity header). Matrix:
 *
 *   - feature off (no header configured) → not enforced, fully authorised (today's behaviour).
 *   - header absent                      → read-only, same as an unlisted device. Configuring the
 *                                          header is the operator asserting that the proxy sets it
 *                                          on every request, so a request without one did not come
 *                                          through that proxy and must not drive a terminal.
 *   - header present, value allowlisted  → authorised; the session is attributed to that device.
 *   - header present, value not listed   → read-only. The "unknown" sentinel is never authorised,
 *                                          and an empty allowlist makes every device read-only — a
 *                                          fail-closed default for a security toggle you turned on.
 *
 * "Read-only" is the whole scope of this gate, deliberately: {@link guard} consults it only for
 * `"write"`, so a header-less caller still reads panes. That is the existing design (a read-only
 * device is meant to watch), and this function does not change it. What changes is that a missing
 * header no longer counts as the operator.
 *
 * The absent-header case deliberately has no loopback exemption. It looks like the natural place for
 * one, but every supported front door is a proxy co-located with the bridge (tailscale serve and the
 * documented reverse proxies all connect to 127.0.0.1), so a loopback peer says nothing about
 * whether the caller is the operator on the host or a remote client whose proxy failed to inject the
 * header. Driving a pane from the host is still one flag away: send an allowlisted id yourself.
 */
export function deviceAuth(req: Request, cfg: Config): DeviceAuth {
  if (!cfg.deviceHeader) return { enforced: false, device: null, authorized: true };
  const raw = req.headers.get(cfg.deviceHeader);
  const device = raw?.trim() ? raw.trim() : null;
  if (!device) return { enforced: true, device: null, authorized: false };
  const authorized = device !== "unknown" && cfg.deviceAllowlist.includes(device);
  return { enforced: true, device, authorized };
}

// Apply the shared hardening headers (nosniff / no-referrer) to any response. Every response the
// bridge emits funnels through json(), text(), serveStatic(), or a handful of inline responses —
// all of which pass through here — so the headers are set exactly once, consistently.
function secure(res: Response): Response {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  return res;
}

function json<TBody>(data: TBody, acceptEncoding: string | null, status = 200): Response {
  const response = gzipJsonResponse(data, acceptEncoding);
  if (status === 200) return secure(response);
  return secure(new Response(response.body, { status, headers: response.headers }));
}

/**
 * A JSON error body with a non-200 status (e.g. an unknown-session 404). The body is tiny (below the
 * gzip threshold), so a plain uncompressed JSON response is the whole story — no need for the gzip
 * path. `acceptEncoding` is accepted for call-site symmetry with {@link json} but not needed here.
 *
 * It takes a BODY rather than a message so a caller must have gone through {@link apiError} to get
 * one — which is what keeps a refusal's English and its code in the catalogue together. The bare
 * `{ error }` shape stays legal for two callers that must not carry a code: the crew link's 404, and
 * the Files view's `404 { error: "unknown-path" }` (ADR 0083), whose `error` IS the machine word, as
 * Changes' `reason: "unknown-path"` is, and which the web tells apart from an older member's 404 by it.
 */
/** A refusal of a client's tricks read: `{ok: false, error, code}` with its own status, never cached. */
/**
 * The client's tricks read of this machine, or undefined where it is not served: no read on the surface, or
 * the surface says this machine serves none (the Windows gate; a crew member, a deputy or a deposed lead,
 * which schedule no tricks). The capability in `/api/config` and the route ask this one function, so the two
 * never differ.
 */
function clientTricksRead(tricks: TricksSurface | undefined): (() => Promise<ClientTricksSource>) | undefined {
  if (tricks?.clientRead === undefined || tricks.servesClientRead?.() !== true) return undefined;
  return tricks.clientRead.bind(tricks);
}

function trickReadRefusal(code: TrickReadRefusal, field?: TrickReadField): Response {
  return secure(new Response(JSON.stringify(trickReadRefusalBody(code, field)), { status: TRICK_READ_REFUSALS[code].status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }));
}

function jsonError(
  body: ApiErrorBody | { error: string },
  status: number,
  _acceptEncoding: string | null,
): Response {
  return secure(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json; charset=utf-8" },
    }),
  );
}

/** The status and body {@link updateNotStarted} answers with. */
export interface UpdateNotStartedAnswer {
  readonly status: number;
  readonly body: ApiErrorBody;
}

/**
 * The answer to an update start (`/api/update`, `/rollback`, `/back`) that did not start. A refusal the
 * launcher decided on carries its own code: `update.manager_unreachable` is a 503, the manager is the
 * service that is not available, and nothing was started or written. Anything else is the spawn
 * itself failing, `update.start_failed` with its reason, as before.
 */
export function updateNotStarted(started: {
  readonly reason: string;
  readonly refusal?: "update.manager_unreachable";
}): UpdateNotStartedAnswer {
  if (started.refusal !== undefined) return { status: 503, body: apiError(started.refusal) };
  return { status: 500, body: apiError("update.start_failed", { reason: started.reason }) };
}

/** The message of a thrown value, without assuming the `catch` handed us an Error. */
function errorText<T>(err: T): string {
  return err instanceof Error ? err.message : String(err);
}

/** The headers {@link serveStatic} composes. `.html` and `sw.js` each add one more. */
type StaticHeaders = {
  "content-type": string;
  "cache-control": string;
  "content-security-policy"?: string;
  "service-worker-allowed"?: string;
} & Record<string, string>;

/** What `/api/surface` answers once the gate passed and the session resolved: with the mode off (no
 *  shadow on the runtime) the route is not there, a 404 that says why; else the shadow's body. */
export const SURFACE_OFF_TEXT = "surface shadow mode is off (COLLIE_SURFACE_SHADOW=1 turns it on)";
export function surfaceRoute(shadow: SurfaceShadow | undefined, paneId: string | null, redact: boolean, acceptEncoding: string | null): Response {
  if (shadow === undefined) return text(SURFACE_OFF_TEXT, 404);
  const answer = surfaceRouteBody(shadow, paneId, redact);
  return json(answer.body, acceptEncoding, answer.status);
}

/** What `/api/send` answers with the flag off: the route is not there, a 404 that says why. */
export const SEND_OFF_TEXT = "the send protocol is off (COLLIE_SEND_PROTOCOL=0 turned it off; it is on by default)";
/** The longest text one send takes, in UTF-16 units. A longer message is a file, not a reply. */
export const SEND_MAX_TEXT = 64 * 1024;

/**
 * A `/api/send` body, checked field by field, or null (a 400). Pure + exported for its test: the
 * handler lives inside `Bun.serve`. The text may be empty only for `prepare`, which writes nothing.
 */
export function parseSendRequest(body: JsonValue | undefined): ({ pane: string; resendOf?: string } & SendRequest) | null {
  const fields = asJsonRecord(body);
  if (fields === null) return null;
  const { id, pane, text: words, mode, rowsHash, revision, capAck, resendOf, when, secret, override } = fields;
  if (typeof id !== "string" || !REQUEST_ID.test(id)) return null;
  if (typeof pane !== "string" || pane.length === 0 || pane.length > 256) return null;
  if (typeof words !== "string" || words.length > SEND_MAX_TEXT) return null;
  // A Resend of an ended held row (M56 spec 15 review): the bridge sends the row's stored text, so the
  // body carries none, and the stored mode stands.
  if (resendOf !== undefined && (typeof resendOf !== "string" || !REQUEST_ID.test(resendOf) || resendOf === id)) return null;
  const chosen = mode === undefined ? "send" : SEND_MODES.find((m) => m === mode);
  if (chosen === undefined) return null;
  if (resendOf === undefined && chosen !== "prepare" && words.trim().length === 0) return null;
  const request: { pane: string; resendOf?: string } & SendRequest = { id, pane, text: words, mode: chosen };
  if (resendOf !== undefined) Object.assign(request, { resendOf });
  if (rowsHash !== undefined) {
    if (typeof rowsHash !== "string" || !/^[0-9a-f]{1,64}$/u.test(rowsHash)) return null;
    Object.assign(request, { rowsHash });
  }
  if (revision !== undefined) {
    if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0) return null;
    Object.assign(request, { revision });
  }
  if (capAck !== undefined) {
    if (typeof capAck !== "boolean") return null;
    Object.assign(request, { capAck });
  }
  // M69: `steer` asks for a steer into the running turn; any other word is a bad request. Whether the
  // caller may steer is the route's to say (`fromPhone`), never the body's.
  if (when !== undefined && when !== null) {
    const chosenWhen = SEND_WHENS.find((w) => w === when);
    if (chosenWhen === undefined) return null;
    Object.assign(request, { when: chosenWhen });
  }
  // A send into a sign-in field (`idle.frame.secret`): only `true` is a word.
  if (secret !== undefined) {
    if (secret !== true) return null;
    Object.assign(request, { secret: true });
  }
  // The person's commit tap on a screen Collie could not read (M102 spec 01): only `true` is a word, and
  // only on the shape of such a tap, a plain send or command that names the rows hash it saw. Any other
  // shape is a bad request. Whether the request may carry the word is the protocol's to say (`fromPhone`).
  if (override !== undefined) {
    if (override !== true || rowsHash === undefined || resendOf !== undefined) return null;
    if (when !== undefined && when !== null) return null;
    if (secret !== undefined || (chosen !== "send" && chosen !== "command")) return null;
    Object.assign(request, { override: true });
  }
  return request;
}

/**
 * `POST /api/send` once the write gate passed and the session resolved (M56 spec 05). With the flag
 * off (no protocol on the runtime) the route is not there. An agent pane only: the harness picks the
 * profile. A screenless pane refuses it the way it refuses the raw reply. Every outcome is a 200 with
 * the answer; a malformed body is a 400. One audit line per request, with the outcome and never the text.
 */
/**
 * Whether a pane's view says `canSteer` (M69): a screen session that runs the Send Protocol, whose
 * Surface shadow reads the pane's harness as one it may steer ({@link SurfaceShadow.canSteer}). A
 * program session (a durable pane, its own `driver`) never steers. Exported for its test.
 */
export function paneCanSteer(from: { readonly send?: unknown; readonly driver?: unknown; readonly surface?: Pick<SurfaceShadow, "canSteer"> }, paneId: string): boolean {
  return from.driver === undefined && from.send !== undefined && from.surface?.canSteer(paneId) === true;
}

/**
 * Whether a pane of this session carries `askRoute` (M102 spec 14): a terminal session whose ask book
 * answers a screen card's tap by id, through `POST /api/ask/<id>`, also when a lead forwards it. A
 * program session answers through its driver and keeps its own route on a crew; it carries no mark.
 */
export function paneTakesAskRoute(from: { readonly driver?: unknown; readonly asks?: unknown }): boolean {
  return from.driver === undefined && from.asks !== undefined;
}

/** What `sendRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface SendRouteRuntime {
  readonly send?: SendProtocol;
  /** A program session's structured driver (M56 spec 14). It takes the send and the ask in place of the screen's. */
  readonly driver?: ProgramDriver;
  readonly name: string;
  readonly herdr: Pick<MuxAdapter, "controlTurn">;
  readonly engine: {
    current(): { readonly agents: readonly (Pick<AgentView, "paneId" | "agent"> & { readonly status?: AgentView["status"]; readonly blockedBy?: AgentView["blockedBy"] })[]; readonly shellPanes?: readonly Pick<AgentView, "paneId">[] };
    noteInput(): void;
    pokeNow(): void;
  };
}

/**
 * The send modes that put the person's own words into the session. Not a `command` (a `/compact` answers
 * no question), and not a staged `append`/`replace`/`prepare` or a discard (C-N1, review 8).
 */
const SPOKE_MODES: ReadonlySet<SendRequest["mode"]> = new Set(["send", "submit"]);
/** The outcomes of a send whose words reached the session now. Not `held`: it may still be cancelled or expire. */
const SPOKE_OUTCOMES: ReadonlySet<string> = new Set(["effective", "sent", "steered"]);

/** Whether one phone send counts as the person writing to the session (1.29.0, the Hill's quiet mark). */
export function sendSpoke(mode: SendRequest["mode"], outcome: string): boolean {
  return SPOKE_MODES.has(mode) && SPOKE_OUTCOMES.has(outcome);
}

/** The pane states in which a session waits for the person: no turn runs, and no question or dialog is open. */
const WAITING_STATES: ReadonlySet<string> = new Set(["idle", "done"]);

/**
 * Whether the session waits for the person, by the bridge's last read of its pane: {@link WAITING_STATES},
 * or `blocked` by an error (`blockedBy: "error"`), which also runs no turn and shows no dialog (PR 787).
 */
export function sessionWaited(pane: { readonly status?: AgentView["status"] | undefined; readonly blockedBy?: AgentView["blockedBy"] } | undefined): boolean {
  const status = pane?.status;
  if (status === undefined) return false;
  return WAITING_STATES.has(status) || isErrorBlocked({ status, blockedBy: pane?.blockedBy });
}

/**
 * Whether one phone send that spoke ALSO started the session's next turn (M96 spec 10): the Hill then
 * closes that session's open cards with nothing typed. A positive reading only, from two sources that
 * must agree: the bridge's own state read the pane waiting right before the send (`waited`, the
 * WAITING_STATES), and the Send Protocol's receipt says the words went in as a new prompt, `effective`
 * (the harness's own prompt edge took it) or `sent`, and not `queued` behind a running turn (a Stop may
 * give a queued send back). A `steered` send joined the running turn and keeps the quiet mark only.
 */
export function sendStartedTurn(mode: SendRequest["mode"], outcome: string, read: { readonly queued: boolean; readonly waited: boolean }): boolean {
  return sendSpoke(mode, outcome) && outcome !== "steered" && !read.queued && read.waited;
}

export async function sendRoute(
  rt: SendRouteRuntime,
  body: JsonValue | undefined,
  context: {
    readonly audit: AuditLog;
    readonly device: string | null;
    readonly redact: boolean;
    readonly acceptEncoding: string | null;
    /**
     * Told once per send whose words reached a pane (`sendSpoke`): the Hill marks that session's open cards.
     * `started` is `sendStartedTurn`: the send also started the session's next turn, and the Hill closes them.
     */
    readonly spoke?: (paneId: string, started: boolean) => void;
    /**
     * The agent views, for a send with a `view` field: given only by `POST /api/send` once the request
     * passed the paired-device gate. Absent (any other caller, a crew route, a test), a `view` is refused 403.
     */
    readonly view?: { readonly service: AgentViewService; readonly addressOf: (paneId: string) => string | null };
  },
): Promise<Response> {
  const viewField = readViewSendField(asJsonRecord(body)?.view ?? undefined);
  if (viewField !== undefined) {
    if (context.view === undefined) return text(VIEW_PAIRED_ONLY, 403);
    if (viewField === null) return text("bad send request", 400);
    return await viewSendRoute(rt, body, { ...context, view: context.view, field: viewField });
  }
  if (rt.driver !== undefined) return programSendRoute(rt, rt.driver, body, context);
  // A refusal before the Send Protocol leaves one record and names its code (M102 spec 14, I3).
  const refuse = (res: Response, reason: RefusalReason, paneId?: string): Response => routeRefusal(res, { action: "send", reason, paneId: paneId ?? bodyPaneOf(body), session: rt.name, ...context });
  if (rt.send === undefined) return refuse(text(SEND_OFF_TEXT, 404), "send_off");
  const request = parseSendRequest(body);
  if (request === null) return refuse(text("bad send request", 400), "bad_body");
  const refusal = rawInputRefusal(rt.herdr);
  if (refusal !== null) return refuse(json(refusal.body, context.acceptEncoding, refusal.status), "no_raw_input", request.pane);
  // An agent pane's string picks its profile; a bare shell, or an agent with no profile, has none and is typed and Entered blind.
  const harness = replySendOf(rt).harnessOf(request.pane);
  if (harness === null) return refuse(text("no such terminal pane", 404), "no_pane", request.pane);
  const { pane: paneId, resendOf, ...asked } = request;
  // `POST /api/send` is the phone's route: a person's send, the one caller that may steer (M69).
  let sendRequest: SendRequest = { ...asked, fromPhone: true };
  // A Send or Discard on a queued message that came back to the box (ADR 0122): `resendOf` names the
  // queued request, the mode is `submit` or `discard`, and the text is the bridge's own, unmasked.
  // A retry of a Resend or of a returned card's Send whose answer was lost: the id is known, so its stored
  // receipt is the answer, before the source row is looked for (the first try took that row away). Nothing
  // is sent again. An id the store does not know falls through to the 404 below.
  if (resendOf !== undefined) {
    const stored = await rt.send.settledAnswer(sendRequest, { session: rt.name, paneId, harness });
    if (stored !== null) {
      if (stored.receipt !== undefined && stored.receipt.outcome !== "refused") {
        rt.send.dismissReturned(resendOf);
        rt.send.dismissHeld(rt.name, paneId, resendOf);
      }
      return json(context.redact ? maskedAnswer(stored) : stored, context.acceptEncoding);
    }
  }
  const returned = resendOf !== undefined && (asked.mode === "submit" || asked.mode === "discard") ? rt.send.returnedSource(rt.name, paneId, resendOf) : null;
  if (resendOf !== undefined && returned !== null) {
    const { when: _steer, ...plain } = asked;
    sendRequest = { ...plain, text: returned, returnedCard: true };
  } else if (resendOf !== undefined) {
    // The stored text, unmasked: never the row the phone shows, which the redact setting may mask.
    const source = rt.send.resendSource(rt.name, paneId, resendOf);
    if (source === null) return refuse(text("no such ended held send on this pane", 404), "no_held_send", paneId);
    // A Resend goes on the queued path, as the held send it repeats: never a steer (M69), so `when`
    // goes with `fromPhone`.
    const { when: _steer, ...plain } = asked;
    sendRequest = { ...plain, text: source.text, mode: source.mode };
  }
  // Whether the session waited for the person right before this send, by the bridge's own last read.
  const waited = sessionWaited(rt.engine.current().agents.find((agent) => agent.paneId === paneId));
  let answer = await rt.send.handle(sendRequest, { session: rt.name, paneId, harness });
  let receipt = answer.receipt;
  // The old row goes once the new request was taken; a refusal keeps it, text and all.
  if (resendOf !== undefined && receipt !== undefined && receipt.outcome !== "refused") {
    if (returned !== null) rt.send.dismissReturned(resendOf);
    else rt.send.dismissHeld(rt.name, paneId, resendOf);
  }
  // Discard on a returned card whose box changed since (the fresh read under the pane lock no longer
  // shows exactly that text): nothing was pressed, and only the card goes. The answer says so.
  if (returned !== null && sendRequest.mode === "discard" && receipt?.outcome === "refused" && receipt.detail === BOX_CHANGED) {
    rt.send.dismissReturned(resendOf!);
    receipt = { ...receipt, detail: RETURNED_CARD_DROPPED };
    answer = { ...answer, receipt };
  }
  if (receipt !== undefined) {
    const detail: AuditDetail = { mode: sendRequest.mode, outcome: receipt.outcome, textLength: receipt.textLength, probed: receipt.keys.includes("probe") };
    if (resendOf !== undefined) detail.resend = true;
    if (receipt.reason !== undefined) detail.reason = receipt.reason;
    // The road the send took (M99 spec 03), only when a data try was made: `data`, or `screen` after one.
    const path = rt.send.pathOf(sendRequest.id);
    if (path !== null) detail.path = path;
    context.audit.record({ action: "send", paneId, session: rt.name, device: context.device, detail });
    if (sendSpoke(sendRequest.mode, receipt.outcome)) context.spoke?.(paneId, sendStartedTurn(sendRequest.mode, receipt.outcome, { queued: receipt.queued === true, waited }));
    if (receipt.keys.length > 0) {
      rt.engine.noteInput();
      rt.engine.pokeNow();
    }
  }
  const out = context.redact ? maskedAnswer(answer) : answer;
  return json(out, context.acceptEncoding);
}

/**
 * A send answer as it leaves a bridge that masks secret shapes: its surface masked, the rows of a
 * refused override (M102 spec 12) masked row by row, and the draft an offer quotes (ADR 0166). The
 * rows hash stays the hash of the plain rows.
 */
export function maskedAnswer(answer: SendAnswer): SendAnswer {
  const surface = answer.surface === undefined ? {} : { surface: maskSurface(answer.surface) };
  const rows = answer.rows === undefined ? {} : { rows: answer.rows.map(redactText) };
  // The draft an offer quotes (ADR 0166) is masked like the mirror's text and the held rows.
  const draft = answer.draftText === undefined ? {} : { draftText: redactText(answer.draftText) };
  return { ...answer, ...surface, ...rows, ...draft };
}

/** A view send's refusal before the Send Protocol: HTTP 409 with the code, so the phone shows it and never retries. */
function viewRefused(code: string, error: string, acceptEncoding: string | null): Response {
  return json({ error, code, view: true }, acceptEncoding, 409);
}

/**
 * A send from an agent view (SECURITY rules 2 to 6, 8): `{ id, pane, view: { trick, session, rev, control } }`
 * for a tap, `{ id, pane, text, view: { trick, session } }` for typed text. The bridge builds the line from
 * its own stored screen (`prepareSend`); the phone's `text` of a tap is never read. A refusal before the
 * protocol answers 409 `{ error, code, view: true }`; a send that reached the protocol answers its receipt,
 * as any send, with `view: { line }`, the exact text handed to the session. One audit line either way.
 */
async function viewSendRoute(
  rt: SendRouteRuntime,
  body: JsonValue | undefined,
  context: {
    readonly audit: AuditLog;
    readonly device: string | null;
    readonly redact: boolean;
    readonly acceptEncoding: string | null;
    readonly spoke?: (paneId: string, started: boolean) => void;
    readonly view: { readonly service: AgentViewService; readonly addressOf: (paneId: string) => string | null };
    readonly field: ViewSendField;
  },
): Promise<Response> {
  const fields = asJsonRecord(body);
  const id = fields?.id;
  const paneId = fields?.pane;
  const typed = asJsonString(fields?.text);
  if (typeof id !== "string" || !REQUEST_ID.test(id) || typeof paneId !== "string" || paneId.length === 0 || paneId.length > 256) return text("bad send request", 400);
  const tap = context.field.rev !== undefined;
  if (!tap && (typed === undefined || typed.trim() === "" || typed.length > SEND_MAX_TEXT)) return text("bad send request", 400);
  if (rt.driver !== undefined || rt.send === undefined) return viewRefused("wrong_session", "an agent view sends to a session with a screen only", context.acceptEncoding);
  const refusal = rawInputRefusal(rt.herdr);
  if (refusal !== null) return json(refusal.body, context.acceptEncoding, refusal.status);
  const harness = replySendOf(rt).harnessOf(paneId);
  const own = context.view.addressOf(paneId);
  if (harness === null || own === null) return text("no such terminal pane", 404);
  const plan = await context.view.service.prepareSend({ field: context.field, own, typed: tap ? null : (typed ?? null), device: context.device });
  if (!plan.ok) {
    context.audit.record({ action: "send", paneId, session: rt.name, device: context.device, detail: { mode: "send", outcome: "refused", reason: plan.code, view: context.field.trick } });
    return viewRefused(plan.code, plan.error, context.acceptEncoding);
  }
  const mode: SendRequest["mode"] = plan.plain && isCommand(plan.line) ? "command" : "send";
  const sendRequest: SendRequest = { id, text: plan.line, mode, fromPhone: plan.plain, view: { head: !plan.plain, check: plan.check } };
  let receipt: SendReceipt | undefined;
  let answer: Awaited<ReturnType<SendProtocol["handle"]>>;
  try {
    answer = await rt.send.handle(sendRequest, { session: rt.name, paneId, harness });
    receipt = answer.receipt;
  } finally {
    plan.done({ rid: id, sent: receipt !== undefined && SPOKE_OUTCOMES.has(receipt.outcome), reason: receipt?.reason ?? (receipt === undefined ? "crash" : null), landed: viewLanded(receipt) });
  }
  if (receipt !== undefined) {
    const detail: AuditDetail = { mode, outcome: receipt.outcome, textLength: receipt.textLength, view: plan.trick };
    if (receipt.reason !== undefined) detail.reason = receipt.reason;
    context.audit.record({ action: "send", paneId, session: rt.name, device: context.device, detail });
    // A view's line marks the cards only: whether it started a turn is not read here (M96 spec 10).
    if (plan.plain && sendSpoke(mode, receipt.outcome)) context.spoke?.(paneId, false);
    if (receipt.keys.length > 0) {
      rt.engine.noteInput();
      rt.engine.pokeNow();
    }
  }
  const out = context.redact ? maskedAnswer(answer) : answer;
  // The receipt says how the keys ended: a line that landed but did not end `sent` carries its outcome (review 9 R7).
  const landed = viewLanded(receipt);
  return json({ ...out, view: landed === undefined ? { line: plan.line } : { line: plan.line, outcome: landed } }, context.acceptEncoding);
}

/** A view send whose keys landed but that did not end `sent`: its outcome, else undefined. */
function viewLanded(receipt: SendReceipt | undefined): ViewSentOutcome | undefined {
  if (receipt === undefined) return undefined;
  return receipt.outcome === "typed_not_submitted" || receipt.outcome === "unknown" ? receipt.outcome : undefined;
}

/** What `stopRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface StopRouteRuntime extends Pick<SendRouteRuntime, "send" | "engine"> {
  readonly stop?: StopService;
}

/**
 * `POST /api/pane/:id/abort` on a pane with a screen (M68 spec 01): `{ requestId }` in, one receipt out
 * (`stopped`, `pressed` or `refused` with a reason), always a 200; a body that is no request id is a 400.
 * The same request id answers the same receipt and presses once. One audit line per tap: request id,
 * keys by name, outcome, and never a message text.
 */
export async function stopRoute(
  rt: StopRouteRuntime,
  paneId: string,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly session: string; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (rt.stop === undefined) return text("stop is not available on this session", 404);
  const requestId = asJsonRecord(body)?.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return text("bad body", 400);
  const harness = replySendOf(rt).harnessOf(paneId);
  // A missing pane answers the Stop's own receipt, so the phone can tell it from the bare 404 of a
  // build with no Stop for a screen pane (an older crew member: `unsupported_build` on the phone).
  if (harness === null) return json({ requestId, outcome: "refused", reason: "pane_gone" }, context.acceptEncoding, 404);
  const answer = await rt.stop.handle(requestId, paneId, harness);
  if (answer.kind === "id_reused") return json({ requestId, outcome: "refused", reason: "request-id-reused" }, context.acceptEncoding, 409);
  const { receipt } = answer;
  const detail: AuditDetail = { requestId, outcome: receipt.outcome, replayed: answer.replayed };
  if (receipt.reason !== undefined) detail.reason = receipt.reason;
  if (receipt.keys !== undefined) detail.keys = [...receipt.keys];
  // The key went out while another bridge still wrote into the pane (M102 spec 16): the record says so.
  if (answer.bypassed === true) detail.lock = "bypassed";
  context.audit.record({ action: "abort", paneId, session: context.session, device: context.device, detail });
  // A replay pressed nothing this time; a first tap that pressed makes the engine look again soon.
  if (receipt.keys !== undefined && !answer.replayed) {
    rt.engine.noteInput();
    rt.engine.pokeNow();
  }
  return json(receipt, context.acceptEncoding);
}

/** What `clearRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface ClearRouteRuntime extends Pick<SendRouteRuntime, "send" | "engine"> {
  readonly clear?: ClearService;
}

/**
 * `POST /api/pane/:id/clear` on a pane with a screen (ADR 0116, the Clear paragraph): `{ requestId }` in, one
 * receipt out (`cleared`, or `refused` with a reason), always a 200; a body that is no request id is a 400.
 * The same request id answers the same receipt and presses once. One audit line per tap: request id,
 * outcome and reason, and never the box's text. A `cleared` receipt carries the cleared text (`draft`)
 * for the phone's Restore; where this bridge masks secret shapes (`redact`) and the text holds one, the
 * receipt goes without it, since a Restore would type the mask.
 */
export async function clearRoute(
  rt: ClearRouteRuntime,
  paneId: string,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly session: string; readonly acceptEncoding: string | null; readonly redact?: boolean },
): Promise<Response> {
  if (rt.clear === undefined) return text("clear is not available on this session", 404);
  const requestId = asJsonRecord(body)?.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return text("bad body", 400);
  const harness = replySendOf(rt).harnessOf(paneId);
  // A missing pane answers the Clear's own receipt, so the phone can tell it from the bare 404 of a
  // build with no Clear (an older crew member: `unsupported_build` on the phone).
  if (harness === null) return json({ requestId, outcome: "refused", reason: "pane_gone" }, context.acceptEncoding, 404);
  const answer = await rt.clear.handle(requestId, paneId, harness);
  if (answer.kind === "id_reused") return json({ requestId, outcome: "refused", reason: "request-id-reused" }, context.acceptEncoding, 409);
  const { receipt: full } = answer;
  const { draft, ...bare } = full;
  const receipt = draft === undefined || (context.redact === true && redactText(draft) !== draft) ? bare : full;
  // Named fields only: the draft never reaches the audit line.
  const detail: AuditDetail = { requestId, outcome: receipt.outcome, replayed: answer.replayed, pressed: answer.pressed };
  if (receipt.reason !== undefined) detail.reason = receipt.reason;
  context.audit.record({ action: "clear", paneId, session: context.session, device: context.device, detail });
  // A replay pressed nothing this time; a first tap that pressed makes the engine look again soon.
  if (answer.pressed && !answer.replayed) {
    rt.engine.noteInput();
    rt.engine.pokeNow();
  }
  // Another bridge writes into the pane (M102 spec 16): the phone also reads the code off the header.
  if (receipt.reason === "pane_busy") return withRefusal(json(receipt, context.acceptEncoding), "bridge", "pane_busy");
  return json(receipt, context.acceptEncoding);
}

/** What `dequeueRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface DequeueRouteRuntime extends Pick<SendRouteRuntime, "send" | "engine"> {
  readonly dequeue?: DequeueService;
}

/**
 * `POST /api/pane/:id/dequeue` on a pane with a screen (ADR 0122, the 2026-11-22 addendum): `{ requestId }`
 * in, one receipt out (`taken` with the texts, `in_box`, `too_late`, `unknown`, or `refused` with a reason),
 * always a 200; a body that is no request id is a 400. `ask` is the pane's journal as `paneDequeueAsk`
 * found it; null refuses `no_key` with nothing pressed. The same request id answers the same receipt and
 * presses once. One audit line per tap: request id, outcome, reason and how many texts came back, and
 * never a text.
 */
export async function dequeueRoute(
  rt: DequeueRouteRuntime,
  paneId: string,
  body: JsonValue | undefined,
  ask: DequeueAsk | null,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly session: string; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (rt.dequeue === undefined) return text("dequeue is not available on this session", 404);
  const requestId = asJsonRecord(body)?.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return text("bad body", 400);
  // The phone asking by itself for a lost answer: a receipt this bridge holds, never a new take-back.
  const replayOnly = asJsonRecord(body)?.replay === true;
  const harness = replySendOf(rt).harnessOf(paneId);
  // A missing pane answers the take-back's own receipt, so the phone can tell it from the bare 404 of a build with none.
  if (harness === null) return json({ requestId, outcome: "refused", reason: "pane_gone" }, context.acceptEncoding, 404);
  const answer = await rt.dequeue.handle(requestId, paneId, harness, ask ?? { keys: [], journal: async () => null, sendable: () => false }, replayOnly);
  if (answer.kind === "id_reused") return json({ requestId, outcome: "refused", reason: "request-id-reused" }, context.acceptEncoding, 409);
  const { receipt } = answer;
  // Named fields only: the texts never reach the audit line.
  const detail: AuditDetail = { requestId, outcome: receipt.outcome, replayed: answer.replayed, pressed: answer.pressed };
  if (receipt.reason !== undefined) detail.reason = receipt.reason;
  if (receipt.texts !== undefined) detail.count = receipt.texts.length;
  if (receipt.leftover === true) detail.leftover = true;
  context.audit.record({ action: "dequeue", paneId, session: context.session, device: context.device, detail });
  // A replay pressed nothing this time; a first tap that pressed makes the engine look again soon.
  if (answer.pressed && !answer.replayed) {
    rt.engine.noteInput();
    rt.engine.pokeNow();
  }
  return json(receipt, context.acceptEncoding);
}

/**
 * `POST /api/send` on a program session (M56 spec 14): the same request body and the same answer,
 * run by the structured driver. The program's pane must be one the engine lists. One audit line per
 * request, with the outcome and never the text.
 */
async function programSendRoute(
  rt: SendRouteRuntime,
  driver: ProgramDriver,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly redact: boolean; readonly acceptEncoding: string | null },
): Promise<Response> {
  const request = parseSendRequest(body);
  if (request === null) return text("bad send request", 400);
  const harness = replySendOf(rt).harnessOf(request.pane);
  if (harness === null) return text("no such conversation", 404);
  const { pane: paneId, ...sendRequest } = request;
  const answer = await driver.handle(sendRequest, { session: rt.name, paneId, harness });
  const receipt = answer.receipt;
  if (receipt !== undefined) {
    const detail: AuditDetail = { mode: sendRequest.mode, outcome: receipt.outcome, textLength: receipt.textLength, probed: false };
    if (receipt.reason !== undefined) detail.reason = receipt.reason;
    if (receipt.acknowledged !== undefined) detail.acknowledged = receipt.acknowledged;
    context.audit.record({ action: "send", paneId, session: rt.name, device: context.device, detail });
    // The program took the text: read the layout again soon, so the phone sees the turn move.
    if (receipt.acknowledged !== undefined && answer.replayed !== true) rt.engine.pokeNow();
  }
  const out = context.redact ? maskedAnswer(answer) : answer;
  return json(out, context.acceptEncoding);
}

/**
 * `GET /api/send/receipts?pane=<id>` once the read gate passed and the session resolved: the last ten
 * settled requests for the pane, newest first. With the protocol off the route is not there; a call
 * with no pane is a 400. A program session lists its own driver's receipts.
 */
/** What a walky talky route answers on a bridge built without the service. */
export const WALKY_OFF_TEXT = "walky talky is not running on this bridge";
/** What `GET /api/walky/who` answers with `?host=`: the lead's own `who` already lists every member. */
export const WALKY_LOCAL_TEXT = "walky talky reads this machine's panes only for now; ask the machine itself";

/** What the lead answers for a pane's list on a member that predates walky talky (§21). */
export const WALKY_OLDER_MEMBER_TEXT = "that machine runs a Collie older than walky talky and keeps no messages";

/**
 * The lead's own answer for a member pane's walky list, or null to forward the read. A member whose
 * reported version is below walky talky's floor (`olderThanWalky`, the rule the message route uses)
 * keeps no list, so it gets a 404 with no dial. The phone reads any refusal as a list it could not read:
 * no card and no "no log record" mark. A member that reported no version is asked, and its own 404 is
 * the same answer.
 */
export function walkyOlderMemberAnswer(memberVersion: string | null, ownVersion: string): Response | null {
  return olderThanWalky(memberVersion, ownVersion, compareSemver) ? text(WALKY_OLDER_MEMBER_TEXT, 404) : null;
}

/** What a hill route answers on a bridge built without it (M96). */
export const HILL_OFF_TEXT = "the hill is not running on this bridge";
/** What a hill route answers with `?host=`: the hill is not merged across the crew yet. */
/** `?h=<member>` on the tricks switch route: the switch is this machine's, set on the member itself. */
export const TRICKS_SWITCH_LOCAL_TEXT = "the tricks switch is this machine's only; set it on the machine itself";
/** What the remove route says for a `?h=<member>`: a trick is removed on the machine that holds it. */
export const TRICKS_REMOVE_LOCAL_TEXT = "a trick is removed on the machine that holds it; open that machine's Collie";
export const HILL_LOCAL_TEXT = "the hill reads this machine only for now; ask the machine itself";
/** What the answer route says of a `rid` already used for another answer. */
export const HILL_RID_REUSED = "request-id-reused: this rid already answered with another choice";
/** What the answer route says when the first receipt could not be written: nothing closed, nothing typed. */
export const HILL_UNSAVED_TEXT = "the answer could not be recorded on this machine, so nothing was sent";

/** The snapshot with the hill's revision (M96) when there is one. Absent, the body is unchanged, byte for byte. */
export function withHillRev(body: SnapshotResponse, rev: number | undefined): SnapshotResponse {
  return rev === undefined ? body : { ...body, hillRev: rev };
}

/** What an agent view route answers on a bridge built without them. */
export const VIEW_OFF_TEXT = "agent views are not running on this bridge";
/** What an agent view route answers with `?host=`: views are not merged across the crew. */
export const VIEW_LOCAL_TEXT = "agent views read this machine only; ask the machine itself";
/** What the switch answers for a body of another shape. */
export const VIEW_BAD_SWITCH = 'the body is { "trick": "<trick id>", "session": "<walky address>", "on": true | false }';
/** What a view's switch or send answers a caller that is not a paired device with its own token. */
export const VIEW_PAIRED_ONLY = "an agent view is switched and sent from a paired device only";

/**
 * The second gate of an agent view's switch and send (SECURITY rule 3): beyond the write gate, the
 * request must carry a paired device's own token. The host's local credential, a device known only by a
 * proxy header, and a bridge with no pairing at all are refused 403. Null when the request may go on.
 */
export function viewWriteGate(req: Request, pairing: PairingGate | undefined): Response | null {
  return pairedLabel(req, pairing) === null ? text(VIEW_PAIRED_ONLY, 403) : null;
}

/** The snapshot with the agent views' revision when there is one. Absent, the body is unchanged, byte for byte. */
export function withTrickViewsRev(body: SnapshotResponse, rev: number | undefined): SnapshotResponse {
  return rev === undefined ? body : { ...body, trickViewsRev: rev };
}

/**
 * `GET /api/trick-views?since=<rev>`: every view this bridge holds, keyed by (trick, session), with its
 * switch, head, tail and screen. With `since` equal to the revision, `{ rev, unchanged: true, views: [] }`;
 * with an older one, only the views that moved after it and the keys of every view held. The tricks are
 * scanned first (inside their usual cadence), so a trick switched off reads off here at once.
 * `session=<address>`, given once per session (at most {@link VIEW_LIST_SESSIONS_MAX}), narrows the answer
 * and its keys to the sessions the phone shows; none given is every session, as before.
 */
export async function trickViewsListRoute(views: AgentViewService | undefined, since: string | null, acceptEncoding: string | null, sessions: readonly string[] = []): Promise<Response> {
  if (views === undefined) return text(VIEW_OFF_TEXT, 404);
  if (sessions.length > VIEW_LIST_SESSIONS_MAX || sessions.some((session) => session === "" || session.length > VIEW_SESSION_MAX)) return text(VIEW_BAD_SESSIONS, 400);
  await views.settle();
  const at = since === null || !/^\d{1,16}$/u.test(since) ? null : Number(since);
  return json(views.answer(at, sessions.length === 0 ? null : sessions), acceptEncoding);
}

/** The most `session` names one read of the views may carry. */
export const VIEW_LIST_SESSIONS_MAX = 16;
/** What the read answers for a session list it does not take. */
export const VIEW_BAD_SESSIONS = `give at most ${String(VIEW_LIST_SESSIONS_MAX)} session addresses, each 1 to ${String(VIEW_SESSION_MAX)} characters`;

/**
 * `POST /api/trick-views/switch`: the person turns one session's view of one trick on or off. 200 with the
 * view as served, 400 for a body of another shape or on a crew member, 404 for an address that names no
 * live agent session here, 409 when the trick does not pass the gate, 503 when the state could not be
 * written. The gates' own 401 and 403 come before this. One audit line.
 */
export async function trickViewsSwitchRoute(views: AgentViewService | undefined, body: JsonValue | undefined, context: { readonly device: string | null; readonly acceptEncoding: string | null }): Promise<Response> {
  if (views === undefined) return text(VIEW_OFF_TEXT, 404);
  const read = readTrickViewSwitchBody(body);
  if (read === null) return text(VIEW_BAD_SWITCH, 400);
  const answer = await views.switch(read, context.device);
  if (!answer.ok) return json({ error: answer.error, code: answer.code, view: true }, context.acceptEncoding, answer.status);
  return json(answer.session, context.acceptEncoding);
}

/**
 * `GET /api/trick-views/media/<set id>/<media id>`: the bytes of one picture of a view's screen, with the
 * type the bridge read off them when it kept the file and the hill's image headers (`no-store`, a
 * sandboxed CSP, `nosniff`). Each id is checked against its pattern before the service is asked, and the
 * service builds a path only for a pair a held screen names, of a view that is on, passes its gate and is
 * not stale. Every miss is the same 404.
 */
export function trickViewsMediaRoute(views: AgentViewService | undefined, set: string, mediaId: string): Response {
  if (views === undefined) return text(VIEW_OFF_TEXT, 404);
  if (!VIEW_SET_RE.test(set) || !VIEW_MEDIA_ID_RE.test(mediaId)) return text(HILL_MEDIA_MISSING, 404);
  const file = views.mediaFile(set, mediaId);
  if (file === null) return text(HILL_MEDIA_MISSING, 404);
  return secure(new Response(file.bytes, { headers: { "content-type": file.mime, ...HILL_MEDIA_HEADERS } }));
}

/**
 * The snapshot with what the phone needs of the hill. On: its revision, as {@link withHillRev}. Off (the
 * Hill's switch): no revision, so the phone empties its list and the bar loses the Hill item, and
 * `hillOff: true`, so the Hill's route and Settings say it is off. With the Hill on the body carries no
 * `hillOff` key at all, so an install that never switched it keeps its bytes.
 *
 * Off, while the store holds a card of Collie's own about a trick (spec 14), the body also carries
 * `trickCardsRev`: the phone reads `GET /api/hill`, which then serves only those cards, for Settings,
 * Tricks, the Dashboard's line and the card's own page. Still no `hillRev`, so still no Hill item.
 */
export function withHill(body: SnapshotResponse, hill: Pick<HillService, "isOn" | "rev" | "trickCardsRev"> | undefined): SnapshotResponse {
  if (hill === undefined) return body;
  if (!hill.isOn()) {
    const cards = hill.trickCardsRev();
    return cards === undefined ? { ...body, hillOff: true } : { ...body, hillOff: true, trickCardsRev: cards };
  }
  return withHillRev(body, hill.rev());
}

/**
 * `GET` and `POST /api/tricks/switch`: the switch for tricks as a whole (bridge/tricks/feature-switch.ts).
 * `GET` (`write` null) answers `{ on }`. `POST` takes `{ "on": boolean }` and nothing else and answers `{ on }`
 * as the switch now reads; 400 for another body, 409 on a Windows bridge (the gate stays first), 503 when the
 * file could not be written, 404 with no tricks runner.
 */
export function tricksFeatureRoute(
  tricks: Pick<TricksSurface, "switchedOn" | "switchTo" | "gateLine"> | undefined,
  write: { readonly body: JsonValue | undefined } | null,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (tricks === undefined) return text("not found", 404);
  if (write === null) return json({ on: tricks.switchedOn() }, context.acceptEncoding);
  const doc = asJsonObject(write.body);
  const on = asJsonBoolean(doc?.on);
  if (doc === undefined || on === undefined || Object.keys(doc).length !== 1) return text('bad request: the body is { "on": true } or { "on": false }', 400);
  const gate = tricks.gateLine();
  if (gate !== null) return text(gate, 409);
  const now = tricks.switchTo(on, context.device);
  if (now === null) return text("the tricks switch could not be saved on this machine; nothing changed", 503);
  return json({ on: now }, context.acceptEncoding);
}

/** What the answer route says while the Hill is switched off: nothing was typed, and the decision stays open. */
export const HILL_SWITCHED_OFF_TEXT = "Asks is off on this Collie, so nothing was sent";

/**
 * `GET` and `POST /api/hill/switch`: the Hill's switch. `GET` (`write` null) answers `{ on }`. `POST`
 * takes `{ "on": boolean }` and nothing else, and answers `{ on }` as the switch now reads; 400 for
 * another body, 503 when the switch file could not be written.
 */
export function hillSwitchRoute(
  hill: Pick<HillService, "isOn" | "switchTo"> | undefined,
  write: { readonly body: JsonValue | undefined } | null,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  if (write === null) return json({ on: hill.isOn() }, context.acceptEncoding);
  const doc = asJsonObject(write.body);
  const on = asJsonBoolean(doc?.on);
  if (doc === undefined || on === undefined || Object.keys(doc).length !== 1) return text("bad request: the body is { \"on\": true } or { \"on\": false }", 400);
  const now = hill.switchTo(on, context.device);
  if (now === null) return text("the switch of Asks could not be saved on this machine; nothing changed", 503);
  return json({ on: now }, context.acceptEncoding);
}

/**
 * `GET /api/hill?since=<rev>` (M96): every open decision and the newest closed ones. With `since` equal
 * to the revision, only `{ rev, unchanged: true }`.
 */
export function hillListRoute(hill: HillService | undefined, since: string | null, acceptEncoding: string | null): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const list = hill.list();
  if (since !== null && since === String(list.rev)) return json({ rev: list.rev, unchanged: true }, acceptEncoding);
  // The crew state rides along (1.29.0); a change of it moves the revision, so `unchanged` stays true to it.
  // Not from a member or a deposed lead: its own file is not the crew's state (C-N4).
  const crewState = hill.servedCrewState();
  return json(crewState === null ? list : { ...list, crewState }, acceptEncoding);
}

/**
 * `GET` and `POST /api/hill/state` (1.29.0): the crew state. `GET` (`write` null) answers the state
 * `{ state, at, by, told }`. `POST` takes `{ "state": "here" | "quiet" | "away" }` and nothing else and
 * answers the state as it reads now; 400 for another body, 409 on a machine that is not the crew's lead,
 * 503 when the file could not be written. The audit line `hill.state` names the device and the value.
 */
export function hillStateRoute(
  hill: Pick<HillService, "servedCrewState" | "setCrewState"> | undefined,
  write: { readonly body: JsonValue | undefined } | null,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  if (write === null) {
    // A member or a deposed lead answers as its POST does (C-N4): the state lives on the lead.
    const served = hill.servedCrewState();
    return served === null ? text(HILL_STATE_ON_LEAD, 409) : json(served, context.acceptEncoding);
  }
  const doc = asJsonObject(write.body);
  const state = doc?.state;
  if (doc === undefined || !isHillCrewState(state) || Object.keys(doc).length !== 1) return text('bad request: the body is { "state": "here" }, "quiet" or "away"', 400);
  const set = hill.setCrewState(state, context.device ?? "phone", context.device);
  if (!set.ok) return text(set.error, set.notLead ? 409 : 503);
  return json(set.crewState, context.acceptEncoding);
}

/**
 * `POST /api/hill/state/tell` (1.29.0): "Tell all sessions now". The body is `{ "at": <ms> }`, the
 * change of the crew state the phone showed. 200 `{ told }`, how many sessions walky typed the line into,
 * once the sends settled (up to HILL_SEND_WAIT_MS); 409 with the
 * words when the state moved, was told already, is `here`, or the Hill or WalkyTalky is off.
 */
export async function hillTellRoute(
  hill: Pick<HillService, "tellAll"> | undefined,
  body: JsonValue | undefined,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const doc = asJsonObject(body);
  const at = asJsonNumber(doc?.at);
  if (doc === undefined || at === undefined || !Number.isSafeInteger(at) || Object.keys(doc).length !== 1) return text('bad request: the body is { "at": <the time the crew state was set> }', 400);
  const told = await hill.tellAll(at, context.device ?? "phone", context.device);
  if (!told.ok) return text(told.error, 409);
  return json({ told: told.told }, context.acceptEncoding);
}

/**
 * `POST /api/hill/answer` (M96): one answer from the phone, by the receipt rules of the hill. 200 for
 * every receipt the bridge wrote, 400 for a body of another shape, 409 for a `rid` used for another
 * answer, 503 when the first receipt could not be written. The gates' own 401 and 403 come before this.
 */
export async function hillAnswerRoute(
  hill: HillService | undefined,
  body: JsonValue | undefined,
  context: { readonly device: string | null; readonly deviceId?: string | null; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const read = readAnswerRequest(body);
  if (!read.ok) return text(read.error, 400);
  const outcome = await hill.answer(read.request, read.id, context.device ?? "phone", context.deviceId ?? null);
  switch (outcome.kind) {
    case "receipt":
      return json(outcome.receipt, context.acceptEncoding);
    case "reused":
      return text(HILL_RID_REUSED, 409);
    case "unsaved":
      return text(HILL_UNSAVED_TEXT, 503);
    case "off":
      return text(HILL_SWITCHED_OFF_TEXT, 409);
    case "tricks-off":
      return text(TRICKS_OFF_LINE, 409);
  }
}

/**
 * `POST /api/hill/answers` (Asks, 2026-11-22): one Send, `{ rid, answers: [{ id, intent, text? }] }`, 1 to 5
 * answers to open asks of one session, typed as ONE operator message (service.ts `answerAsks`). 200 with
 * the result (an item per ask: answered, or gone with the reason), also for a repeat of the `rid`. 400 for
 * a body of another shape; 409 with a JSON refusal (`too_long` with `over`, `mixed_sessions`,
 * `not_an_ask`, `bad_answer`, `not_answering`, `not_typed`, `rid_reused`), when nothing was closed or
 * typed; 503 when a receipt could not be written. The gates' own 401 and 403 come before this.
 */
export async function hillAnswersRoute(
  hill: Pick<HillService, "answerAsks"> | undefined,
  body: JsonValue | undefined,
  context: { readonly device: string | null; readonly deviceId?: string | null; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const read = readAnswersRequest(body);
  if (!read.ok) return text(read.error, 400);
  const outcome = await hill.answerAsks(read.request, context.device ?? "phone", context.deviceId ?? null);
  switch (outcome.kind) {
    case "done":
      return json(outcome.result, context.acceptEncoding);
    case "refused":
      return json(outcome.refusal, context.acceptEncoding, 409);
    case "unsaved":
      return text(HILL_UNSAVED_TEXT, 503);
    case "off":
      return text(HILL_SWITCHED_OFF_TEXT, 409);
    case "denied":
      return text(outcome.error, 409);
  }
}

/** What the clear route says when the write failed: nothing was removed. */
export const HILL_CLEAR_UNSAVED_TEXT = "Asks could not be saved on this machine; nothing was cleared";
/** The most ids one clear names. */
export const HILL_CLEAR_IDS_MAX = 200;

/**
 * `POST /api/hill/clear/spoken` (1.29.0): `{}` or `{ "ids": [...] }` in (the cards the phone showed, C-N5),
 * `{ cleared }` out. Withdraws and clears every open
 * Decision the person answered in its session (`spokeAfter`); nothing is typed into any session. 409 on a
 * member or a deposed lead, 503 when the Hill could not be saved.
 */
export function hillSpokenClearRoute(
  hill: Pick<HillService, "clearSpoken"> | undefined,
  body: JsonValue | undefined,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const ids = readClearIds(body);
  if (ids === undefined) return text(HILL_CLEAR_BAD_BODY, 400);
  const answer = hill.clearSpoken(context.device, ids);
  if (!answer.ok) return text(answer.error, answer.notLead ? 409 : 503);
  return json({ cleared: answer.cleared }, context.acceptEncoding);
}

const HILL_CLEAR_BAD_BODY = 'bad request: the body is {} or { "ids": ["ak_..."] }';

/** A Clear's body: `{}` (null, every one) or `{ "ids": [...] }`; undefined for any other shape. */
function readClearIds(body: JsonValue | undefined): string[] | null | undefined {
  const doc = asJsonObject(body);
  if (doc === undefined || Object.keys(doc).some((key) => key !== "ids")) return undefined;
  if (doc.ids === undefined) return null;
  const raw = doc.ids;
  if (!Array.isArray(raw) || raw.length > HILL_CLEAR_IDS_MAX) return undefined;
  const ids: string[] = [];
  for (const entry of raw) {
    const id = asJsonString(entry);
    if (id === undefined || !HILL_ID_RE.test(id)) return undefined;
    ids.push(id);
  }
  return ids;
}

/**
 * `POST /api/hill/clear`: remove closed decisions. The body is `{}` (every closed decision) or
 * `{ "ids": ["ak_..."] }` (those, when closed). 200 `{ cleared, skipped }`: `cleared` is how many went,
 * `skipped` the ids left alone, `open` for an open decision and `missing` for one this bridge does not
 * hold. 400 for another body, 503 when the write failed. Works with the Hill off.
 */
export function hillClearRoute(
  hill: Pick<HillService, "clear"> | undefined,
  body: JsonValue | undefined,
  context: { readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  const ids = readClearIds(body);
  if (ids === undefined) return text(HILL_CLEAR_BAD_BODY, 400);
  const answer = hill.clear(ids, context.device);
  if (answer === null) return text(HILL_CLEAR_UNSAVED_TEXT, 503);
  return json({ cleared: answer.cleared.length, skipped: answer.skipped }, context.acceptEncoding);
}

/**
 * The headers an image of the hill carries beside {@link secure}'s `nosniff` (M96). The Files view's
 * picture headers, for the same reasons: `no-store` because the browser's cache outlives a pairing
 * (`blobRoute`), a CSP that drops the answer into an opaque origin with nothing allowed in case the
 * bytes are ever opened as a page, and `inline`.
 */
export const HILL_MEDIA_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "content-disposition": "inline",
} as const;

/** What the image route answers for any id it does not hold, well formed or not. */
export const HILL_MEDIA_MISSING = "no such image";

/**
 * The bytes of one project picture by version (ADR 0160), with the hill image's headers. Every miss is
 * the same 404: an off switch, a malformed version, a version this bridge does not hold, a picture
 * whose bytes changed since. Exported for the route test.
 */
export async function projectPictureRoute(version: string, source: ProjectPictureSource | undefined): Promise<Response> {
  const picture = source === undefined ? null : await source.bytesOf(version);
  if (picture === null) return text(HILL_MEDIA_MISSING, 404);
  // A fresh copy, so the body is a plain ArrayBuffer-backed view whatever the reader handed back.
  return secure(new Response(new Uint8Array(picture.bytes), { headers: { "content-type": picture.mime, ...HILL_MEDIA_HEADERS } }));
}

/**
 * A crew member's answer to a picture read, checked on the lead before the phone sees it (ADR 0160): at
 * most the picture cap read off the body, the picture's rules, the sha256 prefix equal to `version`, the
 * type from the bytes. The member's headers are dropped. Every other answer is the same 404 as a miss.
 * Exported for the route test.
 */
export async function forwardedPictureRoute(version: string, member: Response): Promise<Response> {
  // A member never compresses a picture (its bridge gzips text types only), so an answer that names an
  // encoding is not the member's picture.
  if (!member.ok || member.headers.get("content-encoding") !== null) {
    await member.body?.cancel().catch(() => undefined);
    return text(HILL_MEDIA_MISSING, 404);
  }
  const bytes = await readCappedBody(member, PROJECT_PICTURE_BYTES_MAX);
  const picture = bytes === null ? null : checkForwardedPicture(bytes, version);
  if (picture === null) return text(HILL_MEDIA_MISSING, 404);
  return secure(new Response(new Uint8Array(picture.bytes), { headers: { "content-type": picture.mime, ...HILL_MEDIA_HEADERS } }));
}

/**
 * `GET /api/hill/media/<decision id>/<media id>` (M96): the bytes of one image of a decision, with
 * the type the bridge read off them when it kept the file. Each id is checked against its pattern
 * before the service is asked, and the service builds a path only for a pair its store holds. Every
 * miss is the same 404.
 */
export function hillMediaRoute(hill: HillService | undefined, decisionId: string, mediaId: string): Response {
  if (hill === undefined) return text(HILL_OFF_TEXT, 404);
  if (!HILL_ID_RE.test(decisionId) || !HILL_MEDIA_ID_RE.test(mediaId)) return text(HILL_MEDIA_MISSING, 404);
  const file = hill.mediaFile(decisionId, mediaId);
  if (file === null) return text(HILL_MEDIA_MISSING, 404);
  return secure(new Response(file.bytes, { headers: { "content-type": file.mime, ...HILL_MEDIA_HEADERS } }));
}

/** `POST /api/walky`: one message from the phone, as an operator, under the device's label. */
export async function walkyPostRoute(
  walky: WalkyService | undefined,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  const input = parsePhoneSend(body);
  if ("error" in input) return text(input.error, 400);
  const answer = await walky.send(input, { kind: "operator", label: context.device ?? "phone" });
  context.audit.record({ action: "walky.send", device: context.device, detail: { to: input.to, textLength: input.body.length } });
  if (!answer.ok) return text(answer.error, 400);
  // One pane answers one receipt; a fan-out (`all`, `<member>/all`) answers one per pane.
  if (parseAddress(input.to)?.kind === "pane" && answer.receipts.length === 1) return json({ receipt: answer.receipts[0] }, context.acceptEncoding);
  return json({ receipts: answer.receipts }, context.acceptEncoding);
}

/**
 * `POST /api/walky/off` (M89 spec 04): the operator turns one session's walky talky off or on from the
 * phone, `{ pane, off }`. The pane is this bridge's own, in the session the request resolved to. Answers
 * `{ off }`, the value now held; one audit line, `walky.off`, as the CLI's own switch writes none.
 */
export function walkyOffRoute(
  walky: WalkyService | undefined,
  session: string,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  const row = asJsonRecord(body);
  const paneId = row?.pane;
  const off = row?.off;
  if (typeof paneId !== "string" || !isPaneId(paneId) || typeof off !== "boolean") return text("bad body", 400);
  const pane = walky.paneAt(session, paneId);
  if (pane === null) return text("no such pane", 404);
  if (!pane.agent) return text("not an agent pane", 400);
  const now = walky.setOff(pane, off, "operator");
  context.audit.record({ action: "walky.off", device: context.device, session, paneId, detail: { off: now } });
  return json({ off: now }, context.acceptEncoding);
}

/**
 * `GET /api/walky/who`: every reachable target, the shell panes a broadcast skips, and how many
 * messages this machine refused per reason (no bodies). `skipped` and `refusals` are additive: an
 * older bridge leaves them out.
 */
export function walkyWhoRoute(walky: WalkyService | undefined, acceptEncoding: string | null): Response {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  return json({ targets: walky.who(), skipped: walky.skipped(), refusals: walky.refusals() }, acceptEncoding);
}

/** The most messages one pane list answers, and the default. */
export const WALKY_LIST_MAX = 200;
const WALKY_LIST_DEFAULT = 50;

/** What the drop route answers on a crew member: the lead's phone forwards no take-back. */
export const WALKY_DROP_LOCAL_TEXT = "a message held on a crew member is dropped on that machine";
export const WALKY_DELIVER_LOCAL_TEXT = "a message held on a crew member is delivered on that machine";

/**
 * What a person reads when Deliver now did not deliver (spec 05). The phone puts a 409 line after "Not delivered.
 * The message still waits and your text is unchanged." `not held` is a 410 and the phone prints its own line, for
 * the message no longer waits and "still waits" would be untrue. `may have arrived` is the one end that is no
 * refusal and no delivery: it answers 200 like a delivery, and the row says the rest.
 */
export const DELIVER_NOW_WORDS = {
  busy: "The agent is busy. Try again when its turn ends.",
  "not linked": "This session is not linked now.",
  "not taken": "The session did not take it.",
  "not held": "It no longer waits for your text.",
  elsewhere: "It waits on another machine.",
} as const satisfies Record<Exclude<DeliverNow["result"], "delivered" | "repeat" | "may have arrived">, string>;

/**
 * `POST /api/pane/<pane>/walky/<id>/deliver` (M99 spec 05, decision of 2026-11-13): the pane's owner hands
 * one message held for their draft to the agent by data; the draft stays in the box. 200 with the result
 * and the newest receipt when it went (`delivered`, `repeat`) or may have (`may have arrived`); 409 with
 * the reason in words when it still waits (`busy`, `not linked`, `not taken`, `elsewhere`); 410 when it
 * waits no more (`not held`: it went in by itself, or was dropped, cancelled or expired a moment before the
 * tap); 404 for a pane or message this bridge does not have. One audit line, never the body and never the draft.
 */
export async function walkyDeliverRoute(
  walky: WalkyService | undefined,
  session: string,
  paneId: string,
  id: string,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Promise<Response> {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  if (!isPaneId(paneId)) return text("bad pane", 400);
  if (!isWalkyId(id)) return text("bad message id", 400);
  const instance = walky.instanceOf(session, paneId);
  if (instance === null) return text("no such pane", 404);
  const answer = await walky.deliverNow(id, { session, paneId, instance });
  context.audit.record({ action: "walky.deliverNow", paneId, session, device: context.device, detail: { id, result: answer.ok ? `${answer.result.target}: ${answer.result.result}` : answer.error } });
  if (!answer.ok) return text(answer.error, 404);
  const { result } = answer.result;
  if (result === "delivered" || result === "repeat" || result === "may have arrived") return json({ result: answer.result }, context.acceptEncoding);
  return text(DELIVER_NOW_WORDS[result], result === "not held" ? 410 : 409);
}

/** A take-back's answer as the phone reads it: `{ results }` (200), or the reason in a 404 or 403. */
function walkyTakeBackResponse(answer: TakeBackAnswer, acceptEncoding: string | null): Response {
  if (!answer.ok) return text(answer.error, answer.error === NOT_THE_SENDER ? 403 : 404);
  return json({ results: answer.results }, acceptEncoding);
}

/**
 * `POST /api/walky/<id>/cancel` (M62 spec 03): the sender takes a held message back. From the phone the
 * sender is the operator, so only an operator message is the device's to cancel; an agent's message is
 * cancelled from its own pane (`collie walky cancel`), and the route answers 403 for it. One audit
 * line per request, with the id and each target's result, never the body.
 */
export function walkyCancelRoute(walky: WalkyService | undefined, id: string, context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null }): Response {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  if (!isWalkyId(id)) return text("bad message id", 400);
  const answer = walky.cancel(id, { kind: "operator" });
  context.audit.record({ action: "walky.cancel", device: context.device, detail: { id, results: answer.ok ? answer.results.map((result) => `${result.target}: ${result.result}`) : answer.error } });
  return walkyTakeBackResponse(answer, context.acceptEncoding);
}

/**
 * `POST /api/pane/<pane>/walky/<id>/drop` (M62 spec 03): the pane's owner drops a message held for the
 * pane's current instance. A pane this bridge does not have is a 404; a message not held for it is a
 * 404 that says so. One audit line, never the body.
 */
export function walkyDropRoute(
  walky: WalkyService | undefined,
  session: string,
  paneId: string,
  id: string,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  if (!isPaneId(paneId)) return text("bad pane", 400);
  if (!isWalkyId(id)) return text("bad message id", 400);
  const instance = walky.instanceOf(session, paneId);
  if (instance === null) return text("no such pane", 404);
  const answer = walky.drop(id, { session, paneId, instance });
  context.audit.record({ action: "walky.drop", paneId, session, device: context.device, detail: { id, results: answer.ok ? answer.results.map((result) => `${result.target}: ${result.result}`) : answer.error } });
  return walkyTakeBackResponse(answer, context.acceptEncoding);
}

/**
 * `GET /api/pane/:id/walky?limit=50`: the messages that reached the pane's current instance and the
 * ones it sent, newest first. A pane id no pane holds now lists nothing: a new session that takes the
 * id starts empty.
 */
export function walkyPaneRoute(
  walky: WalkyService | undefined,
  session: string,
  paneId: string,
  limitRaw: string | null,
  acceptEncoding: string | null,
  context?: { readonly audit: AuditLog; readonly device: string | null },
): Response {
  if (walky === undefined) return text(WALKY_OFF_TEXT, 404);
  if (!isPaneId(paneId)) return text("bad pane", 400);
  const limit = limitRaw === null ? WALKY_LIST_DEFAULT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > WALKY_LIST_MAX) return text("bad limit", 400);
  const instance = walky.instanceOf(session, paneId);
  const messages = instance === null ? [] : walky.paneList(session, paneId, instance, limit);
  // A row a sibling instance on this machine recorded (bridge/walky/siblings.ts): one line for the
  // answer that first merged it, never one per row, and never the body.
  const fresh = context === undefined ? [] : walky.newSiblingRows(session, paneId, messages);
  if (context !== undefined && fresh.length > 0) {
    const recordedBy = [...new Set(fresh.map((entry) => entry.recordedBy))].join(",");
    context.audit.record({ action: "walky.list.sibling", paneId, session, device: context.device, detail: { merged: fresh.length, recordedBy } });
  }
  return json({ messages }, acceptEncoding);
}

export function sendReceiptsRoute(rt: Pick<SendRouteRuntime, "send" | "driver"> & { readonly name?: string }, pane: string | null, acceptEncoding: string | null): Response {
  if (rt.send === undefined && rt.driver === undefined) return text(SEND_OFF_TEXT, 404);
  if (pane === null || pane.length === 0 || pane.length > 256) return text("bad pane", 400);
  const receipts = rt.driver !== undefined ? rt.driver.recent(pane, 10, rt.name) : (rt.send?.recent(pane, 10) ?? []);
  const answer: SendReceiptsAnswer = { receipts };
  return json(answer, acceptEncoding);
}

/** What `reportContextRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface ReportRouteRuntime extends Pick<SendRouteRuntime, "send" | "engine"> {
  /** The session's name, which keys the kept shapes. */
  readonly name?: string;
  readonly herdr: Pick<MuxAdapter, "controlTurn" | "readGrid" | "mux">;
  /** The session's Surface shadow, for the pane's cached binary version. Absent with the shadow off and on a program session. */
  readonly surface?: Pick<SurfaceShadow, "cachedVersion">;
}

/** What `reportContextRoute` takes of this machine: its version, its release line and its send rows. */
export interface ReportMachine {
  readonly collie: string;
  readonly line: ReleaseLine | null;
  /** `HOST.platform` and `process.arch`, read at the edge. */
  readonly os: string;
  readonly arch: string;
  /**
   * The doctor's sends section over this bridge's state dir (M71 spec 05), read when the route is
   * called, never on a poll. index.ts wires it to `sendsReportRows` (cli/send-findings.ts); undefined
   * with the Send Protocol off, and the answer then carries no `doctor` field.
   */
  readonly sendHealth?: () => readonly DoctorRowSource[];
}

/** The report's doctor rows, or undefined when there is no reader or it threw: the route never fails for them. */
function reportDoctor(machine: ReportMachine, harness: string | null): readonly ReportDoctorRow[] | undefined {
  if (machine.sendHealth === undefined) return undefined;
  try {
    return reportDoctorRows(machine.sendHealth(), harness);
  } catch {
    return undefined;
  }
}

/** What the report route takes for a shape: the request ids of the listed sends (`request=`, repeated). */
export interface ReportSilhouetteAsk {
  readonly requests: readonly string[];
}

/** The most request ids a shape ask may name: the sends a report lists. */
export const REPORT_SILHOUETTE_REQUESTS_MAX = 10;

/**
 * The shape for a report (ADR 0123 amendment 2026-11-25): the one Collie kept at the refusal of a listed
 * send, else the screen now. Built and blanked in the bridge (bridge/report-shape.ts); the answer holds the
 * packed variants, their blanked rows and the reader's codes, never a raw row. A failure answers a fixed
 * text and logs a fixed line: no text of the screen in either.
 */
async function reportSilhouetteOf(rt: ReportRouteRuntime, ask: ReportSilhouetteAsk, pane: string, harness: string): Promise<ReportSilhouette | Response> {
  try {
    const kept = rt.name === undefined ? null : (rt.send?.reportSilhouette(rt.name, pane, ask.requests) ?? null);
    if (kept !== null) return kept;
    if (rt.send !== undefined) {
      const now = await rt.send.silhouetteNow(pane, harness);
      return now ?? text(`${rt.herdr.mux} read failed`, 502);
    }
    const read = await rt.herdr.readGrid(pane, { scope: "viewport", lines: SEND_READ_LINES, styling: "preserve" });
    if (!read.ok) return text(`${rt.herdr.mux} read failed`, 502);
    const rows = splitLines(parseAnsi(read.value.text));
    return silhouetteAnswer(rows, { unstyled: read.value.unstyled === true, partial: read.value.partial === true, frame: null, cues: [], strength: "none", sign: null, profile: null }, "report");
  } catch {
    console.warn("[report] the shape could not be built");
    return text("the shape could not be built", 500);
  }
}

/**
 * `GET /api/report/context?pane=<id>[&screen=1]` once the paired-device read gate passed and the
 * session resolved (ADR 0123): the setup block of a Report a problem sheet, and with `screen=1` the
 * pane's last rows, always masked (bridge/report.ts). A read: it changes nothing, writes no audit line
 * and stores nothing. A pane this session does not show is a 404; a screen asked of a pane with none
 * (a program session) is a 400. With no pane it answers the machine's half alone.
 */
export async function reportContextRoute(
  rt: ReportRouteRuntime,
  pane: string | null,
  wantScreen: boolean,
  machine: ReportMachine,
  acceptEncoding: string | null,
  wantSilhouette?: ReportSilhouetteAsk,
): Promise<Response> {
  if (pane !== null && (pane.length === 0 || pane.length > 256)) return text("bad pane", 400);
  const harness = pane === null ? null : replySendOf(rt).harnessOf(pane);
  if (pane !== null && harness === null) return text("no such pane", 404);
  const screenable = pane !== null && rawInputRefusal(rt.herdr) === null;
  const doctor = reportDoctor(machine, harness);
  // The version cache only: a report never starts a binary read.
  const harnessVersion = harness === null || harness === "" ? null : (pane === null ? null : (rt.surface?.cachedVersion(pane, harness) ?? null));
  const facts: ReportContext = { collie: machine.collie, line: machine.line, os: machine.os, arch: machine.arch, mux: rt.herdr.mux, harness, harnessVersion, screenable };
  const context: ReportContext = doctor === undefined ? facts : { ...facts, doctor };
  if (wantSilhouette !== undefined) {
    if (pane === null || !screenable || harness === null) return text("this pane has no screen to include", 400);
    if (wantSilhouette.requests.length > REPORT_SILHOUETTE_REQUESTS_MAX || wantSilhouette.requests.some((id) => !REQUEST_ID.test(id))) return text("bad request id", 400);
    const silhouette = await reportSilhouetteOf(rt, wantSilhouette, pane, harness);
    if (silhouette instanceof Response) return silhouette;
    return json({ ...context, silhouette } satisfies ReportContext, acceptEncoding);
  }
  if (!wantScreen) return json(context, acceptEncoding);
  if (pane === null || !screenable) return text("this pane has no screen to include", 400);
  // The mirror's own read shape (`readPane`): `recent` with styling kept, which leaves the operator's
  // screen where it is. The escapes are stripped here and the rows masked in `reportScreen`.
  const read = await rt.herdr.readGrid(pane, { scope: "recent", lines: REPORT_SCREEN_ROWS, styling: "preserve" });
  if (!read.ok) return text(`${rt.herdr.mux} read failed: ${read.detail}`, 502);
  return json({ ...context, screen: reportScreen(stripSgr(read.value.text)) } satisfies ReportContext, acceptEncoding);
}

/**
 * `POST /api/telemetry/trouble` once the write gate passed (M86 spec 05): one trouble signal from the
 * phone. A body that is not exactly `{ kind, harness, version, mux }` in their shapes, plus an optional
 * `screen` and `outline` hash on a dialog signal, an optional `stage` code on a send signal (ping v4,
 * `parseTroubleSignal`) and an optional `pane` (and `session`) that only say which local pane to ask whether it is linked, is a 400, plain text, because the phone never shows it. A good body is a 204 whether or not it was counted: with the
 * ping off for any reason, nothing is stored. Undefined telemetry answers 503, like the setting route.
 */
export function telemetryTroubleRoute(ping: Pick<Telemetry, "trouble"> | undefined, body: JsonValue | undefined): Response {
  if (!ping) return text("telemetry unavailable", 503);
  const parsed = parseTroubleBody(body);
  if (parsed === null) return text("telemetry.trouble_invalid", 400);
  ping.trouble(parsed.signal, parsed.where);
  return secure(new Response(null, { status: 204 }));
}

/**
 * `DELETE /api/send/<id>?pane=<id>` once the write gate passed and the session resolved (M56 spec 15):
 * the Cancel on a queued row. A held request ends `cancelled` (200), an ended row is dismissed (200), a
 * request going out now is refused `busy` (409), and a pane that holds no such request is a 404. One
 * audit line per cancel, never the text.
 */
export function heldCancelRoute(
  rt: Pick<SendRouteRuntime, "send" | "name">,
  requestId: string,
  pane: string | null,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (rt.send === undefined) return text(SEND_OFF_TEXT, 404);
  if (!REQUEST_ID.test(requestId)) return text("bad request id", 400);
  if (pane === null || pane.length === 0 || pane.length > 256) return text("bad pane", 400);
  const answer = rt.send.cancelHeld(rt.name, pane, requestId);
  if (answer === null) return text("no such held send on this pane", 404);
  const detail: AuditDetail = { outcome: answer.result };
  if (answer.reason !== undefined) detail.reason = answer.reason;
  context.audit.record({ action: "send-cancel", paneId: pane, session: rt.name, device: context.device, detail });
  return json(answer satisfies HeldCancelAnswer, context.acceptEncoding, answer.result === "refused" ? 409 : 200);
}

/**
 * `POST /api/pane/:id/arrived` once the write gate passed and the session resolved (M102 spec 01): the
 * person's "It arrived" on a send of this pane whose receipt ended `unknown`. The receipt takes `word:
 * "arrived"` beside its outcome. `{ word: "arrived" }` (200); a body with no good `requestId` is a 400; an
 * id of another pane or nobody's is a 404, the two never told apart; a receipt that did not end `unknown`,
 * or is already marked, is a 409. One audit line per answered request, with the result and never the text.
 */
export function arrivedRoute(
  rt: Pick<SendRouteRuntime, "send" | "name">,
  paneId: string,
  body: JsonValue | undefined,
  context: { readonly audit: AuditLog; readonly device: string | null; readonly acceptEncoding: string | null },
): Response {
  if (rt.send === undefined) return text(SEND_OFF_TEXT, 404);
  const requestId = asJsonRecord(body)?.requestId;
  if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) return text("bad body", 400);
  const result = rt.send.markArrived(rt.name, paneId, requestId);
  context.audit.record({ action: "send-arrived", paneId, session: rt.name, device: context.device, detail: { outcome: result } });
  if (result === "not_found") return text("no such send on this pane", 404);
  if (result === "not_unknown") return text("this send did not end unknown", 409);
  if (result === "already") return text("this send is already marked", 409);
  return json({ word: "arrived" }, context.acceptEncoding);
}

/** What `/api/ask/<id>` answers with the Send Protocol off: no ask is answerable, a 404 that says why. */
export const ASK_OFF_TEXT = "asks are answered with the send protocol, which is off (COLLIE_SEND_PROTOCOL=0)";

/** What `askRoute` reads of a session runtime: a {@link SessionRuntime} is one. */
export interface AskRouteRuntime extends SendRouteRuntime {
  readonly asks?: AskAnswerer;
}

/** A reply with its screen text masked like the mirror: the Surface's ask labels and the new ask's. */
function maskAskReply(reply: AskReply): AskReply {
  let masked: AskReply = reply;
  if (reply.surface !== undefined) masked = { ...masked, surface: maskSurface(reply.surface) };
  if (reply.ask !== undefined) masked = { ...masked, ask: { ...reply.ask, options: reply.ask.options.map((option) => ({ id: option.id, label: redactText(option.label) })) } };
  return masked;
}

/** What `POST /api/ask/<id>` writes beside its answer. */
export interface AskRouteContext {
  readonly audit: AuditLog;
  readonly device: string | null;
  readonly redact: boolean;
  readonly acceptEncoding: string | null;
  /**
   * An answer that reached the pane is a person turn in its session (agent views rule 6, review 9 R3):
   * a view's screen there, on a harness that reports no conversation, goes stale. A replay is no turn.
   */
  readonly personTurn?: (paneId: string) => void;
}

/**
 * `POST /api/ask/<id>` once the write gate passed and the session resolved (M56 spec 08). With the
 * Send Protocol off (no answerer on the runtime) the route is not there. Every outcome is a 200 with
 * the reply; a malformed body is a 400. One audit line per answer, with the option id, the keys by
 * name and the outcome, never a label.
 */
export async function askRoute(
  rt: AskRouteRuntime,
  askId: string,
  body: JsonValue | undefined,
  context: AskRouteContext,
): Promise<Response> {
  if (rt.driver !== undefined) return programAskRoute(rt, rt.driver, askId, body, context);
  // A refusal before the ask book leaves one record and names its code (M102 spec 14, I3).
  const refuse = (res: Response, reason: RefusalReason, paneId?: string): Response => routeRefusal(res, { action: "ask", reason, paneId: paneId ?? bodyPaneOf(body), session: rt.name, ...context });
  if (rt.asks === undefined) return refuse(text(ASK_OFF_TEXT, 404), "send_off");
  const parsed = parseAnswerBody(askId, body);
  if (parsed === null) return refuse(text("bad ask answer", 400), "bad_body");
  const refusal = rawInputRefusal(rt.herdr);
  if (refusal !== null) return refuse(json(refusal.body, context.acceptEncoding, refusal.status), "no_raw_input", parsed.pane);
  const harness = replySendOf(rt).harnessOf(parsed.pane);
  if (harness === null) return refuse(text("no such terminal pane", 404), "no_pane", parsed.pane);
  const { pane: paneId, ...answer } = parsed;
  const reply = await rt.asks.handle(answer, { session: rt.name, paneId, harness });
  const receipt = reply.receipt;
  if (receipt !== undefined) {
    const detail: AuditDetail = { askId, optionId: answer.optionId, outcome: receipt.outcome, keys: [...receipt.keys] };
    if (receipt.reason !== undefined) detail.reason = receipt.reason;
    // A replay is the stored receipt of an earlier answer: no key left this time.
    if (reply.replayed === true) detail.replayed = true;
    context.audit.record({ action: "ask", paneId, session: rt.name, device: context.device, detail });
    if (receipt.keys.length > 0 && reply.replayed !== true) {
      rt.engine.noteInput();
      rt.engine.pokeNow();
      context.personTurn?.(paneId);
    }
  }
  return json(context.redact ? maskAskReply(reply) : reply, context.acceptEncoding);
}

/**
 * `POST /api/ask/<id>` on a program session (M56 spec 14): the same Answer body and the same reply,
 * run by the structured driver. The answer goes to the program by its own ask id, and no key is sent.
 * One audit line per answer, with the option id and the outcome, never a label.
 */
async function programAskRoute(
  rt: AskRouteRuntime,
  driver: ProgramDriver,
  askId: string,
  body: JsonValue | undefined,
  context: AskRouteContext,
): Promise<Response> {
  const refuse = (res: Response, reason: RefusalReason, paneId?: string): Response => routeRefusal(res, { action: "ask", reason, paneId: paneId ?? bodyPaneOf(body), session: rt.name, ...context });
  const parsed = parseAnswerBody(askId, body);
  if (parsed === null) return refuse(text("bad ask answer", 400), "bad_body");
  const harness = replySendOf(rt).harnessOf(parsed.pane);
  if (harness === null) return refuse(text("no such conversation", 404), "no_pane", parsed.pane);
  const { pane: paneId, ...answer } = parsed;
  const reply = await driver.answer(answer, { session: rt.name, paneId, harness });
  const receipt = reply.receipt;
  if (receipt !== undefined) {
    const detail: AuditDetail = { askId, optionId: answer.optionId, outcome: receipt.outcome, keys: [], channel: "program" };
    if (receipt.reason !== undefined) detail.reason = receipt.reason;
    if (reply.replayed === true) detail.replayed = true;
    context.audit.record({ action: "ask", paneId, session: rt.name, device: context.device, detail });
    if (receipt.outcome === "sent" && reply.replayed !== true) {
      rt.engine.pokeNow();
      context.personTurn?.(paneId);
    }
  }
  return json(context.redact ? maskAskReply(reply) : reply, context.acceptEncoding);
}

function text(body: string, status: number): Response {
  return secure(new Response(body, { status }));
}

/**
 * The pane a send or ask body names, for the record of a refusal before the body parsed: a short id
 * string, never any other field of the body. Undefined when there is none.
 */
function bodyPaneOf(body: JsonValue | undefined): string | undefined {
  const pane = asJsonRecord(body)?.pane;
  return typeof pane === "string" && pane !== "" && pane.length <= 256 ? pane : undefined;
}

/**
 * A send or ask refusal before its protocol ran (M102 spec 14, I3): one audit line with the code and
 * no text, and the same code on the answer for the phone (`x-collie-reason`, `x-collie-by: bridge`).
 */
function routeRefusal(
  res: Response,
  at: { readonly action: "send" | "ask"; readonly reason: RefusalReason; readonly paneId: string | undefined; readonly session: string; readonly audit: AuditLog; readonly device: string | null },
): Response {
  recordRefusal(at.audit, { action: at.action, by: "bridge", outcome: "refused", reason: at.reason, paneId: at.paneId, session: at.session, device: at.device });
  return withRefusal(res, "bridge", at.reason);
}

/**
 * The pairing gate's 403: `device not paired` or `device expired`, the two texts the phone's own wipe
 * (web/src/lib/wipe.ts) keys on. One helper so the two stay the only bodies this refusal can have.
 *
 * It carries no `Clear-Site-Data` any more (it did in M46 spec 02). That header clears more than the
 * pairing left: localStorage holds the operator's preferences, the service worker holds the precache
 * the app needs to open offline, and on an origin shared with another mount it wipes the sibling too.
 * The phone's own wipe deletes exactly what the pairing left, and is the one mechanism.
 */
function pairingRefusal(body: "device not paired" | "device expired"): Response {
  return text(body, 403);
}

/**
 * Validate an untrusted `/api/pair` body. Both fields must be present strings; the label is bounded
 * and flattened by {@link normalizeLabel} (it is echoed into the audit log and the UI), and the code
 * is only length-bounded here — its actual verification is a constant-time hash compare, and telling
 * a caller "that isn't even code-shaped" would be a free oracle. Pure + exported because the handler
 * lives inside `Bun.serve`, which `bun test` cannot stand up (CLAUDE.md).
 */
/** The record inside a parsed JSON body, or null when the body isn't one (a scalar, an array). */
function asJsonRecord(value: JsonValue | undefined): JsonObject | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value;
}

/** A `/api/pair/claim` body, once it is one. */
type PairRequest = { code: string; label: string };

/**
 * Validate an untrusted /api/notifications/snooze body's `snoozedUntil`.
 *
 * ABSENCE IS NOT `null`, and the difference is the whole contract: an explicit `null` CLEARS the
 * snooze, while an omitted field is a malformed request (400) — collapsing the two would let an
 * empty body silently unmute every session's notifications. A number is a deadline in epoch ms and
 * is passed through unjudged; `Snooze.set` already treats a past one as "not muted".
 *
 * Pure + exported because the handler lives inside `Bun.serve`, which `bun test` cannot stand up
 * (CLAUDE.md) — same reason as {@link parsePairRequest} and {@link parseNotifyPrefsPatch}.
 */
export function parseSnoozeRequest(v: JsonValue | undefined): SnoozeRequest {
  const record = asJsonRecord(v);
  // A body that is not an object at all has no field to read, so it lands on the same refusal an
  // omitted field does (and never on a property access against `null`, which used to throw).
  const until = record === null ? undefined : record.snoozedUntil;
  if (until === null) return { ok: true, until: null };
  if (typeof until !== "number") return { ok: false };
  return { ok: true, until };
}

/** {@link parseSnoozeRequest}'s answer. `until: null` is the explicit clear. */
export type SnoozeRequest = { ok: true; until: number | null } | { ok: false };

export function parsePairRequest(v: JsonValue | undefined): PairRequest | null {
  const o = asJsonRecord(v);
  if (o === null) return null;
  if (typeof o.code !== "string" || o.code.length === 0 || o.code.length > 64) return null;
  const label = normalizeLabel(o.label);
  if (label === null) return null;
  return { code: o.code, label };
}

/**
 * Validate an untrusted /api/notifications/prefs body into a partial patch. Only the known keys are
 * considered and each, if present, must be a boolean — a non-boolean value is rejected (null return
 * → 400). Unknown keys are ignored. An empty patch is valid (a no-op that echoes current prefs).
 * Pure + exported so the validation is unit-testable without Bun.serve.
 *
 * The known keys are READ OFF THE DEFAULTS, never listed here. A hand-written list of three kept
 * dropping `cache` from 1.9.0 on: the global "Cache about to go cold" switch answered with the old
 * value and never reached `notify-prefs.json`. A kind added to `NotifyPrefs` must have a default, so
 * deriving the list from that object means a new kind can no longer be silently refused here.
 */
export function parseNotifyPrefsPatch(v: JsonValue | undefined): Partial<NotifyPrefs> | null {
  const o = asJsonRecord(v);
  if (o === null) return null;
  const patch: Partial<NotifyPrefs> = {};
  for (const key of notifyPrefKeys()) {
    if (!(key in o)) continue;
    const value = o[key];
    if (typeof value !== "boolean") return null;
    patch[key] = value;
  }
  return patch;
}

/** Every key of {@link NotifyPrefs}, in the order the defaults spell them. */
function notifyPrefKeys(): (keyof NotifyPrefs)[] {
  return Object.keys(DEFAULT_NOTIFY_PREFS).filter((k): k is keyof NotifyPrefs => k in DEFAULT_NOTIFY_PREFS);
}

/**
 * Validate an untrusted `POST /api/notifications/cache-watch` body. `{ on: true }` or `{ on: false }`
 * and nothing else; any other shape is `null` → 400. `parseNotifyPrefsPatch`'s sibling, and pure +
 * exported for the same reason (CLAUDE.md: a route body cannot be unit-tested, a parser can).
 */
export function parseCacheWatchRequest(v: JsonValue | undefined): { on: boolean } | null {
  const o = asJsonRecord(v);
  if (o === null || typeof o.on !== "boolean") return null;
  return { on: o.on };
}

/** The same for `POST /api/notifications/cache-watch/forget`: one non-empty opaque id. */
export function parseCacheWatchForget(v: JsonValue | undefined): string | null {
  const o = asJsonRecord(v);
  if (o === null || typeof o.id !== "string" || o.id === "") return null;
  return o.id;
}

/**
 * Can this pane be watched at all?
 *
 * False when it carries no prompt-cache reading — a pane with no rule, no probe, or an agent that has
 * not taken a turn yet — and false for `unknown`, which is spec 02's "nothing measured, so nothing
 * said". The switch is then disabled with the reason beside it rather than accepting a preference that
 * could never fire.
 */
export function cacheWatchable(pane: CacheWarnPane): boolean {
  return pane.cache !== undefined && pane.cache.state !== "unknown";
}

// Shape-check an untrusted /api/subscribe body before persisting it (a malformed sub would be
// stored keyed on `undefined` and silently never fire).
function isPushSubscription(v: JsonValue | undefined): v is JsonValue & PushSubscription {
  const o = asJsonRecord(v);
  if (o === null) return false;
  const keys = asJsonRecord(o.keys);
  return (
    typeof o.endpoint === "string" &&
    keys !== null &&
    typeof keys.p256dh === "string" &&
    typeof keys.auth === "string"
  );
}

/**
 * The notification slot a seen pane read stands for, or null when it stands for none this bridge
 * can name. The slot is the one the notification sink opened for the pane (`paneTag`): of the
 * session's herd tag for a pane here (`rt`), or of the member's for a pane the lead forwarded (`rt`
 * null). A named session is matched only when the request named it, and a member's pane only in its
 * primary session, the only one the lead alerts for. Every other spelling answers null, and the
 * clear goes out as before. Pure and exported for the test.
 */
export function seenSlotTag(
  url: URL,
  paneId: string,
  rt: Pick<SessionRuntime, "isPrimary" | "name"> | null,
): string | null {
  const named = url.searchParams.get("session");
  if (rt !== null) {
    if (named !== null && rt.isPrimary) return null;
    return paneTag(herdTagFor(rt.isPrimary, rt.name), paneId);
  }
  const host = selectHostFrom(url);
  if (host.kind !== "member" || named !== null) return null;
  return paneTag(crewHerdTagFor(host.id, true, ""), paneId);
}

/** Whether the subscribing page has the Badging API, when it says (bridge/push.ts, `badges`). */
function subscribeBadges(body: JsonValue | undefined): boolean | undefined {
  const badges = asJsonRecord(body)?.badges;
  return typeof badges === "boolean" ? badges : undefined;
}

/**
 * The endpoint a subscribe body says it supersedes (`replaces`) — the row the same device last
 * registered, which nothing else can identify (bridge/push.ts, SubscriptionMeta).
 *
 * A bad value is IGNORED rather than rejected: the subscription itself is well-formed and must be
 * stored, and a client that got this field wrong would otherwise lose push entirely over a
 * housekeeping hint. The cap is only there so a junk field can't be persisted at length.
 */
function supersededEndpoint(body: JsonValue | undefined): string | undefined {
  const replaces = asJsonRecord(body)?.replaces;
  if (typeof replaces !== "string" || replaces === "" || replaces.length > 2048) return undefined;
  return replaces;
}

// Build id of the bundle currently on disk (written by the Vite build to dist/build-info.json).
// Surfaced via the X-Collie-Build header and /api/config so a stale, service-worker-cached client
// can tell it's behind. Cached by file mtime so a frontend rebuild (live, no restart) is picked up.
// Exported since M15/05 for the STANDBY listener, which reports the same fact on its own port
// (`bridge/crew/standby.ts`) — one answer to "which bundle is on disk", never a second reader that
// caches it differently.
let buildCache: { id: string; mtime: number } | null = null;
export async function buildId(): Promise<string> {
  try {
    const f = Bun.file(join(WEB_DIR, "build-info.json"));
    const mtime = f.lastModified;
    if (!buildCache || buildCache.mtime !== mtime) {
      // SAFETY: `build-info.json` is written by this repo's own Vite build, next to the bundle it
      // stamps; a missing/garbled file lands in the `catch` below and reads as "unknown".
      const data = (await f.json()) as { id?: string };
      buildCache = { id: data.id ?? "unknown", mtime };
    }
    return buildCache.id;
  } catch {
    return "unknown";
  }
}

// The response header carrying the on-disk bundle's build id. A polling client reads it off every
// snapshot/pane response (web/src/lib/server-build.ts) to notice a live rebuild WITHOUT a service
// worker — the plain-HTTP deployments where the SW can't register, so the SW-based auto-reload never
// runs (see web/src/lib/self-update.ts). Also set on static responses (serveStatic). A named constant
// so both sides agree on the spelling.
export const BUILD_HEADER = "x-collie-build";

/**
 * What `GET /api/health` answers (M15/04). Pure, and exported so the shape is pinned by a unit test
 * rather than by a live listener.
 *
 * `version` is the load-bearing field: the detached updater compares it against the version it just
 * flipped to, under `bridge/version.ts`'s tolerant `<semver>+<sha>` rule. `deposed` is always
 * `false` HERE, and that is honest rather than a stub — a deposed collie never reaches this route,
 * because `deposed.ts` answers its one page for every path before the front door is consulted. The
 * field exists so the prober can state the rule it applies instead of inferring it from a parse
 * failure.
 */
export interface HealthBody {
  readonly ok: true;
  /** The BARE `<semver>` or `<semver>+<short sha>` this process answers with. */
  readonly version: string;
  /** Always false here — see {@link healthBody}. */
  readonly deposed: false;
  readonly mode: CrewRuntime["mode"];
  /**
   * The Surface counters' totals for the last seven days (M56 spec 09), numbers only, so `make health`
   * can print one line per lane. Absent on a build that counts nothing or an instance with the Send
   * Protocol off: the reader says "n/a" and never reads absence as zero.
   */
  readonly surface?: SurfaceTotals;
}

/**
 * The local door's health read (ADR 0181): the front door's health body, and what a client needs to show
 * what it found: the instance, the TCP port and bind, the bridge's own pid (a client that cares compares it
 * with the unit's main pid, against a process that squats the socket), and the caller as the bridge saw it.
 */
export interface DoorHealthBody extends HealthBody {
  /** The instance's full name (`collie`, `collie-next`), never null (ADR 0194). */
  readonly instance: string;
  readonly port: number;
  readonly bind: string;
  readonly pid: number;
  readonly caller: { readonly label: string; readonly pid: number };
}

export function healthBody(version: string, mode: CrewRuntime["mode"], surface: SurfaceTotals | null = null): HealthBody {
  const body: HealthBody = { ok: true, version, deposed: false, mode };
  return surface === null ? body : { ...body, surface };
}

/**
 * Attach the current bundle's build id to a response so a polling client can observe a server-side
 * rebuild continuously, not just on a full document load. Pure given the id (the disk read stays in
 * buildId(), mtime-cached) — exported for unit tests.
 */
export function withBuildHeader(res: Response, id: string): Response {
  res.headers.set(BUILD_HEADER, id);
  return res;
}

/**
 * Resolve a request pathname to an absolute path under `webDir`, or null if it escapes. Pure +
 * exported for tests. The `full === webDir || full.startsWith(webDir + sep)` check rejects both
 * `..` traversal AND a sibling dir that merely shares the prefix (e.g. `web/dist-x` vs `web/dist`) —
 * a bare `startsWith(webDir)` would let the latter through.
 */
export function resolveStaticPath(
  pathname: string,
  webDir: string = WEB_DIR,
): { rel: string; full: string } | null {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const full = normalize(join(webDir, rel));
  if (full !== webDir && !full.startsWith(webDir + sep)) return null;
  return { rel, full };
}

/**
 * An inbound path with the mount taken off it, for a proxy that forwards the mount instead of
 * stripping it: `/collie/api/health` under `/collie/` reads `/api/health`, `/collie` and `/collie/`
 * read `/`. A path outside the mount is returned as it came — the bridge still answers at its own
 * root for the proxy that strips, which is the common case and the one `tailscale serve` is.
 * `/collieX` is not under `/collie/`. Pure + exported for tests.
 */
export function stripMount(pathname: string, basePath: string): string {
  if (basePath === "/") return pathname;
  const bare = basePath.slice(0, -1);
  if (pathname === bare) return "/";
  return pathname.startsWith(basePath) ? pathname.slice(bare.length) : pathname;
}

/**
 * The app shell resolved to its mount (ADR 0052). `web/dist/index.html` is built with every
 * reference ROOT-ABSOLUTE (`/assets/…`, `/theme-init.js`, `/fonts/…`) and the mount declared as
 * `<meta name="collie-base" content="/">`; inside the bundle nothing names the root (Vite's
 * `renderBuiltUrl` makes every chunk and stylesheet reference relative). So the shell is the one
 * file that has to be told where it is: each root-absolute reference gets the mount in front of it,
 * and the meta tag carries the mount for the app, the router and the service-worker registration
 * to read. At the root this is the identity, and `serveStatic` does not even call it there.
 *
 * Four spellings and no more, because the file is ours: an attribute value (`href="/`, `src="/`,
 * `content="/`), and a double-quoted, single-quoted or bare CSS `url(/` in the inline splash style.
 * A protocol-relative `//host` is not a root-absolute path and is left alone. The CSP forbids a
 * `<base>` element (`base-uri 'none'`), which is why this is a rewrite and not a tag.
 * Pure + exported for tests.
 */
export function mountIndexHtml(html: string, basePath: string): string {
  if (basePath === "/") return html;
  return html
    .replace(/(="|url\("|url\('|url\()\/(?!\/)/g, `$1${basePath}`)
    .replace(/(<meta\s+name="collie-base"\s+content=")[^"]*(")/, `$1${basePath}$2`);
}

/**
 * The namespace reserved for the operator's front door. Matches `/auth` with or without a trailing
 * slash and anything beneath it — a proxy may serve one page or a whole flow. Kept in lockstep with
 * the service worker's navigation denylist (`web/src/lib/sw-routes.ts`); if these two disagree, an
 * installed PWA either can't reach the proxy or can't reach Collie. Pure + exported for tests.
 */
export function isReservedAuthPath(pathname: string): boolean {
  return pathname === "/auth" || pathname.startsWith("/auth/");
}

/**
 * What `/auth/` says when nothing is in front of the bridge. Deliberately a 404: the path is
 * reserved, not implemented — Collie has no sign-in of its own and must not imply otherwise. Plain
 * HTML with no inline style or script (the strict CSP forbids both) and a link home, because in an
 * installed PWA this page may be the only thing on screen and there is no address bar to leave it.
 * Unauthenticated by design: it sits outside every gate, since the reason to be here is that a gate
 * refused you.
 *
 * The page also serves a second reader: a device that is simply not paired. Since pairing became
 * mandatory for reads (ADR 0086) an unpaired phone, or an installed app still running an older shell
 * that treats every 403 as a proxy refusal, can land here from a "Not paired" or "Sign in" message
 * with no proxy anywhere. The page tells that person to pair (`collie pair`, then the code in
 * Settings) and links the System page, where the pairing form lives. It does NOT redirect there: the
 * path belongs to an operator's proxy, and a redirect would take it from them. Both links carry the
 * mount (`basePath`, ADR 0052), so a mounted Collie does not send the reader to the origin root.
 */
export function reservedAuthPlaceholder(basePath: string = "/"): Response {
  // The mount is operator config and already normalised, but it lands in HTML on a page anyone can
  // reach, so it is escaped for an attribute all the same.
  const base = basePath.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Nothing configured here — Collie</title>
</head>
<body>
<h1>Nothing is configured at this address</h1>
<p>Collie reserves <code>/auth/</code> for a reverse proxy sitting in front of it, so that an
installed app has somewhere to reach a sign-in or device-enrolment page. Collie itself serves
nothing here and has no sign-in of its own.</p>
<p>If a <em>Not paired</em> or <em>Sign in</em> message sent you here and no proxy sits in front of
this Collie, pair this device instead: run <code>collie pair</code> on the computer that runs
Collie, then enter the code in Settings.</p>
<p>If you are the operator: point this path at your proxy's sign-in flow. See <em>Serving Collie
behind your own reverse proxy</em> in the README. If your front door signs in on every path and has
no page here, set <code>COLLIE_AUTH_RETURN=1</code> and this address sends you back to Collie.</p>
<p><a href="${base}">Back to Collie</a> · <a href="${base}settings/devices">Open Settings</a></p>
</body>
</html>
`;
  return secure(
    new Response(body, {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": CSP,
        "cache-control": "no-store",
      },
    }),
  );
}

/**
 * What `/auth/` answers under `COLLIE_AUTH_RETURN=1`: a `303` to the mount, never cached.
 *
 * @param basePath The normalised mount (`/` or `/collie/`, ADR 0052). The only `location` it sends.
 * @returns A redirect with no body, outside every gate, like the placeholder.
 */
export function reservedAuthReturn(basePath: string = "/"): Response {
  return secure(
    new Response(null, {
      status: 303,
      headers: {
        location: basePath,
        "cache-control": "no-store",
      },
    }),
  );
}

export async function serveStatic(
  pathname: string,
  acceptEncoding: string | null,
  webDir: string = WEB_DIR,
  basePath: string = "/",
): Promise<Response> {
  const resolved = resolveStaticPath(pathname, webDir);
  if (!resolved) return text("forbidden", 403);
  let { rel, full } = resolved;

  let file = Bun.file(full);
  if (!(await file.exists())) {
    // SPA fallback: extension-less paths fall back to index.html; missing assets 404.
    if (extname(rel) === "") {
      rel = "index.html";
      full = join(webDir, "index.html");
      file = Bun.file(full);
      if (!(await file.exists())) {
        return text("frontend not built — run `bun run build` in web/", 503);
      }
    } else {
      return text("not found", 404);
    }
  }

  const ext = extname(full);
  const headers: StaticHeaders = {
    "content-type": CONTENT_TYPES.get(ext) ?? "application/octet-stream",
    [BUILD_HEADER]: await buildId(), // which bundle the server is serving (vs the client's stamp)
    "cache-control": cacheControlFor(rel),
  };
  if (ext === ".html") headers["content-security-policy"] = CSP;
  // Keyed on the path relative to web/dist, which is the mount-stripped request path (ADR 0052), so
  // the worker keeps its policy under a mount too.
  else if (isSttWorkerScript(rel)) headers["content-security-policy"] = STT_WORKER_CSP;
  if (rel === "sw.js") headers["service-worker-allowed"] = "/";

  // Under a mount the app shell is the one file not served as it lies on disk: its root-absolute
  // references and its `<meta name="collie-base">` are resolved to the mount here (ADR 0052). At the
  // root the file goes out as built, through the same path as every other file. Same cache, keyed
  // by the mount as well, so two mounts served from one tree never read each other's body.
  if (rel === "index.html" && basePath !== "/") {
    const body = new TextEncoder().encode(mountIndexHtml(await file.text(), basePath));
    const key = `${full}\0${file.lastModified}\0${file.size}\0mount=${basePath}`;
    const gzHtml = gzippedBytes(key, body, ext, acceptEncoding);
    if (gzHtml === null) return secure(new Response(body, { headers }));
    headers["content-encoding"] = "gzip";
    headers["vary"] = "accept-encoding";
    headers["content-length"] = String(gzHtml.byteLength);
    return secure(new Response(gzHtml, { headers }));
  }

  const gz = await gzippedStatic(file, full, ext, acceptEncoding);
  if (gz === null) return secure(new Response(file, { headers }));
  headers["content-encoding"] = "gzip";
  headers["vary"] = "accept-encoding";
  // Stated rather than left to the runtime, because the length a client must read is the
  // COMPRESSED one; a length copied from the file on disk would hang the download.
  headers["content-length"] = String(gz.byteLength);
  return secure(new Response(gz, { headers }));
}

/**
 * Extensions whose bytes are text and therefore worth gzipping. Images, fonts and anything unlisted
 * are already compressed, so a second pass spends CPU to grow the body by its gzip framing.
 */
const COMPRESSIBLE_EXT = new Set([
  ".js",
  // Not text, but the speech engine's wasm (ADR 0096) shrinks from 929 KB to 340 KB, which is most
  // of what a phone fetches to turn on "This phone".
  ".wasm",
  ".mjs",
  ".css",
  ".html",
  ".svg",
  ".json",
  ".webmanifest",
  ".txt",
  ".map",
]);

/**
 * Below this many bytes a static file goes out raw: gzip's own header and trailer, plus the extra
 * response headers, eat the saving. Higher than the JSON floor in http-cache.ts because a static
 * file is usually served once per release and cached, while a JSON body is served every poll.
 */
const STATIC_GZIP_MIN_BYTES = 1024;

/** At most this many compressed bodies are held, and at most this many bytes across all of them. */
const GZIP_CACHE_MAX_ENTRIES = 64;
const GZIP_CACHE_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The compressed bodies of the static files served so far, keyed by absolute path + mtime + size —
 * so a rebuild never serves the old bytes under the new file's name, and nothing has to be
 * invalidated by hand. A `Map` iterates in insertion order, which makes "evict the oldest" the
 * first key it yields. Every served extension is cached the same way, hashed asset or not: an
 * `index.html` is small, and one code path is worth more here than a second policy.
 */
const gzipCache = new Map<string, Uint8Array<ArrayBuffer>>();
let gzipCacheBytes = 0;
let gzipCacheHits = 0;
let gzipCacheMisses = 0;

/** What the cache has done so far. Exported so a test can observe a hit without a spy. */
export function staticGzipStats() {
  return {
    entries: gzipCache.size,
    bytes: gzipCacheBytes,
    hits: gzipCacheHits,
    misses: gzipCacheMisses,
  };
}

/** Empty the cache and its counters. For tests; the server never needs it. */
export function resetStaticGzipCache(): void {
  gzipCache.clear();
  gzipCacheBytes = 0;
  gzipCacheHits = 0;
  gzipCacheMisses = 0;
}

/**
 * The gzipped bytes of a static file, or null when this file must go out raw. Asks the three cheap
 * questions — did the client offer gzip, is the type text, is it big enough — before reading
 * anything off disk, so an image or a favicon costs exactly what it costs today.
 */
async function gzippedStatic(
  file: ReturnType<typeof Bun.file>,
  full: string,
  ext: string,
  acceptEncoding: string | null,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!COMPRESSIBLE_EXT.has(ext)) return null;
  const size = file.size;
  if (!wantsGzip(acceptEncoding, size, STATIC_GZIP_MIN_BYTES)) return null;

  return gzippedBytes(`${full} ${file.lastModified} ${size}`, new Uint8Array(await file.arrayBuffer()), ext, acceptEncoding);
}

/**
 * The same cache for a body that is already in memory — the app shell, once the mount has been
 * applied to it. `null` under the same three questions as {@link gzippedStatic}, so a small body
 * still goes out raw.
 */
function gzippedBytes(
  key: string,
  bytes: Uint8Array<ArrayBuffer>,
  ext: string,
  acceptEncoding: string | null,
): Uint8Array<ArrayBuffer> | null {
  if (!COMPRESSIBLE_EXT.has(ext)) return null;
  if (!wantsGzip(acceptEncoding, bytes.byteLength, STATIC_GZIP_MIN_BYTES)) return null;
  const cached = gzipCache.get(key);
  if (cached !== undefined) {
    gzipCacheHits += 1;
    return cached;
  }

  gzipCacheMisses += 1;
  const compressed = Bun.gzipSync(bytes);
  gzipCache.set(key, compressed);
  gzipCacheBytes += compressed.byteLength;
  while (gzipCache.size > GZIP_CACHE_MAX_ENTRIES || gzipCacheBytes > GZIP_CACHE_MAX_BYTES) {
    const oldest = gzipCache.keys().next();
    if (oldest.done === true) break;
    gzipCacheBytes -= gzipCache.get(oldest.value)?.byteLength ?? 0;
    gzipCache.delete(oldest.value);
  }
  return compressed;
}

/**
 * Cache-Control for a served dist file, keyed by its path relative to web/dist. Hashed assets under
 * `assets/` are content-addressed, so cache them hard + immutable. The math engines under `math/` are
 * NOT: their names carry no hash (web/vite.config.ts), so one name is a different file in the next
 * release, and a browser that pinned it as immutable would keep the old engine after an update. They
 * revalidate like everything else; the service worker's cache-first route keeps them for the life of
 * one build. The theme marks under `marks/` carry a content hash, so they are immutable like
 * `assets/`. EVERYTHING else — index.html,
 * sw.js, manifest.webmanifest, build-info.json, the favicons — is MUTABLE across a rebuild and must
 * always be revalidated (`no-cache`), so neither the browser NOR an intermediary reverse proxy can
 * pin a stale copy. This matters most for sw.js: a proxy that heuristically caches it (it shipped
 * with no Cache-Control before) starves `registration.update()` and wedges the whole SW update
 * pipeline — the exact failure the API-observed self-update (web/src/lib/self-update.ts) works around,
 * but which this header prevents at the source. Pure + exported for unit tests.
 */
export function cacheControlFor(rel: string): string {
  return rel.startsWith("assets/") || rel.startsWith("marks/") ? "public, max-age=31536000, immutable" : "no-cache";
}
