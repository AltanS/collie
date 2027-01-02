import { existsSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { mkdir, readFile as readFileAsync, realpath as realpathAsync, stat as statAsync, statfs as statfsAsync, writeFile } from "node:fs/promises";
import { cpus, freemem, homedir, hostname, loadavg, totalmem } from "node:os";
import { dirname, join } from "node:path";

import { liveHookTargets } from "../cli/beacon.ts";
import { classifyInstall, probeInstall } from "../cli/install-kind.ts";
import { realLinkFs } from "../cli/link.ts";
import { viewHelpWithRules, viewRulesIdOf } from "../cli/trick-view-help.ts";
import { packageCommand } from "../cli/package-command.ts";
import { sendsReportRows } from "../cli/send-findings.ts";
import { realExec, realFiles } from "../cli/sys.ts";
import { collieBinary as collieBinaryOf, HOST, surfacePlatform } from "./host.ts";
import { type CommandLane, stableBinaryOf } from "./instance-command.ts";
import { installLockHolderOnDisk, installLockSentence, installRootOf } from "./install-lock-file.ts";
import { ActivityLedger } from "./activity.ts";
import { OrderStore, orderFileIo } from "./order-store.ts";
import { PaneParentStore, parentFileIo } from "./pane-parent-store.ts";
import { trackActivity } from "./activity-tracking.ts";
import { CacheTracker } from "./cache/tracker.ts";
import { ARGV_NAMED_AGENT } from "./harness-name-sources.ts";
import { SessionTitleTracker } from "./session-titles.ts";
import { SessionTitleStore } from "./session-titles-store.ts";
import { CacheWarden } from "./cache/warden.ts";
import { CacheWatchStore } from "./cache/watch.ts";
import { MachineAlertStore } from "./machine-alerts.ts";
import { loadMachineHistory, saveMachineHistory } from "./machine-history.ts";
import { DiskWatch } from "./machine-disks.ts";
import { MachineSampler } from "./machine-stats.ts";
import { machineRosterOf, MachineWatch, SOLO_MACHINE_ID, type MachineRosterEntry } from "./machines.ts";
import { localWatchPane, peerWatchPane } from "./cache/watch-key.ts";
import { museSessionNameReader } from "./journal/muse.ts";
import { buildJournalRegistry } from "./journal/registry.ts";
import { createCacheRulesReader } from "./operator-cache-rules.ts";
import { AuditLog, fileAuditAppender } from "./audit.ts";
import { statusRunner } from "./account-identity.ts";
import { createLoginPath } from "./login-path.ts";
import { findTool } from "./tools.ts";
import { beaconReader, fileEdgeSpool, fileSourceStore, hooksInstalledProbe, procBeaconLiveness, procProcessTable, registerHookTarget, type HookTargetRegistration } from "./beacon-io.ts";
import { withAgentBeacons } from "./beacon/decorate.ts";
import { withAgentHints } from "./beacon/hint.ts";
import { repoFactsOf } from "./repo-facts.ts";
import { withRepoFacts } from "./repo-facts-mux.ts";
import { REAL_SIGNAL_TIMERS, withPaneSignals } from "./pane-signals-mux.ts";
import { LinkHostProof, linkHostCandidates, resolveAll } from "./link-host.ts";
import { ProgramNotifier } from "./pane-notify.ts";
import { pushName } from "./push-name.ts";
import { mintClipboardId, PaneSignalStore, tailnetOf } from "./pane-signals-store.ts";
import { gitBinary } from "./changes.ts";
import { withWorktreeCapability } from "./worktree-capability.ts";
import { holdPrivateFile, interfaceAddresses, listenFailureLine, loadConfig, loadConfigLayer, nonLoopbackBindRefusal, resolveConfigDir, type Config } from "./config.ts";
import { applyConfigLayer } from "./config-source.ts";
import {
  aclRepairAllowed,
  dirOutcomeLine,
  ensureOwnerOnlyDir,
  flushAclBackups,
  privateRoot,
  type PrivateRoot,
} from "./owner-only.ts";
import type { AgentView, CrewMode, CrewStatusResponse, Launcher, MachineRow } from "./types.ts";
import { EventPoker } from "./event-poker.ts";
import { durableLogDir, moveFlatLogs, sourceLogDir } from "./durable/log.ts";
import { GitHeads, nodeGitHeadDisk } from "./git-head.ts";
import { ProjectPictures, projectPictureDenied } from "./project-picture.ts";
import { exePathOf, exeReplaced } from "./exe-replaced.ts";
import {
  instanceSuffixOf,
  managedHandlerPath,
  realFrontDoorExec,
  realFrontDoorFiles,
  releaseManagedFrontDoor,
  shouldReleaseFrontDoor,
} from "./front-door.ts";
import { bridgeInstanceName } from "./instance-name.ts";
import { createDurableMux, describeDurableTarget, DURABLE_LOG_DIR_OPTION, DURABLE_MUX } from "./mux/durable/adapter.ts";
import { HERDR_DIAL_MODE_OPTION } from "./mux/herdr/adapter.ts";
import { DEFAULT_TIMEOUT_MS } from "./mux/herdr/client.ts";
import { deriveConfigRoot } from "./mux/herdr/sessions.ts";
import {
  buildMuxRegistry,
  createMux,
  DEFAULT_MUX,
  describeMux,
  factoryFor,
  readsForegroundLive,
  type MuxTarget,
} from "./mux/registry.ts";
import { REX_BINARY_OPTION } from "./mux/rex/adapter.ts";
import { TERN_BINARY_OPTION } from "./mux/tern/adapter.ts";
import { TMUX_BINARY_OPTION } from "./mux/tmux/adapter.ts";
import type { MuxAdapter } from "./mux/types.ts";
import { ZELLIJ_BINARY_OPTION } from "./mux/zellij/adapter.ts";
import { NotificationCoordinator, makeNotifySink, type NotifyClock } from "./notifications.ts";
import { pushTitle } from "./push-titles.ts";
import { NotifyPrefsStore } from "./notify-prefs.ts";
import { FolderStore } from "./folders.ts";
import { WorktreeBaseStore } from "./worktree-bases.ts";
import { spaceFolders } from "./space-view.ts";
import { WorktreeReceiptStore } from "./worktree-receipts.ts";
import { LaunchReceiptStore } from "./launch-receipts.ts";
import { LaunchWindow, foregroundHarnessOf } from "./launch-window.ts";
import { createPaneForeground, createPaneHarness, createPaneProfile, createPaneVersion, procProbe, profileBinaries, sharedForegroundRead } from "./pane-binary.ts";
import { StarterReceiptStore } from "./starter-launch.ts";
import { AnswerReceiptStore } from "./durable/answer.ts";
import { ControlReceiptStore } from "./durable/control.ts";
import { askFloodMessage, AskPush, LOCAL_ASK_HOST } from "./durable/ask-push.ts";
import { AskGuardStore } from "./durable/guard.ts";
import { OldLeadNotice } from "./durable/old-lead.ts";
import { AddedLauncherStore, addedFileIo } from "./launchers-added.ts";
import { RecentRunStore, recentRunFileIo } from "./recent-runs.ts";
import { SentStore, sentFileIo, sentRecorder } from "./sent.ts";
import { WorktreeChoiceStore } from "./worktree-choices.ts";
import { WorktreeFolderSettingStore } from "./worktree-folder-setting.ts";
import { filePairingIo, type PairedRegistry, PairingStore } from "./pairing.ts";
import { ClientTokenStore, fileClientTokensIo } from "./client-tokens.ts";
import { ClientBoxes } from "./walky/client-box.ts";
import { ClientSend, type ClientSendDeps } from "./walky/client-send.ts";
import { ClientAsks } from "./hill/client-ask.ts";
import { clientCrewDoor } from "./walky/client-crew.ts";
import { sessionViewOf } from "./api/mcp-tools.ts";
import {
  LOCAL_SECRET_FILENAME,
  type LocalCredential,
  localCredentialOf,
  mintLocalSecret,
  removeLocalSecret,
  writeLocalSecret,
} from "./local-secret.ts";
import { createSttGate } from "./stt/index.ts";
import { runBootGate } from "./crew/boot-gate.ts";
import { PEER_BROWSER_ENV, resolveCrewRuntime, warnsOnWildcardBind } from "./crew/config.ts";
import {
  deposedAnswer,
  hillMovedAway,
  deposedStateFrom,
  isDepositionProof,
  outcomeNow,
  selfHeal,
  type DeposedState,
} from "./crew/deposed.ts";
import { LeadContact } from "./crew/lead-contact.ts";
import { forwardAuditDetail } from "./crew/forward.ts";
import { CREW_JSON_MAX, wholeDeadlineMs } from "./crew/guarded-body.ts";
import { deputyAnchorOf, dialTls, peerListenerTls } from "./crew/transport.ts";
import { commitCrewChange, CREW_PROTOCOL_VERSION } from "./crew/enrollment.ts";
import { CrewLead } from "./crew/lead.ts";
import { leadLabel } from "./crew/merge.ts";
import { crewStatusBody } from "./crew/status-wire.ts";
import { machineHost } from "./crew/machine-host.ts";
import { herdPushGate, PeerNotifier } from "./crew/notify.ts";
import {
  crewHelloBudget,
  crewTimeoutBudget,
  crewTimeoutClampWarning,
  PeerClient,
  WRITE_BUDGET_MS,
  type CrewLink,
} from "./crew/peer-client.ts";
import { CrewRegistry } from "./crew/registry.ts";
import {
  leadLineHeader,
  leadReleaseHeader,
  LEG_WALL_CLOCK_MS,
  CrewFollower,
  type LeadStep,
  UpdateTurns,
} from "./crew/follow.ts";
import { createCrewRouter, type CrewRouterDeps } from "./crew/router.ts";
import {
  checkpointMarker,
  formatMarker,
  markerFor,
  NO_RUNTIME_FACTS,
  crewRuntimePath,
  rosterDrift,
  type CrewRuntimeFacts,
  type PairingCollision,
} from "./crew/staleness.ts";
import { signDial, signRequest } from "./crew/signing.ts";
import type { JsonValue } from "./json.ts";
import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import {
  armThresholdMs,
  armThresholdWarning,
  CARRIED_CHANGED,
  createStandbyDoor,
  frontDoorHealth,
  standbyHostOf,
  silenceOf,
  STANDBY_PREFIX,
  standbyPortOf,
  standbyUpdateAnswer,
  withStandbyVersion,
  warrantNamesSelf,
  type StandbyFacts,
  type TakeoverAnswer,
} from "./crew/standby.ts";
import {
  collidingLabels,
  collisionReportOf,
  pairingReportOf,
  StandbyDeviceStore,
  STANDBY_DEVICES_VERSION,
  syncDigest,
  syncedDevicesOf,
  type SyncedDevice,
} from "./crew/standby-devices.ts";
import {
  copiedRowsOf,
  copyDigest,
  copyReportOf,
  copyServed,
  StandbyLauncherStore,
  STANDBY_LAUNCHERS_VERSION,
  type CopyRole,
  type LauncherCopySeam,
} from "./crew/standby-launchers.ts";
import { StandbyTricksStore } from "./crew/standby-tricks.ts";
import { leadTricks } from "./crew/standby-tricks-lead.ts";
import { carrySurface, hillCarryRoutes, tricksCarryRoutes } from "./crew/carry-surface.ts";
import { StandbyHillStore } from "./crew/standby-hill.ts";
import { HillCopySync } from "./crew/hill-copy-sync.ts";
import { adoptAtBoot, carriedSeen, holdCopies, holdForTap, readAdoptMarker, writeAdoptMarker } from "./crew/carry-boot.ts";
import { TricksCopySync } from "./crew/carry-sync.ts";
import { tricksStartingAtTap } from "./crew/carry-adopt.ts";
import { answerCarried, postCarryNotices } from "./crew/carry-notices.ts";
import { realAgentPanes } from "./tricks/panes.ts";
import { answerRights, RightsCards } from "./tricks/rights-card.ts";
import {
  adoptLeadership,
  clearRePin,
  pendingRePin,
  runTakeover,
  rosterRowsOf,
  takeoverDialTls,
  takeoverMessage,
  TAKEOVER_RESTART_EXIT,
  type CommitOutcome,
} from "./crew/takeover.ts";
import {
  enrollmentOf,
  isActiveMember,
  legacyStateFileNotice,
  reservedMembers,
  TrustStore,
  type TrustStoreData,
  type Warrant,
} from "./crew/trust-store.ts";
import { currentWarrant, discardForeignWarrant, refreshWarrant, type WarrantPush } from "./crew/warrant.ts";
import { CLEAR_BURST_MS, Push } from "./push.ts";
import { currentNotesReader } from "./release-notes.ts";
import { pluginRoot } from "./root.ts";
import { agentPaneFilesRoot, buildId, filesPrivateFolders, hostInterfaceAddresses, paneReadHint, recentRead, startServer } from "./server.ts";
import { askFilesResolver } from "./hill/ask-files.ts";
import {
  DEFAULT_SESSION_NAME,
  herdTagFor,
  SessionRegistry,
  sessionNameFor,
  type ProgramProbe,
  type SessionFactory,
  type PaneQuestions,
} from "./sessions.ts";
import { bootSources, ENV_SOURCE_NAME, planPrograms, PROGRAMS_OFF_LOG, programsOff, sourcesPath, sourceTransportEnv, type DurableSource, type ProgramPlan } from "./sources.ts";
import { Snooze } from "./snooze.ts";
import { StateEngine } from "./state-engine.ts";
import { SubagentTracker } from "./subagents.ts";
import { TodoTracker } from "./todos.ts";
import { WaitingWords } from "./waiting-words.ts";
import { diskUsageFiles, usageDir, UsageTracker } from "./usage.ts";
import { UsageSeen, usageSeenIo } from "./usage-seen.ts";
import { AccountWindows, defaultAccountSources, diskAccountSeams, isTurnEnd } from "./account-windows.ts";
import { realLinkDisk } from "./account-links.ts";
import { Accounts, ownJournalRoots, seenReading } from "./accounts-routes.ts";
import { AccountStore, accountsFileIo } from "./accounts-store.ts";
import { createHarnessProbe } from "./harness-launch.ts";
import {
  bridgeStampSync,
  compareSemver,
  githubReleaseUrl,
  mirrorValue,
  releaseFetchers,
  restartCommandFor,
  UpdateMonitor,
  UpdateStateStore,
  updateDigestBody,
} from "./update.ts";
import { SWEEP_INTERVAL_MS, sweepUploads } from "./uploads.ts";
import { crewTurnStart, readUpdateRun, updateLockHeld } from "./update-run.ts";
import {
  afterRollback,
  diskWriter,
  lineReading,
  readUpdateLineSync,
  type ReleaseLine,
  withLine,
  writeUpdateLine,
} from "./update-line.ts";
import {
  createTelemetry,
  telemetryOrigin,
  TELEMETRY_FIRST_DELAY_MS,
  TELEMETRY_INTERVAL_MS,
} from "./telemetry.ts";
import {
  FreshPreflightGate,
  launchUpdateRunner,
  openRunnerLog,
  parsePreflightReport,
  peerPreflightWire,
  peerRunWire,
  PreflightCache,
  preflightCommand,
  updateCadenceTick,
  updateLaunchRefusal,
  updateStartCommand,
  type UpdateStartResult,
} from "./update-action.ts";
import { apiError } from "./error-codes.ts";
import {
  insideOwnUnit,
  systemdUserSession,
  systemdUserSessionAsync,
  type SystemdUserSession,
} from "./systemd-user.ts";
import { collieVersion, collieVersionBare } from "./version.ts";
import { SurfaceShadow, type ShadowOptions } from "./surface/shadow.ts";
import { AskAnswerer, AskBook, hashAsksAsThePhoneReads } from "./surface/ask.ts";
import { ClearService } from "./surface/clear.ts";
import { StopService, type StopDeps } from "./surface/stop.ts";
import { DequeueService } from "./surface/dequeue.ts";
import { gateFor } from "./surface/key-gate.ts";
import { SilhouetteRing } from "./report-shape.ts";
import { muxSendStatus, RowRing, SendProtocol, SessionLocks, type PaneProfileMatch } from "./surface/protocol.ts";
import { openPaneLock, paneLockDir, type PaneLockFiles } from "./surface/pane-lock.ts";
import { ProgramDriver, type ProgramPort } from "./surface/durable-driver.ts";
import { RequestStore } from "./surface/requests.ts";
import { HoldStore } from "./surface/holds.ts";
import { SurfaceLedger } from "./surface/counters.ts";
import { deliverEdge, EdgeRouter, type EdgeTarget } from "./surface/edges.ts";
import { AskRemindBook } from "./hill/remind.ts";
import { AskStamps } from "./hill/ask-stamps.ts";
import { ASK_FOREGROUND_ANSWER_MS, ASK_FOREGROUND_MARK_MS, AskForegroundBook, procAskAncestry } from "./hill/ask-foreground.ts";
import { AskProcessLiveness } from "./hill/ask-process.ts";
import { ASKS_ANSWERS_SUBJECT } from "../web/src/lib/hill/answers-message.ts";
import { normalizePrompt } from "../web/src/lib/surface/edges.ts";
import { sendLines } from "../web/src/lib/surface/send.ts";
import { counterWordOf, HoldBook, HoldServer, takeHold, type Held, type HoldConn, type HoldTarget } from "./surface/hold.ts";
import { holdAuditEntry } from "./refusal.ts";
import type { HoldRequest } from "../web/src/lib/surface/hold.ts";
import { holdSocketPath } from "./beacon/paths.ts";
import { PartAsks, type PartAskSession } from "./inside/asks.ts";
import { PartQuestions } from "./inside/questions.ts";
import { insideGate, insideWanted, INTERVAL_TIMER, linkReader, watchLink } from "./inside/gate.ts";
import { linkedHarnesses, partsRoot } from "./inside/links.ts";
import { ownerHold } from "./inside/owner.ts";
import { applyWake, releasesHeld, type WakeSink } from "./inside/wake.ts";
import { paneLinkedReader } from "./surface/path.ts";
import { InsideHub } from "./inside/hub.ts";
import { placeHello } from "./inside/place.ts";
import { CommandQueue } from "./inside/queue.ts";
import { PartRegistry } from "./inside/registry.ts";
import { InsideServer, insideSocketPath } from "./inside/server.ts";
import { WIRE_VERSION } from "./inside/wire.ts";
import { VersionCache } from "./surface/binary-version.ts";
import { findProfile, loadProfiles, type Profile } from "../web/src/lib/surface/profile.ts";
import { crewFactsWorld, FACTS_CAPS, factsWorldOf, NO_FACTS_CAPS, type FactsWorld } from "./tricks/facts.ts";
import { answerInputsRequest, INPUT_ANSWER_BODY_MAX_BYTES, readPaneInputs, TrickInputs, type InputsBudget, type InputsCallResult, type WirePaneInputs } from "./tricks/inputs.ts";
import { isOwnId, resolveBridgeId } from "./bridge-id.ts";
import { carriedMapRecords, scopeKeyAddress, TrickHill } from "./tricks/hill.ts";
import { OfficialTricks } from "./tricks/official-install.ts";
import { FetchSlot } from "./tricks/fetch.ts";
import { RepoIndexTricks } from "./tricks/repo-index.ts";
import { RepoFacts } from "./tricks/repo-facts.ts";
import type { TricksRunsOn } from "../web/src/lib/tricks/schema.ts";
import { TricksService } from "./tricks/service.ts";
import { TricksFeatureSwitch } from "./tricks/feature-switch.ts";
import { VersionCards } from "./tricks/version-card.ts";
import { createSessionFolders, createSessionLabels } from "./operator-space-labels.ts";
import { INSTANCE_TOKEN, labelOf, LOCAL_MEMBER, parseAddress } from "./walky/address.ts";
import { namesOfPane, withNames } from "./walky/names.ts";
import {
  crewSkipped,
  crewTargets,
  CREW_WALKY_ROUTE,
  CREW_WALKY_WHO_ROUTE,
  leadRouteRemote,
  leadWhoRemote,
  memberRouteRemote,
  olderThanSpace,
  olderThanWake,
  olderThanWalky,
  WalkyCrew,
  WalkyLeadSide,
  WalkyReport,
  type CrewDialAnswer,
} from "./walky/crew.ts";
import { isResting, type RouteRemote, type SendResult, type WalkyHost, type WalkyPane } from "./walky/deliver.ts";
import { INSTANCE_TICK_MS, WalkyInstances } from "./walky/instances.ts";
import { EventBus } from "./events/bus.ts";
import { attachSessionSource } from "./events/sources.ts";
import { WalkyLog } from "./walky/log.ts";
import { PinStore } from "./pins/store.ts";
import { WalkyOff } from "./walky/off.ts";
import { RefusalCounter } from "./walky/refusals.ts";
import { spaceOfPane } from "./walky/space.ts";
import { WalkySeen } from "./walky/seen.ts";
import { WalkyService } from "./walky/service.ts";
import { siblingDirsOf, SiblingLogs } from "./walky/siblings.ts";
import { walkySocketPath, WalkyServer } from "./walky/socket.ts";
import { ApiSocket, apiSocketPath, type RunTokenHolder } from "./api/socket.ts";
import { DoorSocket, doorSocketPath, type DoorHandler } from "./door/listener.ts";
import { loadPeerReader } from "./door/peer.ts";
import { ancestorsOf, placeDoorCaller, procParentOf, procUidOf, type DoorTarget } from "./door/place.ts";
import { DOOR_SWITCH_POLL_MS, doorSwitchStamp, readDoorSwitch, writeDoorState } from "./door/switch.ts";
import { LOCAL_TIER_RIGHTS } from "./api/operations.ts";
import { apiListedPane } from "./api/listed.ts";
import { apiTable, buildApiWorld } from "./api/world.ts";
import { deniedFoldersSync, HillMediaStore } from "./hill/media.ts";
import { HillReceiptStore } from "./hill/receipts.ts";
import { HillService } from "./hill/service.ts";
import { viewPaneMark, viewPaneOf, viewQuestion, viewWorking } from "./agent-view/mark.ts";
import { listenPersonTurns } from "./agent-view/person-turns.ts";
import { AgentViewService } from "./agent-view/service.ts";
import { trickViewsDir, AgentViewStore } from "./agent-view/store.ts";
import { atTricksCrewFloor, HillCrewLead, HillHeldMedia, HillMemberForward, olderThanTricksCrew } from "./hill/crew.ts";
import { TrickProposals } from "./tricks/proposals.ts";
import { ProposeDoor } from "./tricks/propose-door.ts";
import { hillDir, HillStore } from "./hill/store.ts";
import { HillSwitch } from "./hill/switch.ts";
import { bridgeSkillFollower } from "./hill/skill-follow.ts";
import { HillCrewStateFile } from "./hill/crew-state.ts";
import { hillCensus, hillLeftTheCrew, hillRosterIds, hillSessionName, OneLook, walkyPlace, walkySend, type HillCensusMember } from "./hill/walky.ts";

// How often the registry rescans the filesystem for sessions that appeared/disappeared after boot.
const SESSION_REFRESH_MS = 15_000;
// Upstream release check cadence. Releases are rare, so poll every few hours; the first check is
// delayed so we never probe the network mid-boot.
const UPDATE_FIRST_DELAY_MS = 90_000;
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;

// Entry point: resolve config, wire the pieces, start polling and serving.
//
// The config files come FIRST, and they come in under the environment (ADR 0040): `~/.collie/config.toml`
// then `<configDir>/config.toml`, applied to `process.env` only for names it does not already carry.
// One read, one application point, so every module that resolves its own settings from the
// environment — the crew budgets, the standby door, the update lane, speech-to-text — sees the file
// without learning about it. A broken file warns and the bridge still starts; that is the whole
// posture, and it is why nothing here can throw.
//
// Windows only (M43 spec 04): the config folder is made private FIRST, so the files read next are
// already behind its list. The bridge is the one process that may change an access list, and only
// in Collie's own folders (`bridge/acl-policy.ts`); `COLLIE_NO_ACL_REPAIR=1` leaves every list as it
// is and still warns.
const aclRepair = HOST.platform === "win32" && aclRepairAllowed(process.env);
const securePrivateRoot = (dir: string, id: PrivateRoot["id"], createdNow: boolean): void => {
  const line = dirOutcomeLine(dir, ensureOwnerOnlyDir(dir, HOST, { root: privateRoot(id), repair: aclRepair, createdNow }));
  if (line !== null) console.warn(line);
};
if (HOST.platform === "win32" && existsSync(resolveConfigDir())) securePrivateRoot(resolveConfigDir(), "config", false);
const configLayer = await loadConfigLayer(process.env, undefined, (line) => console.warn(line), aclRepair);
applyConfigLayer(configLayer);

// loadConfig throws on config it cannot parse at all. Print the reason alone — a stack trace here
// buries the one line the operator needs. (The bind refusal is NOT here; it needs the crew mode,
// which is not known until the trust store below has been read.)
let cfg: Config;
try {
  cfg = loadConfig();
} catch (err) {
  console.error(`[bridge] FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

// The durable programs this Collie runs beside its terminal mux (M55, bridge/sources.ts): each entry of
// `sources.json` is one more session. A missing file is none, and nothing below changes; a file that is
// there and wrong stops the bridge here with the entry and the field named, because a listed program
// that is silently skipped is a phone that never shows it. `COLLIE_MUX=durable` (the old env form) makes
// its one program, `default`, the primary session.
//
// `COLLIE_PROGRAMS=off` is the kill switch: the file is not read, one line says so, and the bridge boots
// as if it did not exist. The env form of a durable-only instance is not the file and stays.
let programs: ProgramPlan;
try {
  if (programsOff(process.env)) console.log(PROGRAMS_OFF_LOG);
  const listed = bootSources(resolveConfigDir(), process.env);
  // The file can carry a bearer token, so it is held owner-only like `.env`: tightened, never refused.
  if (listed.length > 0) {
    const held = holdPrivateFile(sourcesPath(resolveConfigDir()), aclRepair);
    if (held.warning !== null) console.warn(held.warning);
  }
  programs = planPrograms({
    durableOnly: cfg.mux === DURABLE_MUX,
    env: process.env,
    sources: listed,
    primaryName: sessionNameFor(cfg.socketPath, deriveConfigRoot(cfg.socketPath)),
  });
} catch (err) {
  console.error(`[bridge] FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
/** Whether this Collie runs any durable program, as the primary or beside it. */
const runsPrograms = programs.primary !== undefined || programs.others.length > 0;
// One folder per program since M55: logs a durable-only build wrote directly under `durable/` were its
// one program's, which is `default`. Once, at boot, before any adapter opens a log.
await moveFlatLogs(cfg.stateDir, ENV_SOURCE_NAME);

// The crew mode, resolved BEFORE anything is wired, because a peer wires fewer things than a lead
// (CREW_PROTOCOL.md §3) and a mode discovered halfway through startup would already have opened
// what it was supposed to keep shut.
//
// Enrollment comes from the trust store and from nothing else — no env var, no flag (§3). On a solo
// instance the store file does not exist, so this is one failed `open()`: nothing is created, no key
// is generated, no default is written back and no timer is armed. That is the zero-tax contract
// (§11) holding at its startup seam — and `trustStore.load()` returning `null` is the same `null` a
// solo instance will hand `resolveCrewRuntime` forever after.
// A state directory that still carries 1.7.0's names is NAMED, never adopted (ADR 0045). This is the
// only caller: once per process, on the boot path, and never from `fsTrustStoreIo`, whose `read()`
// and `write()` run on every trust-store access.
const legacyNotice = legacyStateFileNotice(cfg.stateDir);
if (legacyNotice !== null) console.warn(legacyNotice);

const trustStore = new TrustStore(cfg.stateDir);
const bootTrust = await trustStore.load();

// Ensure the state dir exists with private (0700) perms before push/snooze/uploads write into it —
// it holds push subscription endpoints and uploaded images, so keep it owner-only.
//
// Moved AHEAD of the mode resolution by §18.11's boot gate: that gate may rewrite the trust store
// before anything else is wired, and a store written into a directory that does not exist yet is a
// boot that fails for the wrong reason.
const stateDirExisted = HOST.platform === "win32" ? existsSync(cfg.stateDir) : true;
await mkdir(cfg.stateDir, { recursive: true, mode: 0o700 });

// On Windows the mode above does nothing: NTFS keeps an access list, not mode bits (M43 spec 04). So
// the state folder gets a private list here, once per start, and every file a store writes into it
// later inherits it from its birth. A folder that is already private costs one `icacls` read per
// secret file; a loose one is repaired when it is Collie's own, and the line says so only after a
// second read confirms it. The old lists of anything changed are saved into the state folder.
if (HOST.platform === "win32") {
  securePrivateRoot(cfg.stateDir, "state", !stateDirExisted);
  for (const line of flushAclBackups(cfg.stateDir)) console.warn(line);
}

// Append-only audit trail of write-level actions (see audit.ts). A write failure here is swallowed
// inside record() so it can never break the user action it's auditing.
//
// Constructed here, before the mode is resolved, for the boot gate's sake: a deposition is an audited
// membership change (`crew.deposed`) and it happens before there is anything else to audit with.
const audit = new AuditLog(fileAuditAppender(join(cfg.stateDir, "audit.log")), {
  content: cfg.auditContent,
});

/**
 * Gap A (CREW_PROTOCOL.md §18.9): when this collie's lead last called it.
 *
 * Constructed unconditionally and armed by nothing — it holds two `null`s and this process's start
 * time until the router hands it a receipt, so a solo instance carries an object and no behaviour.
 * In memory on purpose (`bridge/crew/lead-contact.ts` says why at length).
 */
const leadContact = new LeadContact(Date.now());

/**
 * Where OTHER members dial this collie — the address the previous lead used for it, kept in the
 * roster that rode the warrant push (RFC §7.4).
 *
 * `""` on a lead that was never a deputy, which is every lead that did not take over. It is only
 * ever needed by a machine that DID: its peers must be told where to dial their new lead, and this
 * is the one address in the crew that other machines have demonstrably reached it at. An address is
 * a hint the operator may re-point (§4, `collie reconnect`), never an identity, so a wrong one costs
 * a `reconnect` and nothing else.
 */
function selfAddress(data: TrustStoreData): string {
  return data.standbyRoster?.find((r) => r.memberId === data.self.memberId)?.address ?? "";
}

/** This process's deposed state (§18.12), or `null`. Set at most once, at boot or from the wire. */
let deposed: DeposedState | null = null;

/**
 * Take THIS machine's own managed `tailscale serve` mapping down, when it is no longer a machine
 * that may hold one (ADR 0001, ADR 0013; `bridge/front-door.ts` has the whole argument).
 *
 * Two callers, one rule: the boot below, once the mode has resolved to `peer`, and a deposition that
 * arrives on the wire. It is deliberately SYNCHRONOUS at boot — tailscaled owns the serve port until
 * the mapping is gone, so a peer listener that binds first crash-loops, which is precisely what the
 * live drill saw.
 *
 * **Never fatal.** A missing `tailscale`, a refusal, a `tailscale` that errors: all of them are one
 * warning and the bridge comes up anyway. A peer that failed to unpublish is a routing problem the
 * operator can still fix from a keyboard; a peer that refused to start is not.
 */
/**
 * This instance's full name (`collie`, `collie-next`, ADR 0194), from `COLLIE_INSTANCE` by the 1.31.0
 * rule (`fullNameOf`). Read here, once, and passed down.
 *
 * It names two things this process must not get wrong: the front door record it owns, and the Herdr
 * plugin id it prints in a restart command. A named instance that printed the bare id would be
 * telling the operator to restart its neighbour.
 */
const collieInstanceRead = bridgeInstanceName({
  raw: process.env.COLLIE_INSTANCE,
  configDir: resolveConfigDir(),
  home: homedir(),
  fileExists: existsSync,
});
if (collieInstanceRead.warning !== null) console.warn(`[instance] ${collieInstanceRead.warning}`);
const collieInstance = collieInstanceRead.name;

let frontDoorReleased = false;
function releaseFrontDoor(mode: CrewMode, isDeposed: boolean, why: string): void {
  if (frontDoorReleased) return;
  const handlerFile = managedHandlerPath(
    resolveConfigDir(),
    instanceSuffixOf(collieInstance),
  );
  // The record — and nothing else — decides whether there is anything of ours to take down. An
  // unrecorded mapping is by definition not ours and is never touched.
  if (!shouldReleaseFrontDoor({ mode, deposed: isDeposed, hasRecord: existsSync(handlerFile) })) return;
  frontDoorReleased = true;
  console.warn(`[crew] ${why} — taking this machine's own tailscale serve mapping down.`);
  try {
    releaseManagedFrontDoor({
      handlerFile,
      io: { out: (l) => console.log(`[crew] ${l}`), err: (l) => console.warn(`[crew] ${l}`) },
      exec: realFrontDoorExec(process.env, homedir()),
      files: realFrontDoorFiles,
    });
  } catch (err) {
    console.warn(`[crew] could not take the front door down: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * The last pairing sync this LEAD had refused for a label collision (§18.14), or `null`.
 *
 * Reassigned on every *decided* outcome of the sweep's sync — set on a refusal, cleared on a success
 * — so the operator's rename clears the finding by itself, with no verb and no restart.
 */
let pairingCollision: PairingCollision | null = null;

/**
 * One crew client, built the same way for the boot gate and for the lead's sweep — because two would
 * be two places for a crew request to forget its budget, its pin or its secret.
 */
function crewPeerClient(data: TrustStoreData): PeerClient {
  return new PeerClient({
    self: data.self.memberId,
    // Read at call time so a rotation is picked up without a restart (§8.3, §8.4).
    secret: () => trustStore.current()?.crew?.secret ?? null,
    // Strictly below the lead's own poll interval, so a slow peer can never stall this snapshot
    // (§10.1). The clamp lives in crewTimeoutBudget; nothing here is allowed to widen it.
    timeoutMs: crewTimeoutBudget(cfg.pollMs),
    // …and the patient one, which the poll fraction deliberately does not clamp (§10.4). A cold
    // pinned-TLS handshake over a relay costs more than a whole poll budget, so the strict budget can
    // decide "this poll is stale" but must never be what decides "this peer is gone", nor what a cold
    // link's FIRST data request has to fit inside — see crewHelloBudget and takeDataBudget for the
    // measurements that produced this pair. It is also the boot gate's whole budget (§18.11).
    patientTimeoutMs: crewHelloBudget(cfg.pollMs),
    fetch: (url, init) => fetch(url, init),
    // EVERY dial is attested with this collie's own key (§8.6's dial attestation). A peer that has
    // anchored a deputy can no longer read "the handshake was pin-enforcing" as "this is my lead" —
    // the list names one of two — so the caller says which, and it says it on every route rather than
    // on a closed set, because this signature covers no body and pulls no upload into memory.
    dialSign: (parts) => signDial(trustStore.current()?.self.keyPem ?? data.self.keyPem, parts),
    // §8.6's REQUEST signature, on the closed set of routes that accept one (`router.ts` →
    // SIGNABLE_PATHS). The lead→peer direction does not need it — that hop is pinned at the
    // handshake — but ONE delivery does, and it is the delivery that ends a split brain: a new lead
    // telling a machine that still believes it leads. That listener pins nothing inbound (§8.1), so
    // without a signature the deposed machine could not admit the one member that can prove its
    // deposition (§18.12, RFC §9). A streamed upload is never signed — `PeerClient.proxy` refuses to,
    // for §8.6's own reason — so nothing is pulled into memory on the security path.
    sign: (parts) => signRequest(trustStore.current()?.self.keyPem ?? data.self.keyPem, parts),
    // Pinned mutual TLS, per member, read through the store on every dial for the same reason the
    // secret and the roster are: `crew remove`, a re-join and a rotation all change what this lead
    // may pin, and a captured copy would keep trusting a certificate the operator revoked. A member
    // we cannot build a pin for is dialled with no TLS material at all — which the peer's own
    // listener then refuses at the handshake, i.e. `unreachable`, never an unpinned connection.
    tls: (link) => {
      const member = trustStore.current()?.peers.find((p) => p.memberId === link.memberId);
      return member === undefined ? undefined : (dialTls(trustStore.current(), member) ?? undefined);
    },
  });
}

/**
 * Act on a deposition proof: self-heal to `peer` where the proof allows it, park where it does not,
 * and **say so either way** (§18.12; RFC §12, F11 makes the announcement part of the security
 * property rather than the UX — a re-entry the operator does not see is one they cannot decide about).
 */
async function applyDeposition(proof: Warrant | null, reason: string): Promise<DeposedState> {
  const data = trustStore.current();
  const heal = data === null ? ({ outcome: "parked", reason: "no-proof" } as const) : selfHeal(data, proof);
  const state =
    data === null
      ? { outcome: "parked-unverifiable" as const, leadMemberId: null, generation: 0, at: Date.now(), crewName: null, reason: "no-proof" as const }
      : deposedStateFrom(data, proof, heal, Date.now());
  if (heal.outcome === "healed") {
    await commitCrewChange(trustStore, audit, (current) => (current === null ? null : heal.change));
    console.warn(
      `[crew] DEPOSED — ${reason}. This machine has demoted itself to a peer of "${state.leadMemberId}" ` +
        `(warrant generation ${state.generation}) on materials both machines already held. Its front door ` +
        "is down and its health check now fails.",
    );
  } else {
    audit.record({
      action: "crew.deposed",
      detail: { lead: state.leadMemberId, generation: state.generation, outcome: "parked", reason: heal.reason },
    });
    console.warn(
      `[crew] DEPOSED — ${reason}. This machine could NOT rejoin by itself and has parked: ` +
        `${heal.reason}. Recover it with \`collie crew add\` from the new lead, or \`collie join\`.`,
    );
  }
  // Either outcome ends this machine's claim on the crew's front door, so the door comes down here
  // rather than at the mode check below: a machine that PARKED never reaches `peer` mode at all, and
  // a parked ex-lead holding a live mapping is the "public hostname routes into a void" half of what
  // the drill found. Healing reaches this too, and the flag makes the second call a no-op.
  releaseFrontDoor(resolveCrewRuntime(enrollmentOf(trustStore.current())).mode, true, "the crown has moved");
  return state;
}

// ── A warrant from a crew this collie is not in is discarded, at boot ────────
// Belt and braces behind `leaveCrew`, which now clears the deputy fields. A store written by an
// older build can still hold a warrant for a crew this machine has left — and holding it makes this
// machine report a generation its own lead never minted, which is what the far end reads as a
// takeover. Cheap, local, and it runs before the gate below so the gate reads a clean store.
{
  const held = trustStore.current();
  const foreign = held === null ? null : discardForeignWarrant(held);
  if (foreign !== null) {
    const dropped = await commitCrewChange(trustStore, audit, (current) =>
      current === null ? null : discardForeignWarrant(current),
    );
    if (dropped !== null) {
      console.warn(
        `[crew] discarded a stored warrant for crew "${dropped.crewId}" (generation ${dropped.generation}): ` +
          "this collie is in a different crew, so that warrant proves nothing here.",
      );
    }
  }
}

// ── The boot-time gate against a split brain (§18.11) ────────────────────────
// A collie booting into `lead` mode with a non-empty roster asks its members ONCE, concurrently, on
// the patient budget, BEFORE it publishes anything. Silence publishes; a conflicting answer deposes.
// Nothing is armed and nothing repeats — this is boot-only, and it is not an election (§15).
{
  const data = trustStore.current();
  if (data !== null && resolveCrewRuntime(enrollmentOf(data)).mode === "lead") {
    const client = crewPeerClient(data);
    const verdict = await runBootGate({
      links: data.peers
        .filter(isActiveMember)
        .map((p) => ({ memberId: p.memberId, address: p.address })),
      hello: (link) => client.hello(link),
      generation: currentWarrant(data)?.warrant.generation ?? 0,
      crewId: data.crew?.crewId ?? "",
      // The gate's whole deposition test, and it is this collie's own: a warrant it signed itself,
      // for this crew, at a generation not behind the one it holds. Nothing weaker deposes a lead.
      verifies: (warrant) => isDepositionProof(data, warrant),
    });
    if (verdict.kind === "deposed") {
      const state = await applyDeposition(verdict.proof, verdict.reason);
      // A boot-time HEAL needs no deposed page: the mode is resolved below from the healed store, so
      // this process comes up as an ordinary peer in the very same boot, having published nothing in
      // between. That is the common case and the whole reason the gate sits at boot (§18.11).
      deposed = state.outcome === "healed" ? null : state;
    } else {
      // A claim that could not be proved. It is printed ONCE, here, at the boot that read it — the
      // lead keeps leading, so nothing else in this process will ever mention it, and an operator
      // who never sees the line has a peer quietly refusing this crew for the rest of its uptime.
      for (const warning of verdict.warnings) console.warn(`[crew] warn: ${warning}`);
    }
  }
}

// The mode is resolved AFTER the gate, from whatever the gate left on disk — a machine that healed
// boots as a peer, wires a peer's listener and serves no front door, with no second process involved.
const enrollment = enrollmentOf(trustStore.current());
// A member enrolled under a word the address grammar keeps (`local`, `all`, `here`) is refused, not
// dropped: said once here, with what to do (security re-review A1).
for (const word of reservedMembers(trustStore.current())) {
  console.warn(`[crew] warn: the member "${word}" has a name Collie's addresses keep for themselves, so this collie refuses it. Remove it with \`collie crew remove ${word}\`, then join that machine again with --label <another name>.`);
}
const crew = resolveCrewRuntime(enrollment);
if (crew.conflict) console.warn(`[crew] ${crew.conflict}`);
if (crew.mode !== "solo") console.log(`[crew] mode: ${crew.mode}`);

// The bind refusal, taken HERE rather than in loadConfig because the mode is what decides it.
//
// A solo instance and a lead are browser front doors: every write gate they own is a header a client
// can set, so a wide bind hands write access to anything that can reach the port and the bridge
// refuses to start. A collie IN A CREW is exempt, and by construction rather than by indulgence — its
// lead dials it across a machine boundary, and `/crew/v1/*` is admitted by pinned mutual TLS plus the
// crew secret, neither of which the bind bounds (CREW_PROTOCOL.md §3, ADR 0013). A peer already gets
// the wildcard warning below; a LEAD is exempt too, because the machine that took over from a deputy
// keeps the peer's wide COLLIE_HOST and would otherwise refuse to boot into the crown it just won
// (ADR 0027/0028) — the worst possible moment to discover a config gate.
{
  const refusal = nonLoopbackBindRefusal(cfg);
  if (refusal !== null) {
    if (crew.mode === "solo") {
      console.error(`[bridge] FATAL: ${refusal}`);
      process.exit(1);
    }
    console.warn(
      `[crew] this ${crew.mode} binds ${cfg.host.trim() === "" ? "every interface" : cfg.host}, not ` +
        "loopback. Allowed because a crew member is dialled across a machine boundary and " +
        "/crew/v1/* carries its own two factors — but the browser gates (Tailscale-User-Login, " +
        "COLLIE_DEVICE_HEADER, same-origin) are client-settable here and bound nothing. Whatever " +
        "fronts this port is the only control on /api/*.",
    );
  }
}

// A peer publishes nothing (§3, ADR 0013) — including a mapping it published back when it was a
// lead. BEFORE any listener binds: tailscaled holds the serve port until this returns, and the peer
// listener that tried to bind it first is what crash-looped in the drill.
releaseFrontDoor(crew.mode, deposed !== null, "this collie is a peer");

const rootDir = pluginRoot();
// What this process answers `GET /crew/v1/hello` with (CREW_PROTOCOL.md §5, §7.1). Resolved ONCE,
// here, by the same rule `collie version` uses (`bridge/version.ts`, shared with `cli/context.ts`)
// so one machine never reports two different versions — and never per request, since the answer
// cannot change without a restart. Bare: no `(manifest; web not built)` parenthetical on the wire,
// or a machine with an unbuilt bundle would read as skewed against every peer including itself.
const crewVersion = collieVersionBare(rootDir);

// The roster THIS PROCESS wired, left on disk for `collie crew status` to compare the store against
// (bridge/crew/staleness.ts). A membership change can arrive over the wire — the first enrollment
// lands in a running lead, a promotion demotes a running lead — and no re-read follows, by design.
//
// Gated on a trust store EXISTING: a solo instance writes no file here, which is §11's zero-tax
// contract. Best effort throughout — a marker is a diagnostic, and one that failed to write must
// never be a reason a bridge does not come up.
//
// Built from the store AS THE GATE LEFT IT, not from the bytes read at line one: a machine that
// self-healed at boot (§18.11) really did wire a peer's roster, and a marker claiming otherwise
// would make `crew status` report drift against a store that is perfectly in step. The build rides
// along for the update gate, which reaches a TLS-only peer by handshake and learns no build from it.
const bootMarker = markerFor(trustStore.current(), Date.now(), process.pid, NO_RUNTIME_FACTS, crewVersion);
if (bootTrust !== null) {
  try {
    await writeFile(crewRuntimePath(cfg.stateDir), formatMarker(bootMarker), { mode: 0o600 });
  } catch (err) {
    console.warn(`[crew] could not record the boot roster: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * The facts only THIS PROCESS holds, for the checkpoint below. Reassigned once, after the listener
 * has been built — until then this process has resolved none of them and says so (§18.9).
 */
let runtimeFacts: () => CrewRuntimeFacts = () => NO_RUNTIME_FACTS;

/**
 * Re-stamp the runtime marker with those facts, so `collie crew status` — a different process — can
 * print them (`bridge/crew/staleness.ts`, CREW_PROTOCOL.md §18.9's 2026-08-20 amendment).
 *
 * **It rides the session-refresh tick and adds no timer of its own.** The crew's rule is that a
 * sweep costs one budget no matter what else it decided to do, and the same reasoning applies to a
 * diagnostic: a second interval for a file nobody reads between `crew status` runs would be a second
 * clock to explain. Best effort throughout — a marker that failed to write is a missing line in a
 * status report, never a reason to disturb a running bridge.
 */
async function checkpointRuntime(): Promise<void> {
  if (bootTrust === null) return;
  try {
    const marker = checkpointMarker(bootMarker, runtimeFacts(), Date.now());
    await writeFile(crewRuntimePath(cfg.stateDir), formatMarker(marker), { mode: 0o600 });
  } catch {
    // Deliberately silent, unlike the boot write above: that one happens once and a failure there is
    // news, while this one repeats every 15 s and a warning per tick would be the actual problem.
  }
}

/**
 * A membership change landed on THIS running process, from the wire. Say so, once per change, with
 * the verb that fixes it — the store is already correct, and this process is not.
 */
function crewStoreChanged(): void {
  const drift = rosterDrift(bootMarker, trustStore.current());
  if (drift === null) return;
  console.warn(
    "[crew] the trust store changed under this running process — it still holds the roster it read " +
      "at boot. Run `collie restart` on THIS machine to activate the change.",
  );
  if (drift.gained.length > 0) console.warn(`[crew]   enrolled but not yet active: ${drift.gained.join(", ")}`);
  if (drift.lost.length > 0) console.warn(`[crew]   no longer members: ${drift.lost.join(", ")}`);
  if (drift.modeChanged !== null) {
    console.warn(
      `[crew]   this machine is now a ${drift.modeChanged}, but the process is still running as a ` +
        `${bootMarker.mode} — its listener and its front door are the ${bootMarker.mode}'s until it restarts.`,
    );
  }
}

// ── Process-global services, shared across every session ─────────────────────
// Clears wait CLEAR_BURST_MS for company, so one retract across many agents is one push per device
// (bridge/push.ts § the three rules). The CLI's own Push sends at once.
const push = new Push(cfg, undefined, { clearBurstMs: CLEAR_BURST_MS });
await push.init();

const snooze = new Snooze(cfg);
await snooze.load();

const notifyPrefs = new NotifyPrefsStore(cfg);
await notifyPrefs.load();

// Device pairing (bridge/pairing.ts). Constructed unconditionally and holding no state of its own:
// it re-reads `<stateDir>/paired-devices.json` per request (cached on mtime), so `collie pair` and
// `collie devices revoke` land on the RUNNING service without the restart every other backend change
// needs. Pairing is always on (ADR 0086): an empty registry answers only `/api/health` and
// `/api/pair`, and `collie pair` on this host is how the first device gets in.
const pairing = new PairingStore(filePairingIo(cfg.stateDir));

// Named client tokens (M109 spec 01, bridge/client-tokens.ts): their own file, written only by
// `collie token`, re-read per request like the registry above. Never synced to a deputy.
const clients = new ClientTokenStore(fileClientTokensIo(cfg.stateDir));

/**
 * The registry for a caller that reports rather than gates, or null while the file is there and
 * unreadable (`RegistryUnreadableError`). Never the empty registry in that case: an unreadable store
 * is not "nobody is paired" (bridge/pairing.ts).
 */
const readableRegistry = (): PairedRegistry | null => {
  try {
    return pairing.registry();
  } catch {
    return null;
  }
};

// The host's own read credential (bridge/local-secret.ts): a fresh secret per start, written
// owner-only to `<stateDir>/local-secret` for `collie doctor` and `collie crew update` to read their
// own bridge with, and only its hash kept here. Reads only, from loopback only. A write that fails
// costs the CLI its reads (it falls back to a 403, as before this existed) and nothing else.
const localSecret = mintLocalSecret();
let localCredential: LocalCredential | undefined;
try {
  await writeLocalSecret(cfg.stateDir, localSecret);
  localCredential = localCredentialOf(localSecret);
} catch (err) {
  console.warn(
    `[bridge] could not write ${LOCAL_SECRET_FILENAME}: ${err instanceof Error ? err.message : String(err)} — ` +
      "`collie doctor` cannot read this bridge until it can",
  );
}

// Speech-to-text (bridge/stt/). Constructed unconditionally and holding no settings of its own, for
// exactly pairing's reason: it re-reads `<stateDir>/stt.json` per request (cached on mtime) and the
// environment on top of it, so `collie stt setup` lands on the RUNNING service. No provider
// resolving — the state every existing install is in — is the feature being off.
const stt = createSttGate({
  stateDir: cfg.stateDir,
  warn: (message) => console.warn(`[stt] ${message}`),
});

// When each pane last moved, and when you last looked at it — the two numbers the dashboard sorts
// and triages by (see activity.ts). Process-global and keyed by session name, because pane ids are
// session-scoped and collide across sessions.
const activity = new ActivityLedger(cfg);
await activity.load();

// Collie's own order of the rows (ADR 0202, bridge/order-store.ts): one file per instance, read once here.
// Every session's state engine applies its lists on each poll; `POST /api/order` writes them.
const orderStore = new OrderStore(orderFileIo(cfg.stateDir));
await orderStore.load();

// A person's choice of a pane's parent (ADR 0205, bridge/pane-parent-store.ts): one file per instance, read once
// here. Every session's state engine puts its entries on the panes' claims and drops the entries of gone panes
// after each poll the multiplexer answered; `POST /api/pane/<id>/parent` writes them.
const parentStore = new PaneParentStore(parentFileIo(cfg.stateDir));
await parentStore.load();

// How long each pane's prompt cache stays warm (bridge/cache/tracker.ts). The registry is built HERE,
// once, and handed to both the tracker and the server, so the probe and the history route share the
// adapters' memoised path caches. Null when `COLLIE_TRANSCRIPT` is off: no journal means no probe, and
// every pane then reads exactly as it did before this feature existed.
// The accounts added on this machine (M101, bridge/accounts-store.ts). Read once here so the journal
// roots below know the own folders from the first poll; nothing is written until the first add.
const accountStore = new AccountStore(accountsFileIo(cfg.stateDir));
await accountStore.list();
// The journal roots grow with the added `own` accounts, with no restart (README decision 17): each
// lookup asks the store's memory, and a hand edit of the file is seen at most ten seconds later.
let accountRootsLookedAt = 0;
const accountJournalRoots = (agent: string): readonly string[] => {
  const now = Date.now();
  if (now - accountRootsLookedAt > 10_000) {
    accountRootsLookedAt = now;
    void accountStore.list().catch(() => undefined);
  }
  return ownJournalRoots(accountStore, agent);
};
const journals = cfg.transcript
  ? buildJournalRegistry({ ...cfg.journalRoots, durable: [durableLogDir(cfg.stateDir)] }, cfg.modelCatalogs, accountJournalRoots)
  : null;
// The name the operator gave a Muse session, for the engines' pane naming (journal/muse.ts).
// It reads the same logs the journal does, so it lives and dies with the same switch: with
// transcripts off no engine is handed a reader, and muse panes keep their fallbacks exactly as
// before. One reader for the whole bridge — its per-session scans are keyed by session id, so
// two collie sessions watching one herd share the fold instead of re-walking the log.
const museNames = cfg.transcript ? museSessionNameReader(cfg.journalRoots.muse) : undefined;
// What each harness session is called in its own journal (bridge/session-titles.ts): a name the person
// set in the harness, and the agent's own title. One tracker for the whole bridge, keyed by session id,
// read by every engine from memory and refreshed on each session's poll. Null with transcripts off, and
// every pane then keeps the screen read and its fallbacks exactly as before. The last names outlive a
// restart in the state folder (bridge/session-titles-store.ts), loaded once here before any poll.
const sessionTitles = journals === null ? null : new SessionTitleTracker(journals, () => Date.now(), { store: new SessionTitleStore(cfg) });
await sessionTitles?.restore();
const cacheRulesReader = createCacheRulesReader(cfg.cacheRulesFile);
const paneCache =
  journals === null
    ? null
    : new CacheTracker(journals, { overrides: () => cacheRulesReader() }, () => Date.now());
const todos = journals === null ? null : new TodoTracker(journals, Date.now);
// Each pane's running subagents (bridge/subagents.ts), read on the same poll as the todo list.
const subagents = journals === null ? null : new SubagentTracker(journals, Date.now);
// The account's 5-hour and 7-day windows (bridge/account-windows.ts, ADR 0191): only what the agent
// states. Codex writes them into its own session files, read only while a pane of it is here; Claude
// states them to the wrapped statusLine, whose usage files the tracker below reads. No login is read
// and no vendor is asked. `COLLIE_ACCOUNT_WINDOWS` governs only the Codex source: `0` reads no session
// file, and Claude's statusLine windows show whatever it says.
const accountWindows = new AccountWindows({
  enabled: cfg.accountWindows.length > 0,
  sources: defaultAccountSources(diskAccountSeams(process.env), cfg.accountWindows),
  now: Date.now,
  log: (line) => console.log(line),
});
// Each pane's context use and subscription windows (bridge/usage.ts), from the files the statusLine
// wrapper and the beacon write, joined with the account windows above. The pane's session id is the
// key. A harness whose hooks write no file takes its context from the cache probe's reading of its
// journal (.adr/0115, amended 2026-10-25); with transcripts off there is none.
// The last reading of each account's windows (bridge/usage-seen.ts), kept for an account with no live session.
const usageSeen = new UsageSeen(usageSeenIo(cfg.stateDir));
// A pane started with an added account counts under that account's folder until its agent reports
// one (or always, for an agent that never does), so its windows and last reading are the account's.
// `accounts` is built below; the seam is first called on a poll, after it exists.
const usage = new UsageTracker(usageDir(cfg.stateDir), diskUsageFiles, Date.now, accountWindows, paneCache ?? undefined, usageSeen, (pane, scope) =>
  accounts.folderOf(scope, pane),
);

// The agents the New sheet starts, probed on this machine (ADR 0091), shared by the server and the
// accounts below so both read one found list.
const harnessProbe = createHarnessProbe();
// Accounts (M101, ADR 0141): the list in Settings, the start line, and a pane's tag. Each row's windows
// are the live or last-seen reading the usage tracker recorded for that harness and folder (usage-seen.ts).
// Who is signed in on each account (spec 04): the agent's own status command, its binary found the way
// the probe finds it (the login PATH), run with fixed words and no shell (bridge/account-identity.ts).
const statusPath = createLoginPath();
const accounts = new Accounts({
  store: accountStore,
  status: statusRunner({ locate: async (binary) => findTool(binary, { ...process.env, PATH: await statusPath() }, homedir()) }),
  harnesses: harnessProbe,
  home: homedir(),
  env: process.env,
  platform: HOST.platform,
  disk: realLinkDisk,
  reading: seenReading(usageSeen, Date.now),
  reported: usage,
  panes: () => registry.ordered().flatMap((rt) => rt.engine.current().agents.map((pane) => ({ session: rt.name, pane }))),
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
});

// Which branch each pane's folder is on (bridge/git-head.ts). One for the whole bridge: every
// session's poll feeds it its folders, and the server reads it from memory at serialise time.
const gitHeads = new GitHeads();

// Each pane folder's project picture (bridge/project-picture.ts, ADR 0160): one for the whole bridge,
// fed by the same poll as the branches and read from memory at serialise time. The operator's
// `COLLIE_PROJECT_FILES=0` turns every repository's `collie.toml` off.
// The private folders come from the one list `collie doctor` uses too (projectPictureDenied).
const projectPictures = new ProjectPictures(cfg.projectFiles, projectPictureDenied({ stateDir: cfg.stateDir, configDir: dirname(cfg.commandsFile) }));

// Which panes the operator asked to be warned about before their prompt cache goes cold, and the
// deadlines already warned (bridge/cache/watch.ts). Loaded here beside the other two preference stores;
// the file does not exist until an operator toggles something or a warning actually goes out.
const cacheWatch = new CacheWatchStore(cfg);
await cacheWatch.load();

// The folders a new space was created in on THIS machine, and the ones the operator starred — the
// new-space sheet's list (#289, bridge/folders.ts). One per machine, whatever the session. Loading
// writes nothing: the file appears on the first create with a folder or the first star.
const folders = new FolderStore(cfg);
await folders.load();

// One receipt per worktree create the phone tagged with a request id, so a retried create replays
// instead of making a second worktree (ADR 0089, bridge/worktree-receipts.ts). Loading writes
// nothing: the file appears on the first create that carries an id.
const worktreeReceipts = new WorktreeReceiptStore(cfg.stateDir);
await worktreeReceipts.load();

// Which ref each new worktree was cut from (ADR 0089, amended, bridge/worktree-bases.ts). Nothing
// reads it yet. Loading writes nothing: the file appears on the first create that named a start.
const worktreeBases = new WorktreeBaseStore(cfg.stateDir);
await worktreeBases.load();

// One receipt per launch the phone tagged with a request id, so a retried Start never opens a second
// pane (ADR 0091, bridge/launch-receipts.ts). Loading writes nothing.
const launchReceipts = new LaunchReceiptStore(cfg.stateDir);
// The panes where an agent is starting and has drawn no input box yet: launched by the bridge, a known
// harness binary in the foreground, or newly named by the multiplexer (bridge/launch-window.ts). The
// Send Protocol reads them with that agent's profile and types nothing until its box is on screen.
const launchWindow = new LaunchWindow(undefined, (harness) => findProfile(loadProfiles(), harness)?.id ?? harness);
/** Each profile's binary (lower case) to its harness id: what a foreground process is matched against. */
const harnessBinaries = profileBinaries;
await launchReceipts.load();
// A launch that was pending when the last run stopped and is older than the launch budget can no longer
// settle: it reads `unknown`, and nothing is closed or adopted on a guess (M100 spec 04).
const unsettledLaunches = await launchReceipts.expirePending();
if (unsettledLaunches > 0) console.log(`[launch] ${String(unsettledLaunches)} launch(es) left pending by the last run now read unknown`);

// One receipt per starter run (ADR 0102, bridge/starter-launch.ts). Loading writes nothing.
const starterReceipts = new StarterReceiptStore(cfg.stateDir);
await starterReceipts.load();

// One receipt per answer to an ask, written before the answer leaves (ADR 0100,
// bridge/durable/answer.ts). Loading writes nothing: the file appears on the first answer.
const answerReceipts = new AnswerReceiptStore(cfg.stateDir);
await answerReceipts.load();

// One receipt per send or abort on a durable pane, written before the control leaves (ADR 0101,
// bridge/durable/control.ts). Loading writes nothing: the file appears on the first control.
const controlReceipts = new ControlReceiptStore(cfg.stateDir);
await controlReceipts.load();

// The push guard for asks that travel as data (ADR 0100, bridge/durable/guard.ts), keyed on
// (host, toolCallId), one memory for this machine's panes and for every peer's. Loading writes
// nothing: the file appears when a pane that carries asks first opens one.
const askGuard = new AskGuardStore(cfg.stateDir);
askGuard.load();
const askPush = new AskPush(askGuard);

// The New sheet's last branch choices per repo on this machine (M48, bridge/worktree-choices.ts).
// Loading writes nothing: the file appears on the first branch create that works.
const worktreeChoices = new WorktreeChoiceStore(cfg.stateDir);
await worktreeChoices.load();
const worktreeFolderSetting = new WorktreeFolderSettingStore(cfg.stateDir);
await worktreeFolderSetting.load();

// The launcher rows phones added on this machine (ADR 0094, bridge/launchers-added.ts). Read by mtime
// on each use, because `collie devices revoke` edits it from another process. Nothing is written until
// the first add.
const addedLaunchers = new AddedLauncherStore(addedFileIo(cfg.stateDir));

// The one-off lines a phone ran on this machine, newest first (ADR 0095, bridge/recent-runs.ts).
// Nothing is written until the first run that works.
const recentRuns = new RecentRunStore(recentRunFileIo(cfg.stateDir));

// Sent: the shell lines a person sent through Collie on this machine (ADR 0107, bridge/sent.ts).
// Nothing is written until the first line is kept; `COLLIE_SENT=off` keeps none.
const sentStore = new SentStore(sentFileIo(cfg.stateDir), { off: cfg.sent === "off", home: homedir() });

// The warden that judges them. A DEPS LITERAL WITH NO LOGIC IN IT, for the reason
// `bridge/update.ts`'s monitor is built the same way: there is no `bridge/index.test.ts`, so every gate
// is proved in `bridge/cache/warden.test.ts` instead and this line must hold nothing that could be
// wrong. It owns no timer — `tick` is called from the poll below, and on a lead from the peer sweep.
const cacheWarden = new CacheWarden({
  now: () => Date.now(),
  muted: () => snooze.isMuted(),
  globalOn: () => notifyPrefs.current().cache,
  store: cacheWatch,
  warnSeconds: cfg.cacheWarnSeconds,
  send: (msg) => void push.send(msg),
});

// ── Update-availability monitor ───────────────────────────────────────────────
// The running plugin version, captured NOW at module load — never re-read from disk later, or a
// post-pull package.json would mask the very update we detect (same class of bug as the buildId gap).
// The bridge-source stamp is snapshotted here too, so a rebuilt-but-not-restarted process reads stale.
const bridgeDir = join(rootDir, "bridge");
// SAFETY: this is the plugin's OWN package.json, shipped in the same checkout as this file, and
// `scripts/check-version.sh` gates every build on its `version` being present and agreeing with the
// manifest — so the field is guaranteed by the release process, not hoped for.
const currentVersion = (
  JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as { version: string }
).version;

const updateStore = new UpdateStateStore(cfg);
await updateStore.load();

// The repo the release check + release links point at. Defaults to Collie's own; overridable for a
// fork (or a synthetic test target) via COLLIE_UPDATE_REPO.
const updateRepo = process.env.COLLIE_UPDATE_REPO?.trim() || "AltanS/collie";
// The release reads, with the rehearsal mirror (a loopback-only test seam) decided in one place.
const releaseReads = releaseFetchers(updateRepo, process.env);
if (releaseReads.warning !== null) console.warn(`[update] ${releaseReads.warning}`);
// How this Collie is installed — the ONE shared classifier (`cli/install-kind.ts`), probed once at
// startup because the answer cannot change under a running process (an update restarts the service).
// The banner spells its commands from this: Herdr actions for a Herdr-managed checkout, the `collie`
// verbs for everything else (M14/01 §5.3).
// The version this process is RUNNING, captured once, here, beside the kind — for the same reason
// the kind is captured once: neither can change under a live process. A package manager can still
// change the FILES, and `collieVersion` re-reads them on every call, so the difference between this
// string and a fresh read is the restart-needed signal (M17/02). No new state file.
const bootVersion = collieVersion(rootDir);

const installKind = classifyInstall(
  probeInstall(
    { ctx: { home: homedir() }, exec: realExec(process.env, homedir()), files: realFiles, link: realLinkFs },
    rootDir,
  ),
).kind;
/**
 * Has the collie this process is executing been replaced on disk? Linux, and single-file installs.
 *
 * The signal the version comparison cannot give. A package manager unlinks `bin/collie` and writes a
 * new one, restarting nothing: on Arch the service stays active on the deleted inode and keeps
 * serving, and when the rebuild carries the same version, every file on disk still agrees with
 * `bootVersion`. `/proc/self/exe` is the one thing that disagrees.
 *
 * Scoped twice, and both scopes are the honest shape of the question rather than caution:
 *  - **Linux only.** `/proc/self/exe` is where the kernel states this, and there is no second place.
 *  - **`binary` and `packaged` only.** Those two ship one file and no `bridge/` source; on a checkout
 *    the answer is already `bridgeStale`, whose comparison is over the source the process would
 *    re-read, and a rebuilt `bin/collie` there would raise both bands for one fact.
 *
 * One readlink and two `stat`s, and the monitor throttles it to the snapshot's cadence.
 */
function selfExeReplaced(): boolean {
  if (process.platform !== "linux") return false;
  if (installKind !== "binary" && installKind !== "packaged") return false;
  const link = readLinkOrNull(SELF_EXE);
  const installedPath = exePathOf(link);
  if (installedPath === null) return false;
  return exeReplaced({
    exeLink: link,
    exeInode: inodeOrNull(SELF_EXE),
    installedInode: inodeOrNull(installedPath),
    // Both are Linux-only fallbacks for a host that has no `/proc`, which this branch already has.
    installedMtimeMs: null,
    startedAtMs: null,
  });
}

/** Where Linux states which executable this process is running. */
const SELF_EXE = "/proc/self/exe";

function readLinkOrNull(p: string): string | null {
  try {
    return readlinkSync(p);
  } catch {
    return null;
  }
}

function inodeOrNull(p: string): number | null {
  try {
    return Number(statSync(p).ino);
  } catch {
    return null;
  }
}

// The restart command's facts (`bridge/instance-command.ts`), built once: the update card and the
// takeover log line print from the same lane. The bridge prints for a person whose shell it cannot see,
// so its line never leans on PATH (`onPath: false`); a packaged install says `collie`, its package owns PATH.
const restartLane: CommandLane = {
  instance: collieInstance,
  configDir: dirname(cfg.commandsFile),
  home: process.env.HOME?.trim() || homedir(),
  binary: stableBinaryOf(rootDir, HOST),
  onPath: false,
  platform: HOST.platform,
  packaged: installKind === "packaged",
};

const updateMonitor = new UpdateMonitor({
  repo: updateRepo,
  current: currentVersion,
  // The crew's reading of this machine, so the phone judges a crew run on the build the crew sees.
  // Only while a trust store exists: a solo instance's snapshot gains no field (§11).
  build: () => (trustStore.current() === null ? null : crewVersion),
  installKind,
  restartLane,
  // Named only where it is true: a packaged install under a prefix we recognise. Every other kind
  // takes Collie's own updater, and printing a package manager's command there would be a command
  // that does not apply. Resolved here, at boot, for the reason `installKind` is.
  packageCommand: installKind === "packaged" ? packageCommand(rootDir) : null,
  bootVersion,
  // Read from disk on each (throttled) snapshot: noticing that the files moved under this process is
  // the whole job, so this one must NOT be cached the way `bootVersion` is.
  liveVersion: () => collieVersion(rootDir),
  // The other half of restart-needed: the executable itself, for the package swap that moves no
  // version string (M17/02, the Arch pkgrel rebuild).
  exeReplaced: selfExeReplaced,
  startupStamp: bridgeStampSync(bridgeDir, rootDir),
  // With the operator's GitHub token when the env holds one (#254): the same three names, in the
  // same order, that `collie update` reads, so the banner and the verb share one budget.
  fetchTags: releaseReads.fetchTags,
  // The newest release's own reading (M27/06) — one small GET beside the tag list, from the same
  // repo the release links point at. It answers null for every release that published none.
  fetchReleaseReading: releaseReads.fetchReleaseReading,
  // Both ends of a link change: what this build speaks, and whether this machine is in a crew at
  // all. The mode was resolved above, at boot, from what the enrolment gate left on disk.
  crewProtocol: CREW_PROTOCOL_VERSION,
  crewMode: () => crew.mode,
  bridgeStamp: () => bridgeStampSync(bridgeDir, rootDir),
  store: updateStore,
  now: Date.now,
  // The `updates` notify pref is the off-switch — update pushes bypass snooze, so this is their gate.
  updatesEnabled: () => notifyPrefs.current().updates,
  // Read from disk on every snapshot, never cached: the file is written by the DETACHED UPDATER, a
  // different process, and noticing its transitions is the whole job (M15/04). Reading it here is
  // also what makes a bridge restarted BY an update resume reporting that run at startup instead of
  // saying nothing happened.
  runState: () => readUpdateRun(cfg.stateDir),
  // What this version changed (1.21.1), from the CHANGELOG.md that ships beside package.json in every
  // checkout and payload. Read on the first Updates page open, once; no network.
  currentNotes: currentNotesReader(rootDir, currentVersion, githubReleaseUrl(updateRepo, currentVersion)),
  // This machine's release line (M60 spec 01), read off disk on every resolve so a switch through
  // `POST /api/update/line` is seen at once. A missing file is Stable with nothing rejected.
  lineOffer: (tags, installed) => lineReading(readUpdateLineSync(cfg.stateDir), tags, installed),
  // The line itself, read per status, so the card and the Crew page name it before any check has
  // succeeded (an offline machine, the rig's dead mirror), the same line the crew header carries.
  line: () => readUpdateLineSync(cfg.stateDir).line,
  // One push a DAY, naming every release folded into it — the digest decides that; this only renders it.
  notify: (versions, linkChange, urgent) =>
    void push.send({
      type: "update",
      tag: "collie:update",
      // No command in the body — the tap opens Settings (target below), and the update banner / linked
      // release page carry the location-independent Herdr actions. Keeps this off the cwd-dependent path.
      // The TITLE never moves, not even for an urgent release (ADR 0046): the notification is the same
      // kind of thing it always was, and what makes it urgent is the first sentence of the body.
      ...pushTitle("update.available"),
      body: updateDigestBody(currentVersion, versions, linkChange, urgent),
      target: "settings",
    }),
});

// ── The update ACTION's two spawns (M15/05) ──────────────────────────────────
// The bridge decides nothing about an update: it runs the operator's own verb and reads the
// operator's own preflight. Both are subprocesses, and a subprocess is index.ts's business — the
// same arrangement the mux adapters and the front door already have. `bridge/server.ts` sees three
// functions (`UpdateActionDeps`) and no `Bun.spawn` at all.
//
// WHICH BINARY. `bin/collie` in the checkout when there is one — that is what the operator's own
// `collie update` would run, and on a compiled install it is exactly `process.execPath`. The
// fallback matters for the source-mode bridge (`bun bridge/index.ts`), where `execPath` is Bun
// itself: there, with no compiled binary present, there is nothing honest to spawn, and the route
// answers 503 rather than shelling out to something that is not Collie.
const collieBinary = collieBinaryOf(rootDir);
const canRunUpdate = existsSync(collieBinary);
// How long `collie update --check --json` may take before the bridge stops waiting. It asks git for
// the remote's tags over the network, so it is not instant; past this, "no report" is the answer,
// which REFUSES an update rather than allowing one.
const PREFLIGHT_TIMEOUT_MS = 30_000;
// How long a PEER waits for a forced re-run before answering its lead with what it already holds
// (§19). Under the lead's own `UPDATE_ON_DEMAND_POLL_TIMEOUT_MS`, because the lead answers the phone
// regardless past that, and well under `PREFLIGHT_TIMEOUT_MS`, because a peer that blocks its
// lead's sweep is a peer the phone renders as unreachable.
const FRESH_PREFLIGHT_WAIT_MS = 3_000;
/**
 * Run one `collie update --check --local --json` and hand back its stdout.
 *
 * Extracted so the cached read below and the peer's own follow (M16/04) take the SAME subprocess
 * shape, the same timeout and the same log line — a second spawn with its own opinion about any of
 * the three would be a second answer to "what does a preflight cost here".
 */
async function runPreflight(command: readonly string[]): Promise<{ readonly stdout: string }> {
  // `--local`: this instance only. The card updates the lead alone (ADR 0016), and the member
  // walk would run over an SSH agent this service does not have — see `preflightCommand`.
  const child = Bun.spawn([...command], {
    cwd: rootDir,
    stdout: "pipe",
    // Piped, never ignored: when the report cannot be read, git's own words on this stream are
    // the only thing that says why, and a service log is where the operator looks.
    stderr: "pipe",
    stdin: "ignore",
  });
  const timer = setTimeout(() => child.kill(), PREFLIGHT_TIMEOUT_MS);
  try {
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    // A RED preflight exits non-zero and still prints a perfectly good report, so the exit code is
    // deliberately not consulted for the ANSWER: the document is the answer, and its absence is
    // the failure. It is consulted for the LOG, below, and only there.
    const code = await child.exited;
    const unreadable = parsePreflightReport(stdout) === null;
    if (unreadable || (code !== 0 && stderr.trim() !== "")) {
      const tail = stderr.trim().split("\n").slice(-5).join(" / ");
      console.warn(
        `[update] preflight exited ${code}${unreadable ? " with no readable report" : ""}${tail === "" ? "" : `: ${tail}`}`,
      );
    }
    return { stdout };
  } finally {
    clearTimeout(timer);
  }
}

const preflightCache = new PreflightCache({
  now: Date.now,
  run: () => runPreflight(preflightCommand(collieBinary)),
});

/**
 * How long the bus probe may take. Synchronous, because the launch is: a wedged D-Bus is the one
 * failure that must not park the event loop, and a manager that cannot answer inside this bound is
 * one a `systemd-run` handoff would not have survived either.
 */
const SYSTEMD_PROBE_TIMEOUT_MS = 2_000;

/**
 * The whole time the launch may spend asking the manager, the first pass above included. A first
 * pass that found nothing is asked again ONCE, awaited, with what is left of this (1.28.1 rehearsal
 * d-B: a wedged bus answered in 3 s, against the 2 s limit, and was read as "no manager"). Under the
 * update route's own hold on the connection (`UPDATE_ROUTE_BUDGET_S` in `server.ts`) with room for
 * the forced preflight, and under the phone's 20 s mutation deadline in the common case.
 */
const SYSTEMD_PROBE_BUDGET_MS = 8_000;

/**
 * Can this process ask the systemd user manager for a transient unit — and, when only the derived
 * session dir reaches it, what must the spawned `systemd-run` client carry?
 *
 * The bridge's half of `cli/lifecycle.ts`'s question, asked through the same predicate
 * (`bridge/systemd-user.ts`). It used to be `Bun.which("systemd-run") !== null` alone, and that is
 * how the phone's update tap came to spawn a client that printed "Failed to connect to bus" and
 * died without ever creating a unit: a Herdr plugin's environment carries no login shell, and
 * `XDG_RUNTIME_DIR` can be a live-but-wrong value (WSLg's) that no user manager answers on.
 */
function systemdSessionFirstPass(): SystemdUserSession {
  return systemdUserSession(
    (envAdd) => {
      if (Bun.which("systemctl") === null) return { found: false, code: 127 };
      try {
        const r = Bun.spawnSync(["systemctl", "--user", "show-environment"], {
          env: { ...process.env, ...envAdd },
          stdout: "ignore",
          stderr: "ignore",
          timeout: SYSTEMD_PROBE_TIMEOUT_MS,
          killSignal: "SIGKILL",
        });
        const timedOut = r.exitedDueToTimeout === true;
        return { found: true, code: timedOut ? 124 : (r.exitCode ?? 124) };
      } catch {
        return { found: false, code: 127 };
      }
    },
    process.env,
    process.getuid?.() ?? 0,
  );
}

/**
 * One `systemctl --user show-environment`, awaited and killed at `deadline` (an epoch ms). The
 * patient pass's probe: the same command and the same environment layering as the first pass, as a
 * child the event loop waits on instead of a `spawnSync` that would freeze every other request.
 */
async function probeSystemctlUntil(
  envAdd: Readonly<Record<string, string>> | null,
  deadline: number,
): Promise<{ found: boolean; code: number }> {
  if (Bun.which("systemctl") === null) return { found: false, code: 127 };
  const left = deadline - Date.now();
  if (left <= 0) return { found: true, code: 124 };
  let child;
  try {
    child = Bun.spawn(["systemctl", "--user", "show-environment"], {
      env: { ...process.env, ...envAdd },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
  } catch {
    return { found: false, code: 127 };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, left);
  try {
    const code = await child.exited;
    return { found: true, code: timedOut ? 124 : code };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * {@link systemdSessionFirstPass}, then, when it reached no manager and `systemd-run` is on disk, ONE
 * more pass with the rest of {@link SYSTEMD_PROBE_BUDGET_MS}, awaited. Without `systemd-run` a second
 * answer could not change the plan, so it is not asked. A host with no user manager fails both
 * passes in milliseconds ("Failed to connect to bus"); only a manager that is slow pays the wait.
 */
async function systemdSessionForLaunch(): Promise<SystemdUserSession> {
  const deadline = Date.now() + SYSTEMD_PROBE_BUDGET_MS;
  const first = systemdSessionFirstPass();
  if (first.reachable || Bun.which("systemd-run") === null) return first;
  return systemdUserSessionAsync((envAdd) => probeSystemctlUntil(envAdd, deadline), process.env, process.getuid?.() ?? 0);
}

/**
 * Whether this bridge is the process of its own systemd unit (`collie.service`, `collie-<instance>
 * .service`): read off `/proc/self/cgroup` by `insideOwnUnit`, which says why that file and not
 * `INVOCATION_ID`. No file (macOS, Windows) reads as not supervised.
 */
function bridgeInsideOwnUnit(): boolean {
  if (HOST.platform !== "linux") return false;
  let cgroup: string | null;
  try {
    cgroup = readFileSync("/proc/self/cgroup", "utf8");
  } catch {
    cgroup = null;
  }
  return insideOwnUnit(cgroup, `collie${instanceSuffixOf(collieInstance)}`);
}

/**
 * Start the detached updater. **The one spawner in this process** — the phone's button takes it, and
 * so does a peer following its lead (M16/04), because two spawners would be two answers to "what
 * does an update do on this machine".
 *
 * `toTag` is what makes the peer's path one exact release rather than "the highest of my major", and
 * `runId` is what puts the run's id into `<state dir>/update.json`, so a member that rolls back can
 * key its "not twice in this run" memory on it. Verification is inherited whole: `collie update` on
 * a binary install checks the release manifest and this platform's `sha256`, and on a checkout
 * fetches `refs/tags/<tag>` explicitly. Nothing here adds a second mechanism.
 */
const startDetachedUpdate = async (a: {
  major: boolean;
  runId: string;
  toTag?: string | null;
  rollback?: boolean;
  downgrade?: boolean;
  line?: ReleaseLine | null;
}): Promise<UpdateStartResult> => {
  // One probe, two answers: whether the systemd tier may be taken, and the session variables the
  // `systemd-run` client needs when only the derived default reached the manager.
  const session = await systemdSessionForLaunch();
  const hasSystemdRun = Bun.which("systemd-run") !== null && session.reachable;
  // A bridge that IS its unit's process and cannot reach the manager starts nothing: the `setsid`
  // runner would stay in this cgroup and be stopped with the service by its own restart (1.28.1
  // rehearsal d-B). Answered before the runner log is opened, so nothing on disk moves.
  const refusal = updateLaunchRefusal({ platform: HOST.platform, hasSystemdRun, supervised: bridgeInsideOwnUnit() });
  if (refusal !== null) {
    console.warn("[update] not started: this bridge runs as its systemd unit and the user manager did not answer");
    return { ok: false, reason: apiError(refusal).error, refusal };
  }
  const plan = updateStartCommand({
    platform: process.platform,
    binary: collieBinary,
    major: a.major,
    rollback: a.rollback === true,
    downgrade: a.downgrade === true,
    line: a.line ?? null,
    stamp: String(Date.now()),
    hasSystemdRun,
    hasSetsid: Bun.which("setsid") !== null,
    runId: a.runId,
    toTag: a.toTag ?? null,
    mirror: mirrorValue(process.env),
    env: process.env,
    // The folder this bridge reads its config from, so the runner resolves this instance and no other.
    configDir: dirname(cfg.commandsFile),
    envAdd: session.envAdd,
  });
  // THE RUNNER'S OWN OUTPUT IS KEPT (#283): a runner that dies before it writes a run record used to
  // leave nothing behind at all.
  const log = openRunnerLog(cfg.stateDir, `${new Date().toISOString()} ${plan.command.join(" ")}`);
  return launchUpdateRunner(plan, {
    cwd: rootDir,
    // The plan's env is a LAYER, never a replacement: every other tier and every other variable
    // keep the environment this process has. Only the systemd client ever gets one.
    spawn: (command, options) =>
      Bun.spawn(
        command,
        options.env === undefined ? options : { ...options, env: { ...process.env, ...options.env } },
      ),
    log,
  });
};

/**
 * An opaque run id. Random, never a timestamp: two confirms inside one millisecond would collide,
 * and an id that reads as a clock claim on the wire is an id somebody will compare.
 */
const newRunId = (): string => crypto.randomUUID();

/**
 * The lead's turn queue (§20, M16/04) — in memory, never persisted, and built on every lead whether
 * or not it has peers. A restart re-derives it: §18.9's argument for `lastDialledAt` applies
 * unchanged, because a persisted turn would survive the restart it is meant to describe.
 */
const updateTurns = new UpdateTurns();

const updateAction = canRunUpdate
  ? {
      preflight: (force?: boolean) => preflightCache.get(force),
      lockHeld: () => updateLockHeld(cfg.stateDir),
      // The per-install lock another instance of this install holds (`bridge/install-lock-file.ts`).
      lockHolder: () => {
        const held = installLockHolderOnDisk(restartLane.home, installRootOf(rootDir, HOST), { self: process.pid });
        return held === null ? null : installLockSentence(held);
      },
      newRunId,
      start: startDetachedUpdate,
      // A heal's record lands within a second of the start; the answer names it (R4). Two seconds at most.
      startedRunWaitMs: 2_000,
      // The phone's rollback (M60 spec 01): the same spawn, verb `update --rollback --run-id`.
      rollback: (a: { runId: string }) => startDetachedUpdate({ major: false, runId: a.runId, rollback: true }),
      // "Go back now" (M60 spec 01): the one person-started downgrade, to the monitor's Stable target.
      back: (a: { runId: string; to: string }) =>
        startDetachedUpdate({ major: false, runId: a.runId, toTag: `v${a.to}`, downgrade: true }),
      beginCrewRun: (a: { runId: string; to: string }) => {
        updateTurns.begin(a.runId, a.to, Date.now());
        // §20's FIRST immediate sweep: the operator has confirmed, so the first turn goes out on a
        // sweep of its own rather than waiting out the idle cadence.
        crewLead?.resweep();
      },
    }
  : undefined;

// ── The peer's own preflight, on the monitor's cadence (M16/03) ──────────────
// A peer answers the crew's update question for ITSELF, over the link its lead already polls
// (CREW_PROTOCOL.md §19). The answer is this very cache, refreshed on the two timers below and read
// — never run — by the crew route. So there is no third timer, no second subprocess shape and no
// SSH: the six hours a background fact deserves, plus the lead's `X-Crew-Preflight: fresh` for the
// moment an operator is actually looking at the page.
const freshPreflightGate = new FreshPreflightGate({ now: Date.now });
const updateTick = () =>
  updateCadenceTick({
    isPeer: crew.mode === "peer",
    checkRelease: () => void updateMonitor.checkRelease(),
    // A no-op on an install with no compiled binary to run: there is nothing honest to spawn there,
    // and the field this would refresh is simply omitted (which the lead reads as unknown).
    refreshPreflight: () => {
      if (canRunUpdate) void preflightCache.get();
    },
  });

// First check delayed (don't probe mid-boot); then every few hours. unref() so neither timer holds
// the process open; both cleared on shutdown.
const updateFirstCheck = setTimeout(updateTick, UPDATE_FIRST_DELAY_MS);
updateFirstCheck.unref();
const updateTimer = setInterval(updateTick, UPDATE_INTERVAL_MS);
updateTimer.unref();

// The anonymous install ping (M86 spec 01, bridge/telemetry.ts): one tiny POST a day at most, to
// Collie's own endpoint, and nothing at all when any off switch says so. The state file is settled
// here at boot (an off ping keeps no ID), the first check comes ten minutes in and then every hour,
// and each tick only asks `shouldSend`. Both timers are unref()ed and cleared on shutdown.
const telemetry = createTelemetry({
  stateDir: cfg.stateDir,
  env: process.env,
  origin: telemetryOrigin(process.env, configLayer),
  version: crewVersion,
  installKind: installKind,
  line: () => readUpdateLineSync(cfg.stateDir).line,
  // Read at ping time. A peer (a member, or a deputy that is not the lead) is a member in the ping.
  crewMode: () => crew.mode,
  // A trouble signal names a local pane; its row is `linked` when the pane read would say `linked: true`
  // (`paneIsLinked`, bridge/surface/path.ts: the one reader for the ping and the pane read).
  linked: (where) => paneIsLinked(where.session ?? registry.get()?.name ?? "", where.paneId),
  now: Date.now,
  fetch: (url, init) => fetch(url, init),
  os: HOST.platform,
  arch: process.arch,
  warn: (line) => console.warn(`[telemetry] ${line}`),
  log: (line) => console.log(`[telemetry] ${line}`),
});
telemetry.observe();
const telemetryFirstTick = setTimeout(() => void telemetry.tick(), TELEMETRY_FIRST_DELAY_MS);
telemetryFirstTick.unref();
const telemetryTimer = setInterval(() => void telemetry.tick(), TELEMETRY_INTERVAL_MS);
telemetryTimer.unref();

/**
 * What this collie publishes beside its snapshot body when its lead polls it (§19).
 *
 * `fresh` is the lead's request for a re-read, honoured at most once per `PREFLIGHT_TTL_MS` and
 * bounded by {@link FRESH_PREFLIGHT_WAIT_MS} — past which this answers with what it already holds
 * and an `asOf` that says how old that is. **Never a fabricated green**, and never a wait that can
 * cost the lead its strict poll budget (§10.1).
 */
/**
 * The peer's own follow (§20, M16/04): it levels itself to the release its lead states, once its own
 * eight guards say so.
 *
 * `undefined` unless this collie is a PEER with a binary it could run — a lead follows nobody, and a
 * checkout with nothing compiled has nothing honest to spawn. It arms no timer: the router hands the
 * headers over as they arrive on the sweep its lead already makes.
 */
const crewFollower =
  crew.mode === "peer" && canRunUpdate
    ? new CrewFollower({
        installKind,
        self: () => ({ version: crewVersion, self: trustStore.current()?.self.memberId ?? "" }),
        // Re-read on every decision, never captured: it IS the memory, and the record on disk is
        // what survives this machine's own restart.
        run: () => readUpdateRun(cfg.stateDir),
        // The Edge builds this member rolled back from (ADR 0110), never taken again.
        rejected: () => readUpdateLineSync(cfg.stateDir).rejected,
        // ONE subprocess answers guards 6 and 8: `--to-tag` turns the `upstream` check into "does
        // this exact release resolve here, and may this install take it", resolved through
        // `listTags()` / `anonymousTagUrl()` over anonymous HTTPS with no credential.
        preflight: async (tag, how) =>
          parsePreflightReport(
            (
              await runPreflight([
                ...preflightCommand(collieBinary),
                "--to-tag",
                tag,
                ...(how?.down === true ? ["--downgrade"] : []),
                ...(how?.line === undefined ? [] : ["--line", how.line]),
              ])
            ).stdout,
          ),
        start: (a) => {
          followLeadLine(a);
          return startDetachedUpdate({
            major: false,
            runId: a.runId,
            toTag: a.tag,
            downgrade: a.down === true,
            line: a.line ?? null,
          });
        },
      })
    : undefined;

/**
 * THE CREW FOLLOWS THE LEAD ON BOTH LINES (M60 spec 01, ADR 0110). A member that follows takes its
 * lead's line for its own, so its own Updates page and its next follow agree with the crew. A step
 * after the lead's rollback also marks the Edge build this member leaves as rejected, as the lead's
 * own rollback did. A lead older than the line header sends none, and nothing is written.
 * Best-effort: a failed write must not stop the follow.
 */
function followLeadLine(a: { readonly line?: ReleaseLine; readonly step?: LeadStep }): void {
  if (a.line === undefined) return;
  try {
    const before = readUpdateLineSync(cfg.stateDir);
    const moved = withLine(before, a.line, Date.now());
    const record = a.step === "rollback" ? afterRollback(moved, crewVersion, Date.now()) : moved;
    if (record !== before) writeUpdateLine(diskWriter, cfg.stateDir, record);
  } catch (err) {
    console.warn(`[crew] follow: could not take the lead's release line (${String(err)})`);
  }
}

/** The release the lead last stated on a sweep, or null when it stated none yet (walky talky's `--wake` check). */
let heardLeadRelease: string | null = null;

/**
 * A durable peer names a lead too old to show its panes properly (M50 spec 14, bridge/durable/old-lead.ts).
 * Any peer that runs a durable program counts, as the primary or as a source beside its terminal mux
 * (M55). `undefined` on every other machine: a lead, a solo instance, or a peer that runs no program.
 */
const oldLead = crew.mode === "peer" && runsPrograms ? new OldLeadNotice() : undefined;

/** The lead's two follow headers, handed to whichever of the follower and the old-lead notice exist. */
const onFollow =
  crew.mode !== "peer" && crewFollower === undefined && oldLead === undefined
    ? undefined
    : (a: { readonly leadRelease: string | null; readonly turn: string | null; readonly leadLine?: string | null }): void => {
        // Walky talky reads it too (`memberRouteRemote`): a lead below 1.26.1 cannot take `--wake`.
        if (a.leadRelease !== null) heardLeadRelease = a.leadRelease;
        oldLead?.observe(a.leadRelease);
        crewFollower?.observe(a);
      };

async function updatePreflightReport(fresh: boolean) {
  if (!canRunUpdate) return null;
  if (fresh && freshPreflightGate.admit()) {
    await Promise.race([
      preflightCache.get(true),
      new Promise<void>((resolve) => setTimeout(resolve, FRESH_PREFLIGHT_WAIT_MS)),
    ]);
  }
  const held = preflightCache.peek();
  return held === null ? null : peerPreflightWire(held.report, held.at);
}

// The multiplexers this build can drive. Built once — the map is derived from each factory's own
// name, so a key can never drift from the adapter it resolves to.
const muxRegistry = buildMuxRegistry();

// Say what this collie drives, once, before anything dials it. A reachable multiplexer used to be
// silent — the log named one only when it could not be reached — so `collie logs` could not answer
// the first question a tmux or zellij operator asks (docs/multiplexers.md → "Did it work?").
console.log(`[bridge] mux: ${describeMux(muxRegistry, cfg.mux, cfg.muxEndpoint)}`);
if (cfg.muxPickedBecause !== "") console.log(`[bridge] mux: no COLLIE_MUX, so ${cfg.mux}: ${cfg.muxPickedBecause}`);
if (cfg.muxNotPickedBecause !== "") console.log(`[bridge] mux: no COLLIE_MUX, so ${cfg.mux}: ${cfg.muxNotPickedBecause}`);
// And each program beside it, one line each, from the source's own settings. Never the token.
for (const source of programs.others) {
  console.log(`[bridge] program "${source.name}": ${DURABLE_MUX}, ${describeDurableTarget(sourceTransportEnv(source))}`);
}

// Are the agent's own hooks installed (M11/02)? Probed through `cli/hooks.ts`'s definition of
// "installed", cached for a few seconds, and shared by every session: it is a property of this HOST,
// not of one herd. It is what decides whether a blind adapter's beacon capabilities are lifted —
// never whether a beacon happens to be on disk, which would make the declaration flicker.
const hooksInstalled = hooksInstalledProbe({ home: homedir(), env: process.env });
// The git binary, found once at start: whether this host can make a worktree (bridge/worktree-add.ts)
// is a fact about git and the multiplexer's `createSpace`, never about a multiplexer verb (M81).
const worktreeGit = await gitBinary();

/**
 * The adapter, with agent beacons around it when the multiplexer cannot see agents, or cannot see
 * their sessions, on its own.
 *
 * A multiplexer that reports the agent and its session from its own wire is left ALONE — it has the
 * stronger source of truth, and the decorator refuses to wrap it anyway (bridge/beacon/decorate.ts).
 * The condition is the decorator's own, read from the caller's side: it refuses exactly an adapter
 * that declares `agentSessionRef`, and one that declares only `agentDetection` gets the session ref
 * alone.
 */
function withBeaconsIfBlind(adapter: MuxAdapter, target: MuxTarget): MuxAdapter {
  const matcher = factoryFor(muxRegistry, adapter.mux)?.beaconMatcher?.(target);
  // Herdr has a matcher too since M56 spec 11, for the hook edges, but it sees agents and their sessions
  // on its own wire: the decorator wraps only an adapter that cannot see a session. One that names its
  // agent but not the session (herdr-core, M74 spec 04) is wrapped in session-only mode.
  const needsSession = matcher !== undefined && !adapter.capabilities.supports.agentSessionRef;
  const seeing = needsSession ? withAgentBeacons(adapter, beaconReader(cfg.stateDir), { matcher, hooksInstalled }) : adapter;
  // The hint tier sits OUTSIDE the decorator, so it reads the DECORATED declaration and retires
  // itself the moment that declaration says agents are visible (M11/05). Applied to every adapter,
  // including one that was never decorated: it suppresses itself there for the same reason.
  return withAgentHints(seeing, { hooksInstalled });
}

// ── Per-session runtime factory ──────────────────────────────────────────────
// One mux adapter + StateEngine + EventPoker + NotificationCoordinator per herd session. The
// registry calls this for the primary at construction and for each session discovered later. Push,
// snooze, notify-prefs, the audit log and the uploads dir stay process-global (shared here).
//
// THE ADAPTER IS BUILT THROUGH THE MUX REGISTRY and this is the only place that happens. `COLLIE_MUX`
// picks it and defaults to Herdr, so a deployment that sets nothing behaves exactly as it always has.
// The endpoint fork is the one thing this site knows: Herdr's endpoint IS the discovered session
// socket, and every other adapter is told where it lives by its own `COLLIE_MUX_ENDPOINT_<NAME>`
// (config.ts). Both per-adapter knobs ride the target's OPAQUE options — which local dialer opens a
// filesystem-path endpoint is Herdr's question, where the tmux binary is, is tmux's, and the registry
// reads neither key.
//
// A PROGRAM SESSION (M55) is the one other branch: its adapter is the durable one, built from its own
// source entry (bridge/sources.ts) and never from `process.env`, with its log in its own folder,
// `<stateDir>/durable/<source>/`. Everything after the adapter is the same wiring for both.
/** One session's adapter, the target it was built for, and, for a program, what its card reads. */
interface BuiltAdapter {
  readonly adapter: MuxAdapter;
  readonly target: MuxTarget;
  readonly probe?: ProgramProbe;
  /** A program's structured state and its two writes, for the structured driver (M56 spec 14). */
  readonly structured?: ProgramPort;
}

/** The adapter for one terminal session, exactly as every session was built before programs. */
function terminalAdapter(socketPath: string): BuiltAdapter {
  const target: MuxTarget = {
    endpoint: cfg.mux === DEFAULT_MUX ? socketPath : cfg.muxEndpoint,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    options: {
      [HERDR_DIAL_MODE_OPTION]: cfg.dialMode ?? "auto",
      [TMUX_BINARY_OPTION]: cfg.tmuxBin,
      [ZELLIJ_BINARY_OPTION]: cfg.zellijBin,
      [TERN_BINARY_OPTION]: cfg.ternBin,
      [REX_BINARY_OPTION]: cfg.rexBin,
    },
  };
  return { adapter: createMux(muxRegistry, cfg.mux, target), target };
}

/** The adapter for one program, and what its session card reads off it. */
function programAdapter(source: DurableSource): BuiltAdapter {
  const logDir = sourceLogDir(cfg.stateDir, source.name);
  const target: MuxTarget = { endpoint: "", timeoutMs: DEFAULT_TIMEOUT_MS, options: { [DURABLE_LOG_DIR_OPTION]: logDir } };
  const program = createDurableMux(sourceTransportEnv(source), target.options);
  return { adapter: program, target, probe: { phase: () => program.phase(), hostName: () => program.hostName(), versionRefusal: () => program.versionRefusal() }, structured: program };
}

// The machine-wide pane locks (M102 spec 16): one folder for every bridge of this user (pane-lock.ts
// `paneLockDir`), one lock object per multiplexer scope in this process. No folder: each session keeps
// its in-memory lock alone, and the start says so once.
const paneLockFolder = paneLockDir();
const paneLocks = new Map<string, PaneLockFiles | null>();
function sharedPaneLock(scope: string): PaneLockFiles | null {
  if (paneLockFolder === null) return null;
  if (!paneLocks.has(scope)) paneLocks.set(scope, openPaneLock({ dir: paneLockFolder, scope, log: (line) => console.log(line) }));
  return paneLocks.get(scope) ?? null;
}
if (paneLockFolder === null) console.log("[pane-lock] no runtime folder: each bridge keeps its own pane lock only");

// The Send Protocol's request store (M56 spec 05), one for the bridge, under the state directory.
// Created only with the flag on, so an instance without it touches no new file. On start every request
// a previous run left unsettled ends `unknown` (a crash), and settled ones past a week are dropped.
const sendStore = cfg.sendProtocol ? new RequestStore(join(cfg.stateDir, "sends"), undefined, crewVersion) : null;
if (sendStore !== null) {
  const recovered = sendStore.recover(SendProtocol.crashReceipt);
  if (recovered.length > 0) console.log(`[send] ${String(recovered.length)} send request(s) left unsettled by the last run read as unknown`);
  const recoveredAsks = sendStore.recoverAsks(AskAnswerer.crashReceipt);
  if (recoveredAsks.length > 0) console.log(`[ask] ${String(recoveredAsks.length)} ask answer(s) left unsettled by the last run read as unknown`);
  sendStore.prune();
}
// The Surface counters (M56 spec 09): one ledger for the bridge, a day file under `<stateDir>/surface/`.
// Created with either flag, so an instance that computes no Surface touches no new file. It never
// blocks a send and never changes a verdict. Made before the hold queue, whose start counts expired sends.
const surfaceLedger = cfg.sendProtocol || cfg.surfaceShadow ? new SurfaceLedger(cfg.stateDir) : null;
// The blanked shape captures of refused sends, for Report a problem (ADR 0123 amendment 2026-11-25): one
// ring for the whole bridge, 8 entries, memory only, never a raw row.
const silhouetteRing = new SilhouetteRing();
// The hold queue (M56 spec 15): a send the harness cannot take during its turn waits here, one file per
// request under `<stateDir>/held/`, and is replayed on start. A request that was going out when the
// last run stopped was settled `unknown` above; its row ends with that, the text kept for a Resend.
const holdStore = sendStore === null ? null : new HoldStore(join(cfg.stateDir, "held"));
if (holdStore !== null && sendStore !== null) {
  const changed = SendProtocol.reconcileHolds(holdStore, sendStore);
  // A request whose budget ran out while the bridge was down ends at its own expiry, never at the first poll (issue 740).
  const expired = SendProtocol.expireHoldsOnStart(holdStore, sendStore, Date.now(), surfaceLedger ?? undefined);
  if (expired.ended.length > 0) console.log(`[send] hold queue: ${String(expired.ended.length)} request(s) ran out their budget while the bridge was down, ended expired: ${expired.ended.join(", ")}`);
  if (expired.dropped.length > 0) console.log(`[send] hold queue: ${String(expired.dropped.length)} expired row(s) past the keep window dropped, not replayed: ${expired.dropped.join(", ")}`);
  const waiting = holdStore.list().filter((entry) => entry.state === "held").length;
  if (changed > 0 || waiting > 0) console.log(`[send] hold queue replayed: ${String(waiting)} held, ${String(changed)} row(s) settled after the last run`);
}
// Walky talky's last word before a held send goes out (M62 spec 02), set once its service exists below:
// a message meant for a pane instance that is gone never reaches the pane that took its id.
let walkyReleaseCheck: ((requestId: string, session: string, paneId: string) => boolean) | null = null;
// The hook edges (M56 spec 11): the harness's own hook writes one file per event into
// `<stateDir>/edges/`, and this router places each on one pane of a terminal session. Built with the
// Surface, so an instance that computes no Surface takes no edge. Each session that can take edges
// adds its target in `makeSession`; the router reads only the targets of sessions still registered.
const edgeTargets = new Map<string, HoldTarget>();
// The local door's pane guard (ADR 0181): every session's panes as the adapter's beacon matcher places a
// marker on them, with or without hook edges, so the guard sees every pane the bridge drives.
const doorTargets = new Map<string, DoorTarget>();
// This bridge's hook target file (bridge/beacon/hook-targets.ts): written once the router takes
// edges, kept on each liveness tick, removed on a clean stop.
let hookTarget: HookTargetRegistration | null = null;
const edgeRouter =
  surfaceLedger === null
    ? null
    : new EdgeRouter({
        spool: fileEdgeSpool(cfg.stateDir),
        store: fileSourceStore(cfg.stateDir),
        keep: () => hookTarget?.keep(),
        liveness: procBeaconLiveness(),
        // An agent a viewer in the pane's foreground hosts (surface/relay.ts) is placed through its parents.
        table: procProcessTable(),
        targets: () => {
          const live = new Set(registry.ordered().map((runtime) => runtime.name));
          return [...edgeTargets].filter(([name]) => live.has(name)).map(([, target]) => target);
        },
        // A dropped edge counts under its own harness, with no version: no pane named one.
        onDrop: (record) => surfaceLedger.edge({ harness: record?.harness ?? "-", version: "-", profileId: "-", status: "-" }, "dropped"),
        // Another agent process writes this pane's edges (a background session whose viewer holds the
        // pane): the pane's part may not be the process that runs the agent, so its sends take the screen.
        onForeign: (pane, pid, ended) => insideHub?.noteForeignEdge(pane, pid, ended),
      });
// Hook-held permissions (M56 spec 12): the harness's permission hook connects to this bridge's local
// socket (`<stateDir>/hold/sock`, 0600 in a 0700 directory) and waits for a tap. Built with the edges
// and the Send Protocol, since the hold is placed like an edge and answered through the ask route. It
// takes the same targets as the edges; a session without an ask book answers no hold.
const holdServer =
  edgeRouter === null || sendStore === null
    ? null
    : new HoldServer({
        socketPath: holdSocketPath(cfg.stateDir),
        host: HOST,
        liveness: procBeaconLiveness(),
        // One audit line per hook request this bridge receives (M102 spec 14): placed, or dropped and why.
        record: (record) => audit.record(holdAuditEntry(record)),
        targets: () => {
          const live = new Set(registry.ordered().map((runtime) => runtime.name));
          return [...edgeTargets].filter(([name]) => live.has(name)).map(([, target]) => target);
        },
      });
// The inside wire (M99 spec 01, bridge/inside/WIRE.md): parts inside an agent program (a Claude Code
// mod, a pi extension) dial `<stateDir>/inside/sock` and bind to their pane through the same placement
// as a hook edge. Built with the edges, since it places on the same targets. Opt-in: the socket opens
// only while a harness is linked (`collie harness link`, M99 spec 09), or when `COLLIE_INSIDE=on` says so;
// `COLLIE_INSIDE=off` is the kill switch (`bridge/inside/gate.ts`). Closed, no part can bind and every
// send, ask and WalkyTalky message keeps the screen path. A link made while the bridge runs opens the
// socket at the next read of the link records; an unlink turns the data road off at the next read.
const insideLinked = linkReader(() => linkedHarnesses(process.env, homedir(), realFiles).length > 0);
/** Whether the inside wire is on now: the override, else a link. */
const insideOn = (): boolean => insideWanted(cfg.inside, insideLinked());
const insideGateState = insideGate({ setting: cfg.inside, linked: insideLinked(), edges: edgeRouter !== null, platform: HOST.platform });
const insideHub =
  (insideGateState !== "open" && insideGateState !== "unlinked") || edgeRouter === null
    ? null
    : new InsideHub({
        registry: new PartRegistry(),
        queue: new CommandQueue(),
        place: (hello) => {
          const live = new Set(registry.ordered().map((runtime) => runtime.name));
          return placeHello(hello, [...edgeTargets].filter(([name]) => live.has(name)).map(([, target]) => target), procBeaconLiveness(), {
            agentPid: (agentSession) => edgeRouter?.pidOfAgentSession(agentSession),
          });
        },
      });
/** Whether a pane is linked: the pane read, the install ping's trouble rows and its tally all read this one function. */
const paneIsLinked = paneLinkedReader({ enabled: insideOn, hub: insideHub });
const insideServer = insideHub === null ? null : new InsideServer({ socketPath: insideSocketPath(cfg.stateDir), hub: insideHub });
/** What the inside hub reaches of each session, set by `makeSession` (M99 specs 03 and 04). */
interface InsideSession extends PartAskSession {
  readonly wake: WakeSink;
  readonly send: SendProtocol | undefined;
}
const insideSessions = new Map<string, InsideSession>();
const partAsks = insideHub === null ? null : new PartAsks({ sessionOf: (session) => insideSessions.get(session), enqueue: (address, command) => insideHub.enqueue(address, command) });
const partQuestions = insideHub === null ? null : new PartQuestions(insideHub);
insideHub?.listen({
  // A permission of a part is today's hold (spec 04), a question an ask of its own, while the wire is on.
  ask: (part, ask) => (insideOn() ? (partAsks?.ask(part, ask) ?? partQuestions?.ask(part, ask)) : { wait: false }),
  gone: (part) => {
    partAsks?.gone(part.partId);
    partQuestions?.gone(part.partId);
  },
  // An answer command ended: its hold settles from the part's own word (spec 04, review item 5).
  command: (entry) => partAsks?.command(entry),
  event: (part, event) => {
    const session = insideSessions.get(part.address.session);
    if (event.kind === "ask.close") {
      partAsks?.closed(part.partId, event.ask);
      partQuestions?.closed(part.partId, event.ask);
    }
    // A question that opened or closed changes the pane's row: read it again now, not at the next poll.
    if (event.kind === "ask.open" || event.kind === "ask.close") session?.wake.poke();
    // Wake and state, never an item (spec 04).
    if (session !== undefined && insideOn()) applyWake(session.wake, part.address.paneId, event, Date.now());
    // The part's turn end releases the pane's oldest held send now; the poll's own rules stay (spec 03).
    // So does its word that the box holds no draft any more: a WalkyTalky message held over the draft
    // goes now, once, and its run asks the draft state again before anything (spec 05, 2026-11-13).
    if (releasesHeld(event, insideHub?.turnOf(part.address, { anyAge: true }) ?? null)) void session?.send?.releaseOnTurnEnd(part.address.session, part.address.paneId);
  },
});


const sendVersions = new VersionCache();
/** The platform the harness profiles pick their keys by: `process.platform`, or `wsl` under WSL. Decided once, here. */
const SURFACE_PLATFORM = surfacePlatform({
  platform: HOST.platform,
  env: process.env,
  readProcVersion: () => {
    try {
      return readFileSync("/proc/version", "utf8");
    } catch {
      return null;
    }
  },
});
/**
 * The pane's agent version, one reader for the send path and the Surface shadow over one cache: of the
 * pane's own program when the pane's foreground read shows it, else of the PATH binary
 * (bridge/pane-binary.ts, ADR 0124). A binary the login PATH misses still names its version in the
 * send, the shadow, the report and the trouble count, and both keep one last answer per pane.
 * `sendProfile` is the send path's profile at that version.
 */
const paneProbe = procProbe();
const paneVersion = createPaneVersion({ versions: sendVersions, binaries: harnessBinaries, probe: paneProbe });
// The probe also reads the pane's agent environment: under WSL it narrows SURFACE_PLATFORM per pane.
const sendProfile = createPaneProfile({ versions: sendVersions, binaries: harnessBinaries, probe: paneProbe, platform: SURFACE_PLATFORM, paneVersion });

// The event bus (M105 spec 03): one per bridge. Every session's state engine feeds it below; the local
// API and the trick runner are its listeners (later parts). `bridgeId` and `walkyInstances` are declared
// further down and read only when a transition fires, after the first poll; a transition in the window
// before they exist is skipped by the source, never published with an invented id.
const eventBus = new EventBus({ machine: () => bridgeId.id });

// The reminder of open asks that rides on the prompt (.adr/0178, bridge/hill/remind.ts): which asks each turn
// handed out, paired with the pane's prompt edges, and the prompts the bridge typed. In memory: a restart
// forgets the turns, and the next prompt starts again. The asks' stamps (which conversation posted each, from
// which pane) are kept in `<stateDir>/asks/stamps.json` (.adr/0180), so an ended ask survives a restart.
const askReminders = new AskRemindBook(Date.now, new AskStamps(hillDir(cfg.stateDir)));
// Whether the process that last named an ask's conversation still runs (.adr/0180): the last reading per process.
const askProcesses = new AskProcessLiveness(procBeaconLiveness());
// Who owns an ask's pane's terminal (.adr/0180): the multiplexer's foreground read per session (Herdr, the
// core), and the process table (stopped processes, parent chains; Linux).
const askForeground = new AskForegroundBook();
const askAncestry = procAskAncestry();

// The host name a port's link may carry (ADR 0206, addendum "Counsel round"): a name of COLLIE_TAILSCALE_HOSTS only
// once it resolves to addresses this machine holds, checked off the event path. Until then ports show with no link.
// One proof for the bridge, started by the first session whose multiplexer reports signals (no other install looks
// a name up); each session's store reads it at its snapshot and hears when it changes.
const linkStores = new Set<WeakRef<PaneSignalStore>>();
const linkHost = new LinkHostProof({
  names: linkHostCandidates(cfg.tailscaleHosts),
  resolve: resolveAll,
  ownAddresses: hostInterfaceAddresses,
  setTimer: REAL_SIGNAL_TIMERS.setTimer,
  onChange: () => {
    for (const ref of linkStores) {
      const store = ref.deref();
      if (store === undefined) linkStores.delete(ref);
      else store.relink();
    }
  },
});

const makeSession: SessionFactory = (name, endpoint, isPrimary) => {
  const built = endpoint.kind === "program" ? programAdapter(endpoint.source) : terminalAdapter(endpoint.socketPath);
  const target = built.target;
  // The repo facts wrapper sits OUTSIDE the beacon and hint wrappers and is applied once, for every mux:
  // `repoRoot`, `isWorktree` and `folder` come from the space's folder on disk (M81/03), never a spawn.
  // The worktree capability sits just inside it, outside the beacon and hint wrappers: it reads their
  // declaration and lifts `createWorktree` from `createSpace` plus git (bridge/worktree-capability.ts).
  const facted = withRepoFacts(withWorktreeCapability(withBeaconsIfBlind(built.adapter, target), { git: worktreeGit }), { facts: (folder) => repoFactsOf(folder, nodeGitHeadDisk, homedir()) });
  // The pane signals (ADR 0206) sit OUTSIDE every other wrapper: they feed on the watch and decorate the
  // finished panes. One store per session, in memory only; an adapter that declares no signal is not wrapped.
  const signals = new PaneSignalStore({
    now: Date.now,
    kinds: facted.capabilities.paneSignals,
    mintId: mintClipboardId,
    // The tailnet addresses decide whether a bind is reachable; the link's name is only the PROVEN one.
    tailnet: { addresses: tailnetOf(cfg.tailscaleHosts).addresses },
    linkName: () => linkHost.current(),
    linkFamilies: () => linkHost.families(),
    ownPid: process.pid,
    // A bell marks the pane unseen in the ledger (ADR 0206); it never moves `activeAt`, so no push.
    onBell: (paneId) => activity.noteBell(name, paneId),
    // A quiet pane (`quietWhenDone`, ADR 0204) gets no bell mark, read off the newest snapshot (ADR 0206).
    quiet: (paneId) => {
      const now = engine.current();
      return (now.agents.find((a) => a.paneId === paneId) ?? now.shellPanes.find((a) => a.paneId === paneId))?.quietWhenDone === true;
    },
    // A program's notification goes to its own push (bridge/pane-notify.ts), built below with the sink.
    onNotification: (paneId, title, body) => void programPushes.notify(paneId, title, body),
  });
  if (signals.active) {
    linkStores.add(new WeakRef(signals));
    linkHost.start();
  }
  const herdr = withPaneSignals(facted, signals);
  askForeground.setRead(name, herdr.foregroundProcesses?.bind(herdr));
  const engine = new StateEngine(herdr, cfg.pollMs, {
    argvNames: museNames === undefined ? {} : { [ARGV_NAMED_AGENT]: museNames },
    titles: sessionTitles === null ? undefined : (pane) => sessionTitles.forPane(pane),
    order: () => orderStore.session(name),
    parents: { entries: () => parentStore.session(name), sweep: (live) => void parentStore.sweep(name, live) },
  });
  // Bus events from this session's transitions. The engine stops with its session, and so does this feed.
  attachSessionSource({
    engine,
    muxSession: name,
    machine: () => bridgeId.id,
    // Peek, never mint (security read 1, item 4): a pane with no token yet publishes nothing. Walky's own
    // tick (`walkyInstanceTimer`, every INSTANCE_TICK_MS) and the snapshot mint every pane's token.
    instanceOf: (session, paneId) => walkyInstances.peek(session, paneId),
    // Only for panes the local API's `sessions` lists (security read 2, item 4): the one predicate
    // reads.ts lists by, so no event names a shell pane or a trick session.
    listed: apiListedPane,
    publish: (input) => {
      eventBus.publish(input);
    },
    onError: (message) => console.warn(`[events] a transition in session "${name}" was not published: ${message}`),
  });
  // The install ping's usage tally (ping v3): which agent and multiplexer pairs ran in this session, and
  // whether a pane of the pair had a part bound (the data link). The ping keeps the pairs and drops the
  // panes again; it throttles itself and never throws into the poll.
  const usageMux = endpoint.kind === "program" ? DURABLE_MUX : cfg.mux;
  engine.onUpdate((s) =>
    telemetry.sessions({
      scope: name,
      mux: usageMux,
      panes: realAgentPanes(s.agents),
      linked: (paneId) => paneIsLinked(name, paneId),
    }),
  );

  // Event-poked polling: a long-lived watch on the multiplexer pokes an immediate re-poll on any
  // herd change, and while it's healthy the interval relaxes to the safety-net cadence. Events are
  // ONLY a poke — the snapshot poll stays the source of truth — so a missed one costs one interval,
  // not correctness. The fresh snapshot after any pane lifecycle change re-scopes the watch.
  // `attention` rides through the poker to the adapter's watch: an adapter that CENSUSES for topology
  // (zellij) tightens its cadence while a phone is plainly reading this collie, and one that pushes
  // ignores it entirely. The bridge's own poll cadence is NOT touched by this — that stays the
  // event-health question two lines below.
  const poker = new EventPoker(herdr, { attention: () => engine.attention() });
  poker.onPoke(() => engine.pokeNow());
  poker.onHealth((h) => engine.setCadence(h ? cfg.pollIdleMs : cfg.pollMs));
  engine.onUpdate((s) => poker.setAgentPanes(s.agents.map((a) => a.paneId)));

  // Activity bookkeeping. A status change stamps `activeAt` (the only thing that can make a pane
  // read as unseen); every successful poll reconciles the ledger against the panes that exist, which
  // seeds first sightings as already-seen and reaps closed ones. Reconciling covers bare shells too,
  // which the engine's agent-derived removal event never reports.
  trackActivity(engine, activity, name);

  // The branch of every pane's folder rides the same poll, fired and not awaited, for the cache
  // probe's reason below: a poll never waits on a disk read. The reader keeps its own clocks, so a
  // poll every 1.5 s is not a read every 1.5 s, and it never throws.
  // The space folders join it, so a space's own branch rides its view the same way (space-view.ts).
  engine.onUpdate(
    (s) => void gitHeads.refresh([...[...s.agents, ...s.shellPanes].map((p) => p.cwd), ...spaceFolders(s.workspaces)]),
  );
  // The project pictures ride it too, for the agent panes only: a picture replaces an agent's logo.
  engine.onUpdate((s) => void projectPictures.refresh(s.agents.map((p) => p.cwd)));

  // The prompt-cache probe rides the same poll, and for the reason the tracker's header gives:
  // `localSnapshot` is synchronous, so the disk read cannot happen at serialise time. It is fired and
  // not awaited — `onUpdate` is synchronous and a poll must never wait on a probe — and the tracker
  // itself never throws, so a rejected promise here is not a case that exists. Its own per-session
  // floor means a poll every 1.5 s does not become a read every 1.5 s.
  // The cache warning rides the same poll, one step behind the probe: `refresh` is awaited through its
  // own promise so the panes the warden judges already carry the reading this very tick produced (spec
  // 02's ordering, made mechanical). `refresh` never throws, so there is no rejection branch to write.
  // The tracker is ONE object for the whole bridge and every session runtime polls it with its own
  // panes, so each poll names its session: the reap then forgets only this session's departed panes
  // and never the other sessions' readings (bridge/cache/tracker.ts, § one tracker, many sessions).
  if (paneCache !== null) {
    const tracker = paneCache;
    const probeThenWarn = async (panes: readonly AgentView[]): Promise<void> => {
      await tracker.refresh(panes, { session: name });
      cacheWarden.tick(
        panes.flatMap((p) => {
          const pane = localWatchPane(p, isPrimary ? undefined : name, (key) => tracker.get(key));
          return pane === undefined ? [] : [pane];
        }),
      );
    };
    engine.onUpdate((s) => void probeThenWarn(s.agents));
  }
  // The session names ride the same poll, fired and not awaited; the engine reads them from memory on
  // the next one (bridge/session-titles.ts). `refresh` never throws.
  if (sessionTitles !== null) {
    engine.onUpdate((s) => void sessionTitles.refresh(s.agents, { session: name }));
  }
  if (todos !== null) {
    engine.onUpdate((s) => void todos.refresh(s.agents, { session: name }).catch(() => {}));
  }
  if (subagents !== null) {
    engine.onUpdate((s) => void subagents.refresh(s.agents, { session: name }).catch(() => {}));
  }
  engine.onUpdate((s) => void usage.refresh(s.agents, name).catch(() => {}));
  // The account windows ride the same poll (first reading, then every five minutes while a pane of the
  // harness is here) and a turn's end (a read starts at most once in five minutes per harness).
  // Neither waits on the read.
  engine.onUpdate((s) => accountWindows.observe(s.agents, name));
  engine.onTransition((agent, from, to) => {
    if (isTurnEnd(from, to)) accountWindows.poke(agent.agent);
  });

  // Background notifications on lifecycle transitions (foreground toasts are computed client-side by
  // diffing snapshots). Each session gets its own coordinator + notification slot: the primary keeps
  // the bare `collie:herd` tag (so pre-feature notifications don't orphan) and omits the session name
  // from the payload; every other session tags `collie:herd:<name>` and carries the name for deep-links.
  const clock: NotifyClock<ReturnType<typeof setTimeout>> = {
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (h) => clearTimeout(h),
  };
  // In peer mode this machine's own herd alerts are muted at the sink: the lead derives them from the
  // swept snapshot and owns the one phone registration (CREW_PROTOCOL.md §5). Nothing is deleted —
  // see herdPushGate. Solo and lead get `snooze` back by identity, so there is no crew tax here.
  const sink = makeNotifySink(push, herdPushGate(crew.mode, snooze), herdTagFor(isPrimary, name), {
    session: isPrimary ? undefined : name,
  });
  // A program's own notification (ADR 0206): off until the person turns on "Program notifications", one
  // slot per pane, three at once and then one a minute. The same mute gate, so peer mode pushes none.
  const programPushes = new ProgramNotifier({
    push,
    mute: herdPushGate(crew.mode, snooze),
    herdTag: herdTagFor(isPrimary, name),
    session: isPrimary ? undefined : name,
    enabled: () => notifyPrefs.current().program,
    nameOf: (paneId) => {
      const now = engine.current();
      const view = now.agents.find((pane) => pane.paneId === paneId) ?? now.shellPanes.find((pane) => pane.paneId === paneId);
      return view === undefined ? undefined : pushName(view);
    },
    // A pane with an agent Collie tracks gets Collie's own push when it waits or finishes: no program push too.
    isAgentPane: (paneId) => engine.current().agents.some((pane) => pane.paneId === paneId),
    now: Date.now,
  });
  engine.onRemove((paneId) => programPushes.forget(paneId));
  // What each blocked pane waits on, read from its journal on the poll, so its push can say it
  // (waiting-words.ts, ADR 0186). On by default; off when the config says `push_words = false`, when
  // transcripts are off, or in peer mode (the lead pushes for this machine, with no words). The Settings
  // switch (notify-prefs `words`) is read live: while it is off nothing is read and nothing is kept.
  const waiting = cfg.pushWords && journals !== null && crew.mode !== "peer" ? new WaitingWords(journals) : null;
  const wordsOn = (): boolean => notifyPrefs.current().words;
  if (waiting !== null) engine.onUpdate((s) => void waiting.refresh(wordsOn() ? s.agents : []));
  const notifications = new NotificationCoordinator(
    clock,
    sink,
    cfg.notifyDelayMs,
    (status) => notifyPrefs.isNotifiable(status),
    () => notifyPrefs.current().individual,
    waiting === null ? undefined : (paneId) => (wordsOn() ? waiting.get(paneId) : undefined),
  );
  // A pane whose adapter raises asks as data (ADR 0100) does not push on its way into `blocked`: the
  // ask guard decides, once per ask, after each poll. Every other pane, and every other transition,
  // reaches the coordinator as before. In peer mode the sink is muted anyway and the lead runs the
  // guard over the swept body, so a peer runs none and writes no guard file.
  const openAsks = herdr.openAsks?.bind(herdr);
  const guarded = openAsks !== undefined && crew.mode !== "peer";
  engine.onTransition((agent, from, to) => {
    if (guarded && AskPush.holds({ asks: openAsks(agent.paneId) }, to)) return;
    notifications.onTransition(agent, from, to);
  });
  engine.onRemove((paneId) => notifications.onRemove(paneId));
  engine.onUpdate((s) =>
    notifications.retractSeen(
      s.agents.map(({ paneId }) => {
        const a = activity.get(name, paneId);
        return { paneId, lastActiveAt: a?.activeAt, lastSeenAt: a?.seenAt };
      }),
    ),
  );
  if (guarded) {
    engine.onUpdate((s) =>
      askPush.observe(
        LOCAL_ASK_HOST,
        s.agents.map((agent) => ({ agent, paneId: agent.paneId, asks: openAsks(agent.paneId) })),
        ({ agent }, text) => notifications.onTransition(agent, agent.status, "blocked", "ask", text),
        // The hourly breaker tripped: one summary, under the same snooze and the same "blocked"
        // preference as every herd push.
        () => {
          const named = name === DEFAULT_SESSION_NAME ? hostname() : `${hostname()} (${name})`;
          if (!snooze.isMuted() && notifyPrefs.isNotifiable("blocked")) void push.send(askFloodMessage(LOCAL_ASK_HOST, named, name));
        },
        // Each session is its own scope in the guard (M55): two programs may share a tool call id.
        name,
      ),
    );
  }

  // Surface shadow mode (M56 spec 04): each poll's agent panes are read once more and their Surface
  // folded beside the old readers. Fired and not awaited, like the cache probe: a poll never waits on
  // it, and `observe` never throws. A terminal session only; a program session has no screen.
  // The Send Protocol (M56 spec 05) needs the pane's Surface on the snapshot, so its flag turns the
  // Surface computation on too. With the protocol on, the Surface is the verdict (M56 spec 06): the
  // comparison with the old readers stops, and only `COLLIE_SURFACE_SHADOW=1` with the protocol off
  // still runs it. That comparison is the part a later change deletes.
  const computeSurface = (cfg.surfaceShadow || cfg.sendProtocol) && endpoint.kind === "terminal";
  // A pane's generation is its agent and the session the agent named: a pane that holds another
  // program now is not the pane a request or an ask was taken for.
  const generationOf = (paneId: string): string | null => {
    const { agents, shellPanes } = engine.current();
    const pane = agents.find((agent) => agent.paneId === paneId) ?? shellPanes.find((shell) => shell.paneId === paneId);
    return pane === undefined ? null : `${pane.agent}:${pane.agentSession?.value ?? "-"}`;
  };
  const sends = sendStore !== null && endpoint.kind === "terminal";
  // The session's single-use ask ids (M56 spec 08): the poll's Surface, the Send Protocol's reads and
  // the answer route all lift through this one book, so the id on the phone is the id the route knows.
  const askBook = sends ? new AskBook() : undefined;
  // An ask's hash is taken over the rows the phone reads, masked as this bridge masks its mirror.
  hashAsksAsThePhoneReads(cfg.redact);
  // The pane's foreground read, bounded and shared by the reads of one send (the launch window's and the
  // profile's version read) and by the shadow's version read; absent where the multiplexer has none
  // (tmux, zellij, tuios).
  const foregroundRead = sharedForegroundRead(herdr.foregroundProcesses?.bind(herdr));
  const shadowVersion = async (profile: Profile, paneId?: string): Promise<string | null> => (await paneVersion(profile, paneId, foregroundRead)).version;
  const shadowOptions: ShadowOptions = {
    mux: herdr,
    pollMs: cfg.pollMs,
    compare: cfg.surfaceShadow && !cfg.sendProtocol,
    ledger: surfaceLedger ?? undefined,
    version: shadowVersion,
    // A read that changes a pane's ask polls at once, so `blocked` follows the screen (shadow.ts `onAskChange`).
    onAskChange: () => engine.pokeNow(),
  };
  const surface = computeSurface
    ? new SurfaceShadow(askBook === undefined ? shadowOptions : { ...shadowOptions, asks: { book: askBook, generation: generationOf } })
    : undefined;
  // The held sends (M56 spec 15) ride the same poll: once the Surface has read the panes, a pane that
  // reads free releases its oldest held request, and the queue ends what expired or lost its pane.
  // `send` is declared below; the poll's first update comes after `engine.start()`.
  // The screen wins for an ask (M78 spec 07): a pane whose last read shows an ask is `blocked` on the
  // phone and in the push, also where the multiplexer says `working` (herdr-core with pi's question).
  if (surface !== undefined) engine.liftScreenAsks((paneId) => surface.askOnScreen(paneId));
  // The harness's own prompt suggestion in an empty box rides on the pane (ADR 0200), from the same read.
  if (surface !== undefined) engine.readScreenGhosts((paneId) => surface.ghostOf(paneId));
  if (surface !== undefined) {
    engine.onUpdate((s) => {
      void surface.observe(s.agents).then(() => {
        // A pane where an agent is starting: once the poll's read finds its input box, the launch window
        // ends, unless a send's probe already went unseen in that box (it is drawn but reads no keys).
        for (const agent of s.agents) {
          if (launchWindow.expecting(name, agent.paneId) === null) continue;
          if ((surface.boxOf(agent.paneId)?.box ?? null) !== null) launchWindow.drawn(name, agent.paneId, agent.agent);
        }
        // A queued send whose text a read shows back in the box (ADR 0122): its card says so.
        send?.tickQueued(name, (paneId) => surface.boxOf(paneId));
        // A held row that ended with its text in the box goes once two reads show that box empty (#739).
        send?.tickTyped(name, (paneId) => surface.boxOf(paneId), (paneId) => surface.surfaceOf(paneId));
        // The box text rides along: a box that holds only Collie's own probe characters is no draft. So
        // does whether the read carried no styling: there a draft may be the placeholder (M78 spec 06).
        return send?.tickHolds(
          name,
          (paneId) => surface.surfaceOf(paneId),
          (paneId) => surface.boxOf(paneId)?.box ?? null,
          (paneId) => surface.boxOf(paneId)?.plain === true,
        );
      });
    });
  }
  // One protocol per terminal session: its own locks, the adapter's one key gate, the bridge's one
  // request store. The ask answerer shares the locks, the gate and the store, so a send and an answer
  // never run on one pane at once and every key leaves through the one gate.
  // The machine-wide pane lock (M102 spec 16), for a session with a screen: every bridge on this machine
  // that drives the same multiplexer socket shares it, so two lanes never type into one pane at once.
  const paneLock = endpoint.kind === "terminal" ? sharedPaneLock(`${cfg.mux}\u0000${target.endpoint}`) : null;
  const locks = new SessionLocks(paneLock ?? undefined);
  if (paneLock !== null) gateFor(herdr).share(paneLock);
  const ring = new RowRing();
  const foregroundHarness = foregroundHarnessOf(foregroundRead, harnessBinaries);
  const paneProfile = (harness: string, paneId?: string): Promise<PaneProfileMatch | null> => sendProfile(harness, paneId, foregroundRead);
  const send =
    sends && sendStore !== null && askBook !== undefined
      ? new SendProtocol({
          mux: herdr,
          gate: gateFor(herdr),
          store: sendStore,
          locks,
          ring,
          ledger: surfaceLedger ?? undefined,
          silhouettes: silhouetteRing,
          profile: paneProfile,
          // A pane the multiplexer names no agent on is named by the program in its foreground (#793).
          paneHarness: foregroundRead === undefined ? undefined : createPaneHarness({ read: foregroundRead, binaries: harnessBinaries, probe: paneProbe }),
          // The blind road's menu sign by what stands in the foreground (M102 spec 12); no read: unknown.
          paneForeground: foregroundRead === undefined ? undefined : createPaneForeground(foregroundRead),
          // A shell there lifts the blind road's refusal of a dead agent's box only on a live read: only a
          // multiplexer whose registry entry opts in (`foregroundLive: true`, Herdr) reads live.
          foregroundLive: foregroundRead !== undefined && readsForegroundLive(muxRegistry, built.adapter.mux),
          starting: (paneId, named) => launchWindow.starting(name, paneId, named, foregroundHarness?.(paneId)),
          framed: (paneId, harness) => launchWindow.framed(name, paneId, harness),
          deaf: (paneId, harness, typedAt) => launchWindow.deaf(name, paneId, harness, typedAt),
          pending: (paneId) => launchWindow.pending(name, paneId),
          generation: generationOf,
          asks: askBook,
          holds: holdStore ?? undefined,
          releaseCheck: (requestId, session, paneId) => walkyReleaseCheck?.(requestId, session, paneId) ?? true,
          // A blind send on one of this session's shell panes joins Sent (ADR 0107); any other pane is left out.
          blindSent: sentRecorder(sentStore, () => engine.current().shellPanes),
          // A box proven stale (a probe that missed it, and a second read of the same rows): the Surface says so until the rows change.
          staleFrame: (paneId, frame) => surface?.markStale(paneId, frame),
          // A suggestion a probe proved (issue 854): the Surface reads that box as empty until it shows anything else.
          suggestion: (paneId, ghost) => surface?.markSuggestion(paneId, ghost),
          // An `unknown` waits for the agent's prompt edge only where this pane's hooks send one (ADR 0197).
          promptEdges: (paneId) => edgeRouter?.promptEdgesOf(name, paneId) === true,
          // The data road (M99 spec 03): only with the inside socket open, and read again per send.
          data: insideHub === null ? undefined : { enabled: insideOn, door: insideHub },
          // The multiplexer's `blocked` on the pane's agent refuses a send Collie cannot prove on the screen; an error stop does not.
          muxStatus: (paneId) => muxSendStatus(engine.current().agents.find((agent) => agent.paneId === paneId)),
        })
      : undefined;
  // The session's inside record is rebuilt with its holds below (M99 specs 03 and 04).
  insideSessions.delete(name);
  // Each poll tells the launch window which panes the multiplexer names an agent on now: a newly named
  // one opens a window, a gone one is forgotten, and one it reports `idle` or `working` ends its window.
  // The poll's Surface ends a window above.
  if (send !== undefined) {
    engine.onUpdate((s) => {
      // A kept shape goes with its pane.
      silhouetteRing.keepOnly(name, new Set([...s.agents.map((agent) => agent.paneId), ...s.shellPanes.map((shell) => shell.paneId)]));
      launchWindow.observe(name, [
        ...s.agents.map((agent) => ({ paneId: agent.paneId, agent: agent.kind === "shell" ? null : agent.agent, status: agent.status })),
        ...s.shellPanes.map((shell) => ({ paneId: shell.paneId, agent: null })),
      ]);
    });
  }
  const asks =
    sends && sendStore !== null && askBook !== undefined
      ? new AskAnswerer({ mux: herdr, gate: gateFor(herdr), store: sendStore, locks, ring, book: askBook, profile: paneProfile, generation: generationOf })
      : undefined;
  // The structured driver (M56 spec 14): a program session's Surface, Send and Ask from its structured
  // state, with the Send Protocol on. It is the one driver of its session; no screen fold runs beside it.
  const driver =
    sendStore !== null && endpoint.kind === "program" && built.structured !== undefined
      ? new ProgramDriver({ session: name, port: built.structured, store: sendStore, locks, ledger: surfaceLedger ?? undefined })
      : undefined;
  // One driver per session: a program session has no screen fold, and a terminal session no structured driver.
  if (driver !== undefined && surface !== undefined) throw new Error(`session ${name}: a screen Surface and the structured driver must never both run`);
  if (driver !== undefined) engine.onUpdate((s) => driver.observe(s.agents.map((agent) => agent.paneId)));

  // This session's hook-held permissions (M56 spec 12): one book beside the ask book. The ask book
  // asks it first on every read of a pane with a live hold, so no keys ask is minted for that dialog.
  const holdBook =
    askBook !== undefined && holdServer !== null
      ? new HoldBook({
          count: (held, outcome) => {
            const key = surface?.counterKeyOf(held.paneId) ?? { harness: held.request.harness, version: "-", profileId: "-", status: "-" };
            surfaceLedger?.hold(key, counterWordOf(outcome));
          },
        })
      : undefined;
  if (holdBook !== undefined) askBook?.attachHolds(holdBook);

  // This session's hook edges (M56 spec 11): a terminal session with a Surface and a beacon matcher.
  // Herdr has a matcher for this alone; tmux and zellij use the one that lifts their agents.
  const edgeFactory = factoryFor(muxRegistry, built.adapter.mux);
  const doorMatcher = edgeFactory?.beaconMatcher?.(target);
  if (doorMatcher !== undefined) {
    doorTargets.set(name, {
      session: name,
      matcher: doorMatcher,
      paneIds: () => {
        const { agents, shellPanes } = engine.current();
        return [...agents, ...shellPanes].map((pane) => pane.paneId);
      },
      isAgent: (paneId) => engine.current().agents.some((pane) => pane.paneId === paneId && pane.kind !== "shell"),
      // Herdr and the Herdr core report a pane's foreground pids; the asks' book reads them (doorForegroundOf:
      // up to 30 s old for a read, 3 s for a write). Other multiplexers: no fact.
      foreground: (paneId, write) => doorForegroundOf(name, paneId, write),
    });
  } else {
    doorTargets.delete(name);
  }
  const edgeMatcher = surface === undefined || edgeRouter === null ? undefined : edgeFactory?.beaconMatcher?.(target);
  if (surface !== undefined && edgeRouter !== null && edgeMatcher !== undefined) {
    const foreground = herdr.foregroundProcesses?.bind(herdr);
    const edgeTarget: EdgeTarget = {
      session: name,
      matcher: edgeMatcher,
      foregroundLagMs: edgeFactory?.foregroundLagMs ?? 0,
      paneIds: () => {
        const { agents, shellPanes } = engine.current();
        return [...agents, ...shellPanes].map((pane) => pane.paneId);
      },
      // A pane the shadow has not read yet (an agent that just started) takes no edge into a fold; the
      // edge still counts, under its harness with no version, like a dropped one. A subagent's edge
      // never reaches the fold (deliverEdge), only the hold book.
      deliver: (paneId, edge) => {
        // The marks of the pane's asks move on its own turns (.adr/0178): the pane's own edges only, never a subagent's.
        if (edge.record.agent === undefined) {
          const facts = edge.record.session === undefined ? { pid: edge.record.pid, pidStartTime: edge.record.pidStartTime } : { session: edge.record.session, pid: edge.record.pid, pidStartTime: edge.record.pidStartTime };
          hill.askEdge({ session: name, paneId }, edge.kind, edge.record.at, edge.record.promptHash, facts);
        }
        deliverEdge(
          {
            fold: (pane, kind, at) => surface.edge(pane, kind, at),
            unfolded: (record, kind) => surfaceLedger?.edge({ harness: record.harness, version: "-", profileId: "-", status: "-" }, kind),
            promptEdge: (pane, hash, at) => send?.promptEdge(pane, hash, at),
            hold: (pane, kind, info) => holdBook?.edge(pane, kind, info),
          },
          paneId,
          edge,
        );
      },
    };
    /** The session's hand-off of one placed hold request, from the settings hook or from a part. */
    const takePaneHold = (book: HoldBook, paneId: string, request: HoldRequest, conn: HoldConn, onClose: (listener: (how: "closed" | "elsewhere") => void) => void): Held | null =>
      takeHold(
        {
          book,
          generation: generationOf,
          profile: (harness) => loadProfiles().get(harness)?.hold,
          reread: (pane) => surface.edge(pane, "dialog", Date.now()),
          log: (line) => console.log(line),
        },
        paneId,
        request,
        conn,
        onClose,
      );
    const holdTarget: HoldTarget =
      holdBook === undefined
        ? edgeTarget
        : {
            ...edgeTarget,
            // One owner per ask kind (M99 spec 04): a part that owns the pane's permissions gives the
            // one card; the settings hook is let go at once, with no decision.
            hold: ownerHold(
              (paneId, request) => partAsks?.ownsDialog(name, paneId, request) === true,
              (paneId, request, conn, onClose) => {
                takePaneHold(holdBook, paneId, request, conn, onClose);
              },
              (line) => console.log(line),
            ),
          };
    // What the inside hub reaches of this session: the holds (spec 04), the wake (spec 04), the send (spec 03).
    insideSessions.set(name, {
      harnessOf: (paneId) => {
        const agent = engine.current().agents.find((pane) => pane.paneId === paneId);
        return agent === undefined || agent.kind === "shell" ? null : agent.agent;
      },
      // A session with no hold book holds nothing: a part's permission stays with the desk and the screen.
      holdProfile: (harness) => (holdBook === undefined ? undefined : loadProfiles().get(harness)?.hold),
      takeHold: (paneId, request, conn, onClose) => (holdBook === undefined ? null : takePaneHold(holdBook, paneId, request, conn, onClose)),
      settle: (held, outcome) => {
        if (holdBook === undefined) return;
        if (outcome === "void") holdBook.end(held, "void");
        else holdBook.settle(held, outcome);
      },
      wake: { edge: (pane, kind, at) => surface.edge(pane, kind, at), poke: () => engine.pokeNow() },
      send,
    });
    edgeTargets.set(name, foreground === undefined ? holdTarget : { ...holdTarget, foreground });
  } else {
    edgeTargets.delete(name);
  }
  // "holds" also while a hold from the pane is live, which proves it before the next edge says so.
  const hooks =
    edgeTargets.has(name) && edgeRouter !== null
      ? (paneId: string) => {
          const word = edgeRouter.hooksOf(name, paneId);
          return word === "live" && holdBook?.live(paneId) === true ? "holds" : word;
        }
      : undefined;
  const hold = holdBook === undefined ? undefined : (paneId: string) => holdBook.note(paneId);

  engine.start();
  poker.start();
  const parts = built.probe === undefined ? { herdr, engine, poker, notifications, signals } : { herdr, engine, poker, notifications, signals, program: built.probe };
  // The start edge's model rides with the hook source that carried it (bridge/pane-model.ts).
  const hookModel = hooks === undefined || edgeRouter === null ? undefined : (paneId: string) => edgeRouter.modelOf(name, paneId);
  const noPromptYet = hooks === undefined || edgeRouter === null ? undefined : (paneId: string) => edgeRouter.noPromptYet(name, paneId);
  const withHooks = hooks === undefined ? parts : hookModel === undefined ? { ...parts, hooks } : { ...parts, hooks, hookModel };
  const withPrompt = noPromptYet === undefined ? withHooks : { ...withHooks, noPromptYet };
  const withSurface = surface === undefined ? withPrompt : { ...withPrompt, surface };
  const withSend = send === undefined ? withSurface : { ...withSurface, send };
  const withAsks = asks === undefined ? withSend : { ...withSend, asks };
  const withHeld = hold === undefined ? withAsks : { ...withAsks, hold };
  // A pane's question by data, while the wire is on; a program session's asks are its adapter's own.
  const question: PaneQuestions | undefined =
    partQuestions === null || !edgeTargets.has(name)
      ? undefined
      : {
          askOf: (paneId) => (insideOn() ? partQuestions.askOf({ session: name, paneId }) : null),
          answerAsk: (paneId, answer) => partQuestions.answer({ session: name, paneId }, answer),
        };
  const withHold = question === undefined ? withHeld : { ...withHeld, question };
  // A Stop on a pane with a screen (M68 spec 01). It reads and presses on its own, so it needs neither the
  // request store nor the Send Protocol flag: a terminal session always has it.
  // Its `stopped` receipt is the stop edge the harness may not send (Claude Code fires no Stop hook on Escape).
  const stopped = surface === undefined ? undefined : (paneId: string): void => void surface.stopSeen(paneId);
  // Each read-back's box goes to the Send Protocol: a queued send the Stop gave back rides the receipt (ADR 0122).
  const stopBase: StopDeps = { mux: herdr, gate: gateFor(herdr), profile: paneProfile };
  const stopDeps: StopDeps = send === undefined ? stopBase : { ...stopBase, returned: (paneId, read) => send.boxRead(name, paneId, { ...read, poll: false }) };
  const stop = endpoint.kind === "terminal" ? new StopService(stopped === undefined ? stopDeps : { ...stopDeps, stopped }) : undefined;
  const withStop = stop === undefined ? withHold : { ...withHold, stop };
  // A Clear of the harness's box (ADR 0116, the Clear paragraph): the same mux, key gate and profile as the Stop.
  const clear = endpoint.kind === "terminal" ? new ClearService({ mux: herdr, gate: gateFor(herdr), profile: paneProfile, staleFrame: (paneId, frame) => surface?.markStale(paneId, frame), suggestion: (paneId, ghost) => surface?.markSuggestion(paneId, ghost) }) : undefined;
  const withClear = clear === undefined ? withStop : { ...withStop, clear };
  // The take-back of a waiting queue (ADR 0122, the 2026-11-22 addendum): the Stop's mux, key gate and profile,
  // inside the Send Protocol's pane lock, so it needs the protocol on.
  const dequeue =
    endpoint.kind === "terminal" && send !== undefined
      ? new DequeueService({
          mux: herdr,
          gate: gateFor(herdr),
          profile: paneProfile,
          lock: (paneId, owner, spanMs, work, busy) => send.underPaneLock(name, paneId, owner, spanMs, work, busy),
          forget: (paneId, texts) => send.takenBack(name, paneId, texts),
          blind: (paneId, texts) => send.blindToBox(name, paneId, texts),
        })
      : undefined;
  const withDequeue = dequeue === undefined ? withClear : { ...withClear, dequeue };
  return driver === undefined ? withDequeue : { ...withDequeue, driver };
};

const registry = new SessionRegistry({
  configRoot: deriveConfigRoot(cfg.socketPath),
  primarySocketPath: cfg.socketPath,
  factory: makeSession,
  // The programs (M55). A durable-only instance's one program is the primary; every other source is a
  // session beside it, kept for the life of the process. Both are empty on an instance with no program.
  primarySource: programs.primary,
  sources: programs.others,
  // The OPERATOR's switch, and nothing else. Whether this multiplexer has other instances on this
  // machine to front is the adapter's own `listSessions` declaration, asked by `registry.refresh()`.
  // An adapter that keeps no such list refuses the call and the registry pins to the primary. This
  // line used to compare `cfg.mux` with the default multiplexer's name, which decided a feature by
  // a multiplexer's NAME rather than by anything the adapter said (ADR 0022, ADR 0036, M22/02).
  multiSession: cfg.multiSession,
});

// Fail soft with a clear message if the PRIMARY multiplexer isn't reachable at startup. Other
// sessions come up lazily via refresh(); an unreachable one just reads `reachable:false` in the list.
const primary = registry.get();
if (primary && !(await primary.herdr.reachable())) {
  console.warn(
    `[bridge] cannot reach ${cfg.mux} at ${cfg.mux === DEFAULT_MUX ? cfg.socketPath : cfg.muxEndpoint || "its default server"} yet — ` +
      `will keep retrying on the poll loop. Is it running?`,
  );
}

// Discover any already-running named sessions now, then rescan on an interval so a session
// started/stopped after boot is picked up (or disposed) within SESSION_REFRESH_MS. A no-op when
// multi-session is off. unref() so the timer never keeps the process alive; cleared on shutdown.
await registry.refresh();
// Held sends of a session that no longer exists go, text and all (M56 spec 15 review).
if (holdStore !== null && sendStore !== null) {
  const dropped = SendProtocol.dropHoldsOutside(holdStore, sendStore, new Set(registry.all().map((runtime) => runtime.name)));
  if (dropped > 0) console.log(`[send] dropped ${String(dropped)} held send(s) of sessions that no longer exist`);
}
// Take hook edges from here on: every session the registry knows has added its target. The hook
// target file tells every emitter on this host to write its edges into this state dir too.
edgeRouter?.start();
// And hook holds (M56 spec 12), before the target file names this state dir: a hook that reads the
// registry finds the socket listening. A bridge that cannot own the socket (another bridge holds it,
// or the path is not safe) runs with no holds: every permission stays a screen ask.
if (holdServer !== null && (await holdServer.start())) console.log(`[surface] hold socket at ${holdSocketPath(cfg.stateDir)}`);
// And the inside socket (M99 spec 01), also before the target file, which names it in its `inside` field.
let insideStarted = insideServer !== null && insideGateState === "open" && (await insideServer.start());
if (insideStarted) console.log(`[inside] socket at ${insideSocketPath(cfg.stateDir)}`);
else if (insideGateState !== "off") console.log(`[inside] socket closed: ${insideGateState === "platform" ? "not on this platform" : insideGateState === "no-edges" ? "no hook edges" : insideGateState === "unlinked" ? "no harness is linked" : "did not start"}`);
// The target file also says which multiplexer this bridge drives, under which instance, on which port,
// so `collie mux list` reads the live bridges without dialling them (M76 spec 02).
/** The hook target file's fields; `inside` names the socket once it listens. */
const hookTargetFields = (inside: boolean) => ({
  mux: cfg.mux,
  instance: collieInstance,
  port: cfg.port,
  inside: inside ? { wire: WIRE_VERSION, socket: insideSocketPath(cfg.stateDir) } : undefined,
  // The parts folder this bridge reads the link records from; `collie doctor` compares it with its own.
  parts: partsRoot(process.env, homedir()),
});
hookTarget = edgeRouter === null ? null : registerHookTarget(cfg.stateDir, undefined, undefined, hookTargetFields(insideStarted));
// A link made while the bridge runs (`collie harness link`, M99 spec 09) opens the socket at the next read of
// the link records (`watchLink`, one folder listing per read) and names it in the hook target file so
// a part finds it. A start that fails is tried again at the read after; the timer stops once the
// socket listens, or when the bridge stops.
const stopInsideWatch =
  insideServer === null || insideStarted || insideGateState !== "unlinked"
    ? null
    : watchLink({
        ...INTERVAL_TIMER,
        on: insideOn,
        start: () => insideServer.start(),
        opened: () => {
          insideStarted = true;
          console.log(`[inside] a harness is linked: socket at ${insideSocketPath(cfg.stateDir)}`);
          // The write is a rename over the same file: no moment with no target file.
          if (edgeRouter !== null) hookTarget = registerHookTarget(cfg.stateDir, undefined, undefined, hookTargetFields(true));
        },
      });

// Walky talky (M62): messages between agent sessions. The log is `<stateDir>/walky/`, the local
// socket `<stateDir>/walky/sock` (0600). A message is logged first, then typed through the pane's
// Send Protocol; a session with no protocol keeps the inbox only. This machine's member id names its
// panes on a crew (`local` on a solo install), and its crew key signs each message it builds.
// Every pane carries an instance token (bridge/walky/instances.ts, `<stateDir>/walky/instances.json`):
// a multiplexer reuses a pane id, and the token tells the pane a sender meant from a new session that
// took its id. A pane out of sight for 30 seconds loses its token, and its inbox goes with it.
const walkyInstances = new WalkyInstances(join(cfg.stateDir, "walky"));
// A session that turned its walky talky off (M89, `<stateDir>/walky/off.json`). Read through the pane row.
const walkyOff = new WalkyOff(join(cfg.stateDir, "walky"));
// The pins of every session this machine keeps, one file each (M90).
const pinStore = new PinStore(join(cfg.stateDir, "pins"));
// Once at boot, before any pin is read: the files nobody wrote for 180 days go.
const sweptPins = pinStore.sweep();
if (sweptPins > 0) console.log(`[pins] swept ${String(sweptPins)} stale pin file(s) at startup`);
/** Every pane of every session, without its token: what the instance registry observes. */
const walkyRawPanes = (): Omit<WalkyPane, "instance" | "off">[] =>
  registry.ordered().flatMap((rt) => {
    const { agents, shellPanes } = rt.engine.current();
    const of = (view: AgentView, agent: boolean): Omit<WalkyPane, "instance" | "off"> => {
      const head = gitHeads.get(view.cwd);
      const facts = { paneId: view.paneId, cwd: view.cwd, branch: head?.kind === "branch" ? head.name : null, paneLabel: view.paneLabel, terminalTitle: view.terminalTitle };
      // The last status change comes from the activity ledger: the engine's views carry no time (it rides the wire at serialise time).
      const activeAt = activity.get(rt.name, view.paneId)?.activeAt ?? null;
      // A pane outside the instance's first session keys under its group (space.ts, 2026-11-24).
      const space = spaceOfPane(walkyMemberId ?? LOCAL_MEMBER, view, rt.isPrimary ? null : rt.name);
      const row = { session: rt.name, paneId: view.paneId, agent, harness: agent ? view.agent : null, label: labelOf(facts, !cfg.redact), state: view.status, activeAt, terminal: rt.send !== undefined, space };
      // The session's names ride for `who` (walky/names.ts): the person's name and the agent's own title.
      return withNames(row, namesOfPane(view, !cfg.redact));
    };
    const out = agents.map((view) => of(view, true));
    for (const view of shellPanes) out.push(of(view, false));
    return out;
  });
/**
 * The reminder stays silent for the bridge's own "Answers to your asks" message (.adr/0178): when WalkyTalky
 * types an operator message with that subject (the Hill's Send), the Hill records the salted hash of the very
 * text typed, as the Send Protocol hashes a prompt to match it (surface/protocol.ts) and as the hook hashes the
 * prompt it gets. The prompt text itself is never kept.
 */
function noteOwnAnswers(pane: { readonly session: string; readonly paneId: string }, text: string, walkyId: string | undefined): void {
  if (walkyId === undefined || sendStore === null) return;
  try {
    const message = walkyLog.all(walkyId)[0]?.message;
    if (message === undefined || message.kind !== "operator" || message.subject !== ASKS_ANSWERS_SUBJECT) return;
    hill.typedAnswers({ session: pane.session, paneId: pane.paneId }, sendStore.hashText(normalizePrompt(sendLines(text).join("\n"))), message.at);
  } catch {
    // Not recorded: the reminder lists the open asks for that prompt too, which is only a few words more.
  }
}
/** A Send Protocol outcome for walky talky. A held one carries what holds it now, from its hold file. */
function walkyResult(sendId: string, outcome: string, reason: string | undefined): SendResult {
  const why = outcome === "held" ? (holdStore?.get(sendId)?.cause ?? reason) : reason;
  return why === undefined ? { outcome } : { outcome, reason: why };
}
const walkyHost: WalkyHost = {
  // `stamp` builds fresh rows, so adding the flag to each one here touches nothing else.
  panes: () => walkyInstances.stamp(walkyRawPanes()).map((pane) => Object.assign(pane, { off: walkyOff.isOff(pane) })),
  // A walky send is marked (M62 spec 02): a draft holds it, and its hold ends on walky's one clock.
  send: async (pane, sendId, text, hold): Promise<SendResult> => {
    const protocol = registry.get(pane.session)?.send;
    if (protocol === undefined) return { outcome: "refused", reason: "no terminal" };
    noteOwnAnswers(pane, text, hold?.walky);
    const request = hold === undefined ? { id: sendId, text, mode: "send" as const } : { id: sendId, text, mode: "send" as const, draftHolds: true, holdUntil: hold.holdUntil, walky: hold.walky };
    const answer = await protocol.handle(request, { session: pane.session, paneId: pane.paneId, harness: pane.harness ?? "" });
    const receipt = answer.receipt;
    if (receipt === undefined) return { outcome: "unknown" };
    return walkyResult(sendId, receipt.outcome, receipt.reason);
  },
  sendState: (sendId) => {
    const record = sendStore?.get(sendId) ?? null;
    if (record === null) return null;
    const receipt = record.receipt;
    // A request with no receipt yet still runs; the start-up recovery ends a crashed one `unknown`.
    if (receipt === undefined) return { outcome: "held" };
    return walkyResult(sendId, receipt.outcome, receipt.reason);
  },
  cancelHeld: (session, paneId, sendId) => {
    registry.get(session)?.send?.cancelHeld(session, paneId, sendId);
  },
  // Deliver now (M99 spec 05): the pane's Send Protocol runs the held send once, by data only.
  deliverOverDraft: async (session, paneId, sendId) => {
    const protocol = registry.get(session)?.send;
    if (protocol === undefined) return "not-linked";
    return (await protocol.deliverOverDraft(session, paneId, sendId)).result;
  },
};
const walkyMemberId = crew.mode === "solo" ? null : (trustStore.current()?.self.memberId ?? null);
// This bridge's one stable id (bridge-id.ts): the crew member id when it has a trust store, else the
// install id minted once into `<stateDir>/bridge-id.json`. The key of its tricks' parts and session ids
// and every Decision's `from.memberId`, never the host name. Resolved ONCE, here, by a read: a bridge
// that joins a crew while it runs keeps serving the id it booted with until it restarts (a join restarts
// it), and `previous` is the id kept before a join or a leave, so what was keyed on it still lands. The
// file is written at the first use (`keep`: a trick run, a hill post), never at start.
const bridgeId = resolveBridgeId({ stateDir: cfg.stateDir, crewMemberId: trustStore.current()?.self.memberId ?? null });
// A sibling instance on this machine (siblings.ts) may have recorded a message typed into a pane both
// bridges watch: the pane's list merges its rows, read-only, off the hook target registry's live bridges.
const walkySiblings = new SiblingLogs({
  dirs: () => siblingDirsOf(liveHookTargets({ ctx: { env: process.env, home: homedir() }, files: realFiles, uid: process.getuid?.() }), cfg.stateDir, (path) => realFiles.realpath(path)),
});
const walkyLog = new WalkyLog(join(cfg.stateDir, "walky"), Date.now, walkySiblings);
// A pane instance that went takes its inbox with it: a new session that takes the id starts empty.
walkyInstances.onDrop((session, paneId, token) => walkyLog.inboxDrop(session, paneId, token));
// The same for the off flag (M89): it belongs to the session, and ends with it.
walkyInstances.onDrop((session, paneId, token) => walkyOff.drop(session, paneId, token));
// Look at the panes every 10 seconds even when no message asks, so a closed pane is dropped on time.
const walkyInstanceTimer = setInterval(() => walkyInstances.observe(walkyRawPanes()), INSTANCE_TICK_MS);
walkyInstanceTimer.unref();
// Dedupe beside the log, kept a day and apart from its rotation: the same id never types twice.
const walkySeen = new WalkySeen(join(cfg.stateDir, "walky"));
// How many messages this machine refused, per reason and with no body: for `doctor` and the Crew page.
const walkyRefusals = new RefusalCounter(join(cfg.stateDir, "walky"));
// The mailboxes of the client tokens at level `send` (M109 spec 04): a token that stops working gets nothing
// new, and its held messages are taken back.
const clientBoxes = new ClientBoxes(join(cfg.stateDir, "walky"), (tokenId) => clients.liveById(tokenId, "send"));
// Across the crew (CREW_PROTOCOL §21). A member hands every message for another machine to its lead,
// signed; the lead delivers and routes it on with its attestation. The lead's half needs the lead
// runtime, which is built after the sessions, so it is assigned below and read through this holder.
let walkyLeadClient: PeerClient | null = null;
// The lead runtime's own crew client, kept for the outcomes push (§21): assigned where the lead is built.
let crewLeadClient: PeerClient | null = null;
// On a lead, the version a member last reported on the sweep (§19), for the space rule's skew (M98):
// assigned where the lead is built, read per message.
let walkyMemberVersion: (memberId: string) => string | null = () => null;
let walkyLeadHalf: {
  readonly route: RouteRemote;
  readonly targets: () => ReturnType<typeof crewTargets>;
  readonly skipped: () => ReturnType<typeof crewSkipped>;
} | null = null;
const walkyRoute: RouteRemote | undefined =
  walkyMemberId === null
    ? undefined
    : crew.mode === "lead"
      ? (message, members, panes) => (walkyLeadHalf === null ? Promise.reject(new Error("the crew is not wired yet")) : walkyLeadHalf.route(message, members, panes))
      : memberRouteRemote({ self: walkyMemberId, post: (payload) => walkyToLead(payload), leadRelease: () => heardLeadRelease, own: crewVersion, compare: compareSemver });
const walky = new WalkyService({
  log: walkyLog,
  seen: walkySeen,
  refusals: walkyRefusals,
  off: walkyOff,
  host: walkyHost,
  clients: clientBoxes,
  memberId: walkyMemberId,
  enabled: () => cfg.walky,
  pairLimit: cfg.walkyPairLimit,
  machine: hostname(),
  keyPem: () => (walkyMemberId === null ? null : (trustStore.current()?.self.keyPem ?? null)),
  warn: (line) => console.warn(line),
  routeRemote: walkyRoute,
  remoteTargets: crew.mode === "lead" ? () => walkyLeadHalf?.targets() ?? [] : undefined,
  // A member's `who` lists the crew as its lead does (M98 spec 04); the lead that does not answer leaves it its own panes.
  leadTargets: crew.mode === "peer" && walkyMemberId !== null ? leadWhoRemote({ post: (payload) => walkyToLead(payload, CREW_WALKY_WHO_ROUTE) }) : undefined,
  outcomesOnLead: crew.mode === "peer",
  // A bare word that names one of these is a member, never a folder (M75): this machine, its lead, its roster.
  knownMembers: () => {
    const held = trustStore.current();
    if (held === null) return [];
    return [held.self.memberId, ...(held.lead === null ? [] : [held.lead.memberId]), ...held.peers.map((member) => member.memberId)];
  },
  leadName: () => trustStore.current()?.lead?.memberId ?? null,
  remoteSkipped: crew.mode === "lead" ? () => walkyLeadHalf?.skipped() ?? [] : undefined,
  // An agent's message with no space passes the border as `legacy` only from a signer below 1.29.0
  // (M98, README decision 9b and 9c). A lead knows each member's reported version; a member knows its
  // lead's stated release, and takes its lead's word for any other member's message: the lead refused
  // such a message before routing it unless it knew that member to be older. Unknown is not older.
  // A member whose lead is known to be below 1.29.0 signs a message that may leave this machine without its
  // subject (M98 spec 07): that lead cannot verify the subject line, and a subject must never cost a send.
  leadOlderThanSubject: crew.mode === "peer" ? () => olderThanSpace(heardLeadRelease, crewVersion, compareSemver) : undefined,
  signerOlderThanSpace: (signer) => {
    if (signer === null || signer === walkyMemberId) return false;
    if (crew.mode === "lead") return olderThanSpace(walkyMemberVersion(signer), crewVersion, compareSemver);
    return signer === trustStore.current()?.lead?.memberId ? olderThanSpace(heardLeadRelease, crewVersion, compareSemver) : true;
  },
});
walkyReleaseCheck = (requestId, session, paneId) => walky.deliverer.stillMeant(requestId, session, paneId);
// A member reports, on each snapshot answer, how the messages from elsewhere ended on its panes, until
// its lead acks them.
const walkyReport = crew.mode === "peer" && walkyMemberId !== null ? new WalkyReport(walkyMemberId) : null;
walkyReport?.listen(walkyLog);
// A lead acks each member's report on its next sweep, and pushes back to each member the outcomes of
// the messages that member sent to other machines (§21). In memory only.
const walkyLeadSide =
  crew.mode === "lead" && walkyMemberId !== null ? new WalkyLeadSide({ self: walkyMemberId, log: walkyLog, push: (memberId, payload) => walkyPushOutcomes(memberId, payload) }) : null;
walkyLeadSide?.listen();
const walkyCrew = new WalkyCrew({
  service: walky,
  trust: () => trustStore.current(),
  audit: (entry) => audit.record({ action: entry.action, detail: entry.detail }),
});
const walkyRecovered = walky.deliverer.recover();
if (walkyRecovered > 0) console.log(`[walky] settled ${String(walkyRecovered)} message(s) left open by the last run`);
/**
 * The lead's tricks, kept on the DEPUTY as an inert copy (CREW_PROTOCOL §25, `crew/standby-tricks.ts`):
 * under `<stateDir>/standby-tricks/`, which no tricks loader reads, named by no switch, run by nothing.
 * Only the person's tap adopts it, at the boot after it (`crew/carry-boot.ts`).
 * Constructed for any machine with a trust store; constructing it writes nothing (§11).
 */
const tricksCopyStore = bootTrust !== null ? new StandbyTricksStore(cfg.stateDir) : null;
await tricksCopyStore?.load();
/** The config folder tricks live under, or null on a bridge with no tricks. */
const tricksConfigRoot = cfg.tricksDir === undefined ? null : dirname(cfg.tricksDir);

/**
 * The lead's open Decisions, kept on the DEPUTY as an inert copy (§25, `crew/standby-hill.ts`), under
 * `<stateDir>/standby-hill/`, which this machine's Hill never reads. The same tap adopts it.
 */
const hillCopyStore = bootTrust !== null ? new StandbyHillStore(cfg.stateDir) : null;
await hillCopyStore?.load();

// The WalkyTalky skill follows the Hill's switch (M96 spec 12, hill/skill-follow.ts): a real change, from the
// phone's route or the takeover's adopt below, spawns this build's own `collie skill sync --json` and does
// not wait for it. A bridge start writes no switch, so it syncs nothing.
const hillSkillFollower = bridgeSkillFollower({ stateDir: cfg.stateDir, env: process.env, log: (line) => console.log(line) });

// §25: the person's tap (the takeover commit, or `collie promote` here) left a marker naming the lead it
// took over from. This boot leads now, so it adopts both copies here, before the Hill and the tricks are
// built: neither has a list in memory yet that a later write could put back over the merge.
if (tricksCopyStore !== null && hillCopyStore !== null) {
  try {
    await adoptAtBoot({
      stateDir: cfg.stateDir,
      configDir: tricksConfigRoot,
      tricks: tricksCopyStore,
      hill: hillCopyStore,
      leads: crew.mode === "lead" && deposed === null,
      self: bridgeId.id,
      machine: hostname(),
      now: Date.now,
      audit: (entry) => audit.record(entry),
      log: (line) => console.log(line),
      followSkill: hillSkillFollower,
    });
  } catch (err) {
    console.warn(`[crew] could not adopt the copies the takeover left: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// The hill (M96): decisions agents post over the walky socket, answered on the phone and typed back as
// the person's own operator walky message. `<stateDir>/hill/` is made by the first post, never at boot.
const hillReceipts = new HillReceiptStore(cfg.stateDir);
await hillReceipts.load();
// A decision's images (M96): read by the bridge from the path an agent names, never from Collie's own
// folders, kept in `<stateDir>/hill/media/`, and removed with the decision.
const hillMedia = new HillMediaStore(hillDir(cfg.stateDir), deniedFoldersSync(filesPrivateFolders(cfg)));
// One `who` list and one set of views per list or sweep of the hill, not one per decision (M96).
const hillWho = new OneLook(() => walky.who());
const hillViews = new OneLook(() => registry.ordered().flatMap((rt) => rt.engine.current().agents));
// `unattended` (the card's "runs unattended" mark) keeps walkyPlace's default, false: no bridge fact
// says yet whether a session runs in bypass or auto-approve mode, so nothing is wired here.
const hillPlace = walkyPlace({ who: hillWho.read }, walkyMemberId);
// On a lead (CREW_PROTOCOL §22): the crew machine an address is on when it is not answering now, read
// off the sweep's ledger. Assigned where the lead runtime is built, after this.
let hillOffline: (address: string) => string | null = () => null;
// On a lead: every member as the sweep holds it, for the Hill's census (M96 spec 10). Assigned with the
// lead runtime; until then no member's census is known, so no card for a session there closes.
let hillMembers: () => readonly HillCensusMember[] = () => [];
// The "new version" card of a trick (crew slice 3): built after the Hill, which it posts into; the Hill
// hands it the answer to one of its cards. An answer only ever comes after boot.
let versionCards: VersionCards | undefined;
// The trick proposals (crew slice 8, tricks/proposals.ts): kept on a lead or a solo bridge, inert until the
// person's yes on the Hill. Built after the Hill, like the version card.
let trickProposals: TrickProposals | undefined;
// The switch for tricks as a whole (tricks/feature-switch.ts): an experiment, off by default, one file
// `<stateDir>/tricks/feature.json` that the phone and `collie tricks on|off` write. Read behind a stat check,
// so a switch needs no restart. Built before the Hill, which holds a trick's Decisions back while it is off,
// and handed to the tricks runner, whose every door asks it. The local API asks `tricks.switchedOn()` and
// listens with `tricks.onSwitchChange()`.
const tricksFeature = new TricksFeatureSwitch(cfg.stateDir);
const hill = new HillService({
  store: new HillStore(hillDir(cfg.stateDir), Date.now, undefined, (ids) => {
    for (const id of ids) hillMedia.remove(id);
  }),
  receipts: hillReceipts,
  media: hillMedia,
  place: hillPlace,
  send: walkySend(walky),
  // "Tell all sessions now" in a rate bucket of its own (C-S1): a tell never spends the answers' bucket.
  tell: walkySend(walky, { budget: "hill-tell" }),
  // A card names a session as the Dashboard's row does, from the same snapshot views (M96).
  sessionName: hillSessionName({
    place: hillPlace,
    views: hillViews.read,
    memberId: walkyMemberId,
    redact: cfg.redact,
  }),
  look: (fn) => hillWho.within(() => hillViews.within(fn)),
  // The sweep closes a decision whose target ended only on a census read with success (M96 spec 10): every
  // multiplexer here answered its last read since the start, or the member's own reads did. An empty list
  // from a good read is a fact; a failed read, or no read yet, is unknown and closes nothing.
  censusKnown: hillCensus({
    memberId: walkyMemberId,
    local: () => registry.ordered().map((rt) => ({ reachable: rt.engine.current().bridge === "connected" })),
    members: () => hillMembers(),
  }),
  // A card whose answer would go to a machine the roster no longer lists closes (M96 spec 10): the roster
  // is the trust store as this bridge read it (a `leave` the lead's router takes updates it live, and
  // `crew remove` restarts the bridge). No store, or one that did not read, removes nobody.
  removed: hillLeftTheCrew({
    memberId: walkyMemberId,
    ownIds: [bridgeId.id, bridgeId.previous],
    roster: () => hillRosterIds(trustStore.current()),
  }),
  crewMode: () => crew.mode,
  // §25: a deposed lead's Hill is nobody's; the crown and its Decisions moved to the deputy. So is the
  // Hill of a lead whose store already names a new lead (after approve-promote, before its restart).
  deposed: () => hillMovedAway(deposed, trustStore.current()),
  walkyOn: () => cfg.walky,
  // An ask's linked files (Asks, 2026-11-22): checked under the poster's pane's Files root by the Files
  // view's own rules, and stored as pointers. Nothing is read; the phone opens them by the Files route.
  // The reminder that rides on the prompt (.adr/0178): the turns and hand-outs, shared with the sessions above,
  // and the address of a pane whose hook edge moves the marks of its session's asks.
  reminders: askReminders,
  paneAddress: (session, paneId) => {
    const token = walkyInstances.peek(session, paneId);
    return token === null ? null : walky.addressOf(paneId, token);
  },
  // The pane's current agent session as its own hook edges name it (surface/edges.ts): the reminder answers
  // only that session, and a `/clear` closes only what the conversation it cleared posted.
  paneAgentSession: (session, paneId) => {
    const view = edgeRouter?.agentSessionViewOf(session, paneId);
    if (view === undefined) return null;
    return { current: view.current, previous: view.previous, process: { pid: view.pid, startTime: view.pidStartTime }, startSource: view.startSource ?? null };
  },
  // "Keep, mark ended" (.adr/0180): whether an ask's pane is still listed, an agent's or a shell's, from a census
  // read with success; unknown for a session this bridge does not run or has not read. And the liveness of the
  // process that last named the ask's conversation.
  panePresent: (session, paneId) => {
    const runtime = registry.get(session);
    if (runtime === undefined || runtime.name !== session) return null;
    const now = runtime.engine.current();
    if (now.bridge !== "connected") return null;
    return [...now.agents, ...now.shellPanes].some((pane) => pane.paneId === paneId);
  },
  processAlive: (process) => askProcesses.alive(process),
  processSeen: (process) => askProcesses.seen(process),
  paneForeground: (session, paneId, maxAgeMs) => askForeground.fact(session, paneId, maxAgeMs),
  refreshForeground: (session, paneId) => askForeground.refresh(session, paneId),
  ancestry: askAncestry,
  askFiles: askFilesResolver({
    paneRoot: (paneId) => agentPaneFilesRoot(registry.all().map((rt) => rt.engine.current()), paneId, homedir()),
    home: homedir(),
    privateFolders: filesPrivateFolders(cfg),
  }),
  memberId: bridgeId.id,
  keepId: bridgeId.keep,
  // A program's ask (M109 spec 04, build 2): the sweep closes the open asks of a token that stopped working, and
  // the person's answer goes to the token's mailbox as data. Nothing of it is ever typed.
  clientLive: (tokenId) => clients.liveById(tokenId, "send"),
  clientAnswered: (decision) => {
    const tokenId = decision.from.clientId;
    const answer = decision.answer;
    if (tokenId === undefined || answer === null || (decision.state !== "answered" && decision.state !== "dismissed")) return;
    clientBoxes.addAnswer(tokenId, { askId: decision.id, state: decision.state, intent: answer.intent, label: answer.label, text: answer.text });
  },
  machine: hostname(),
  audit: (entry) => audit.record(entry),
  // A trick's decision (M94): the answer reaches the trick's program as a tap. `tricks` is made further
  // down; an answer only ever comes after boot.
  tap: (host, trickId, tap, decisionId) => tricks?.tapFromHill(host, trickId, tap, decisionId) ?? Promise.resolve(false),
  // A Decision of Collie's own (crew slice 3): its answer acts here, on exactly the version the card shows.
  // A trick proposal's card (crew slice 8) goes to the proposals, a new version's to its card.
  onCollieAnswer: (ref, intent) =>
    ref.type === "carried"
      ? Promise.resolve(answerCarried(intent))
      : ref.type === "rights"
        ? Promise.resolve(answerRights(intent))
        : ((ref.type === "proposal" ? trickProposals?.answer(ref, intent) : versionCards?.answer(ref, intent)) ?? Promise.resolve({ ok: false, reason: "Tricks are not running on this bridge." })),
  // The Hill's switch (hill/switch.ts): an experiment, off by default. `<stateDir>/hill/switch.json` exists
  // once the phone or `collie hill on|off` moved it; with no file a crew member follows its lead. Read
  // behind a stat check, so a switch needs no restart. This is the one production wiring of the switch; a real
  // change from the phone lets the skill follow (`hillSkillFollower`).
  hillSwitch: new HillSwitch(cfg.stateDir, hillSkillFollower),
  // A trick's own Decisions wait, unserved and unanswerable, while tricks as a whole are off (feature-switch.ts).
  tricksOn: () => tricksFeature.on(),
  // The crew state (hill/crew-state.ts, 1.29.0): `here` by default, `<stateDir>/hill/state.json` once the
  // phone or `collie hill state` set it. Read behind a stat check, so a change needs no restart.
  crewState: new HillCrewStateFile(cfg.stateDir),
  // A crew member posts on its lead's Hill (CREW_PROTOCOL §22, 1.29.0): images read here, then uploaded,
  // then the post, over the member's signed dial of its lead. A lead below 1.29.0 is refused up front
  // when its release is known; when not, its uniform 401 (it does not sign these routes) reads as older.
  forward:
    crew.mode === "peer" && walkyMemberId !== null
      ? new HillMemberForward({
          call: (route, payload, budgetMs) => walkyToLead(payload, route, budgetMs),
          leadName: () => trustStore.current()?.lead?.memberId ?? null,
          leadOlder: () => olderThanTricksCrew(heardLeadRelease, crewVersion, compareSemver),
          leadAtFloor: () => atTricksCrewFloor(heardLeadRelease, crewVersion, compareSemver),
        })
      : undefined,
  offline: crew.mode === "lead" ? (address) => hillOffline(address) : undefined,
});
hill.pruneMedia();
// Agent views: the screen an agent draws per (trick, session) (`collie trick view <trick> show`), and the
// phone's per-session switch. `<stateDir>/trick-views/` is made by the first use, never at boot. The tail
// names this bridge's own binary; a path no one-line tail can hold leaves the bridge without agent views,
// with one warning. The gate asks the tricks service, built further down, at every use (SECURITY rule 1):
// until it exists, every trick reads as not found here.
const views = ((): AgentViewService | undefined => {
  try {
    const viewPane = { place: hillPlace, views: hillViews.read, memberId: walkyMemberId };
    // `tricks` is declared further down: a timer or a request before that line reads it as absent,
    // never as a ReferenceError out of a timer.
    const tricksNow = (): typeof tricks | undefined => {
      try {
        return tricks;
      } catch {
        return undefined;
      }
    };
    return new AgentViewService({
      store: new AgentViewStore(trickViewsDir(cfg.stateDir)),
      // Pictures: a second instance of the hill's media store, rooted at the views' own folder
      // (`<stateDir>/trick-views/media/`), with the same denied folders. Made by the first picture, never at boot.
      media: new HillMediaStore(trickViewsDir(cfg.stateDir), deniedFoldersSync(filesPrivateFolders(cfg))),
      place: hillPlace,
      sessionsKnown: () => walky.who().length > 0,
      crewMode: () => crew.mode,
      binary: collieBinary,
      gate: {
        check: (trick) => tricksNow()?.viewGate(trick) ?? { ok: false, code: "no_trick", error: `no trick "${trick}" on this machine` },
        fresh: async (trick) => (await tricksNow()?.viewGateFresh(trick)) ?? { ok: false, code: "no_trick", error: `no trick "${trick}" on this machine` },
        settle: async () => await tricksNow()?.refresh(),
      },
      // The rules handshake: a `trick view <trick> start --rules <id>` with the trick's current id drops the
      // request's tail, while the pane runs the harness and conversation it ran then (bridge/agent-view/mark.ts).
      rulesIdOf: viewRulesIdOf,
      helpOf: viewHelpWithRules,
      paneMark: viewPaneMark(viewPane),
      question: viewQuestion(viewPane),
      working: viewWorking(viewPane),
      // Review 9 M1: a view turns on only for a pane whose program has a send profile, the one the
      // Send Protocol reads before a key; a pane typed blind cannot keep rule 5.
      readable: async (session) => {
        const pane = viewPaneOf(viewPane)(session);
        return pane !== null && (await sendProfile(pane.agent, pane.paneId)) !== null;
      },
      audit: (entry) => audit.record({ action: entry.action, device: entry.device, detail: { ...entry.detail, address: entry.session } }),
    });
  } catch (err) {
    console.warn(`[trick-views] off: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
})();
views?.pruneMedia();
// Rule 6 (review 9 R3): a WalkyTalky message from the person (a Hill answer or tell is one) typed into a
// pane here is a person turn in that session.
if (views !== undefined) listenPersonTurns({ log: walkyLog, addressOf: (paneId, instance) => walky.addressOf(paneId, instance), note: (session) => views.notePersonTurn(session) });
versionCards = new VersionCards({
  hill,
  tricks: () => tricks ?? null,
  warn: (line) => console.warn(`[tricks] ${line}`),
  crew: () => crew.mode === "lead",
});
trickProposals =
  cfg.tricksDir === undefined || crew.mode === "peer"
    ? undefined
    : new TrickProposals({
        configDir: dirname(cfg.tricksDir),
        stateDir: cfg.stateDir,
        hill,
        tricks: () => tricks ?? null,
        crew: () => crew.mode === "lead",
        self: { memberId: bridgeId.id, machine: hostname() },
        audit: (entry) => audit.record({ action: entry.action, detail: entry.detail }),
      });
// At start: the proposals whose card closed while the bridge was down, and copies nothing names, go.
void trickProposals?.start();
// §25: the carried tricks a takeover could not start are said on the Hill, once this machine leads.
if (crew.mode !== "peer") void postCarryNotices({ stateDir: cfg.stateDir, hill, warn: (line) => console.warn(`[crew] ${line}`) });
// `collie trick propose` (crew slice 8): from this machine's walky socket, and on a lead from a member.
const proposeDoor = new ProposeDoor({
  mode: () => crew.mode,
  proposals: () => trickProposals ?? null,
  memberId: bridgeId.id,
  machine: hostname(),
  call: crew.mode === "peer" && walkyMemberId !== null ? (route, payload, budgetMs) => walkyToLead(payload, route, budgetMs) : undefined,
  leadName: () => trustStore.current()?.lead?.memberId ?? null,
  leadOlder: () => olderThanTricksCrew(heardLeadRelease, crewVersion, compareSemver),
  leadAtFloor: () => atTricksCrewFloor(heardLeadRelease, crewVersion, compareSemver),
  place: hillPlace,
});
// The lead's half of §22: a member's images wait here by hash for the post that names them.
// `place` is the same probe the Hill resolves addresses with: what it returns for a member's address is
// checked against the signing member too, not only the string (security re-review A1).
const hillCrewLead = crew.mode === "lead" ? new HillCrewLead({ hill, held: new HillHeldMedia(), machineOf: (memberId) => memberId, walkyOn: () => cfg.walky, place: hillPlace }) : null;
const walkyServer = new WalkyServer({
  socketPath: walkySocketPath(cfg.stateDir),
  host: HOST,
  service: walky,
  hill,
  propose: proposeDoor,
  views,
  targets: () => {
    const live = new Set(registry.ordered().map((runtime) => runtime.name));
    return [...edgeTargets].filter(([name]) => live.has(name)).map(([, target]) => target);
  },
});
// No socket (Windows): a program's message is typed whole there, the inline form (M109 spec 04, decision 1).
const walkySocketUp = await walkyServer.start();
if (walkySocketUp) console.log(`[walky] socket at ${walkySocketPath(cfg.stateDir)}`);
const refreshTimer = setInterval(() => {
  void registry.refresh();
  void checkpointRuntime();
  // The hill's sweep (M96) rides this slow timer: a decision past its `expiresAt` closes `expired`, and
  // one whose target session was gone at two sweeps in a row closes `undeliverable`.
  hill.sweep(Date.now());
  // A proposal whose card closed (answered elsewhere, dismissed, expired) loses its stored copy.
  void trickProposals?.sweep();
  // The views' rules proofs end when their pane runs another harness or conversation, or is gone; a
  // gate, a stale mark or a question that moved moves the view's revision.
  views?.noteMarks();
}, SESSION_REFRESH_MS);
refreshTimer.unref();

// Prune uploaded images past their TTL: once at startup, then on an interval. Uploads are single-use
// (Herdr reads them by path when the message is sent), so nothing else reclaims them. unref() so the
// timer never keeps the process alive; it's also cleared on shutdown.
const uploadsDir = join(cfg.stateDir, "uploads");
const sweepNow = async (when: string): Promise<void> => {
  const removed = await sweepUploads(uploadsDir);
  if (removed.length) console.log(`[uploads] swept ${removed.length} expired image(s)${when}`);
};
void sweepNow(" at startup");
const sweepTimer = setInterval(() => void sweepNow(""), SWEEP_INTERVAL_MS);
sweepTimer.unref();

// ── The lead runtime ─────────────────────────────────────────────────────────
// Built only in `lead` mode — which `deriveMode` defines as "≥1 enrolled peer and no lead of my
// own". So the condition under which `servers` goes on the wire is exactly "a crew with peers
// exists": an instance that has a trust store but has enrolled nobody keeps emitting a solo body,
// and a peer builds none at all (it has no peers to sweep, and a crew link never forwards a
// `host=` — CREW_PROTOCOL.md §4, §9.2, §11).
// The lead's notification coordinators for its peers — one phone registration, on the lead (§5).
// Built only in `lead` mode, so a solo instance holds no map and adds no tag (§11); it arms nothing
// on its own, being driven entirely by bodies the sweep hands it below. The lead's OWN snooze and
// notify-prefs are what it reads, which is what makes them crew-wide by construction.
const peerNotifier =
  crew.mode === "lead"
    ? new PeerNotifier<ReturnType<typeof setTimeout>>({
        clock: { schedule: (fn, ms) => setTimeout(fn, ms), cancel: (h) => clearTimeout(h) },
        push,
        mute: snooze,
        delayMs: cfg.notifyDelayMs,
        isNotifiable: (status) => notifyPrefs.isNotifiable(status),
        individual: () => notifyPrefs.current().individual,
        asks: askPush,
      })
    : undefined;

// ── The transport half of §8.1's first factor ────────────────────────────────
// A PEER pins its lead's certificate on its own listener, so BoringSSL refuses an unpinned or absent
// client certificate at the handshake and the admission gate is told, as a fact it cannot be lied to
// about, that the transport already did its half (`bridge/crew/transport.ts`).
//
// A LEAD pins nothing here: its crew surface rides the front door, which terminates TLS. Peer→lead
// requests carry a §8.6 signature instead. A SOLO instance never reaches this — `listenerTls` is
// `null` and no `tls` key is passed to `Bun.serve` (§11: "Ports opened — exactly one, loopback, as
// today", unchanged in shape as well as in count).
//
// MIS-WIRING IS FAIL-CLOSED, NOT DEGRADED: a peer whose store cannot produce an anchor gets
// `transportPinned === false`, and admission then refuses every request rather than running on the
// crew secret alone.
//
// The second anchor is read HERE, off one clock, and handed to both the listener and the admission
// gate — a listener built with two anchors while the gate believed there was one would be exactly
// the mis-resolution §8.1's amendment exists to close.
const listenerBuiltAt = Date.now();
const listenerTls = peerListenerTls(crew.mode, trustStore.current(), listenerBuiltAt);
const deputyAnchorPem = deputyAnchorOf(crew.mode, trustStore.current(), listenerBuiltAt);
const deputyAnchorId = currentWarrant(trustStore.current())?.warrant.deputyMemberId ?? null;
const deputyAnchor =
  deputyAnchorPem === null || deputyAnchorId === null
    ? undefined
    : { memberId: deputyAnchorId, certPem: deputyAnchorPem };
const transportPinned = listenerTls !== null;

// ── The standby half (RFC §6, §7; CREW_PROTOCOL.md §18.14–§18.16) ────────────
// A deputy is a peer that holds its lead's standing, signed permission to take the crown. Three
// things follow from that and nothing else does: it keeps a SYNCED copy of the lead's paired-device
// registry (in its own file, never merged — `standby-devices.ts` says why at length), it may bind a
// second listener the phone can reach, and it may run the takeover exchange.
//
// The threshold is read ONCE, here, and handed to everything that needs it: the door, the router's
// witness answer and — through `crew status`'s own copy of the formula — the operator's screen. RFC
// §10.1's rule is that there is exactly one silence clock in a crew.
const standbyArmMs = armThresholdMs(process.env);
{
  const warning = armThresholdWarning(process.env);
  if (warning !== null) console.warn(warning);
}

/** A verified warrant on this machine's own disk names THIS machine. Re-read: a revocation disarms. */
const holdsOwnWarrant = (): boolean => warrantNamesSelf(crew.mode, trustStore.current(), Date.now());

/**
 * The lead's synced pairing registry, on a peer. Constructed for any peer with a trust store — the
 * warrant that makes this machine the deputy can arrive over the wire at any time, and a store built
 * only for a machine that was ALREADY the deputy at boot would have nowhere to put the first sync.
 * Constructing it opens nothing and writes nothing; solo never reaches this line (§11).
 */
const standbyStore = crew.mode === "peer" && bootTrust !== null ? new StandbyDeviceStore(cfg.stateDir) : null;
if (standbyStore !== null) await standbyStore.load();

/** The synced devices, or none. The credential the standby door checks a confirm against — only that. */
const syncedDevices = (): readonly SyncedDevice[] => standbyStore?.current()?.devices ?? [];

/**
 * The lead's launcher rows, kept as a read-only copy (ADR 0127 point 5, `crew/standby-launchers.ts`).
 * Constructed for any machine with a trust store: a deputy receives the copy as a peer, and serves it
 * after a takeover, when this process comes back up as the lead. Constructing it writes nothing; solo
 * never reaches this line (§11).
 */
const launcherCopyStore = bootTrust !== null ? new StandbyLauncherStore(cfg.stateDir) : null;

/** What this machine is in its crew now, for whose copy it may keep. Read through the store per call. */
function copyRole(): CopyRole {
  const held = trustStore.current();
  return {
    crewId: held?.crew?.crewId ?? null,
    leads: held !== null && held.crew !== null && held.lead === null,
    leadMemberId: held?.lead?.memberId ?? null,
    deputy: holdsOwnWarrant(),
  };
}

/**
 * Remove the copy once it is not this machine's to hold: a demotion, a different lead, another crew.
 * Run at boot and whenever the trust store changes under this process, with ONE rule both times
 * (`copyKept`): the copy is loaded from disk and kept while this machine is still its lead's named
 * deputy, or now leads the crew the copy is from, and cleared otherwise. Never an unconditional clear:
 * a deputy that reboots while its lead is down is exactly the one about to need the copy. Never
 * throws: a copy that could not be removed is still never served while this machine is cold, and the
 * next change tries again.
 */
async function reconcileLauncherCopy(): Promise<void> {
  if (launcherCopyStore === null) return;
  try {
    if (await launcherCopyStore.reconcile(copyRole())) {
      console.log("[crew] this machine is no longer its lead's deputy: removed its copy of the lead's launcher rows");
    }
  } catch (err) {
    console.warn(`[crew] could not remove the copy of the lead's launcher rows: ${err instanceof Error ? err.message : String(err)}`);
  }
}
await reconcileLauncherCopy();

/** Remove the tricks and Hill copies once they are not this machine's to hold, by `tricksCopyKept`. Never throws. */
async function reconcileTricksCopy(): Promise<void> {
  if (tricksCopyStore === null) return;
  try {
    // A tap left them for the next boot to adopt: they stay through the role change it made (§25).
    if ((await readAdoptMarker(cfg.stateDir)) !== null) return;
    if (await tricksCopyStore.reconcile(copyRole())) {
      console.log("[crew] this machine is no longer its lead's deputy: removed its copy of the lead's tricks");
    }
    if ((await hillCopyStore?.reconcile(copyRole())) === true) {
      console.log("[crew] this machine is no longer its lead's deputy: removed its copy of the lead's open asks");
    }
  } catch (err) {
    console.warn(`[crew] could not remove the copy of the lead's tricks: ${err instanceof Error ? err.message : String(err)}`);
  }
}
await reconcileTricksCopy();

/**
 * The read of the rows a launch here matches, handed over by the server once it is built
 * (`LauncherCopySeam.source`). The lead's sync to its deputy sends exactly that list; `null` before.
 */
let crewLauncherRows: (() => Promise<Launcher[]>) | null = null;

/** What the server reads of the copy. The copy is served only while this machine leads its crew. */
const launcherCopySeam: LauncherCopySeam | undefined =
  launcherCopyStore === null
    ? undefined
    : {
        served: () => {
          const held = trustStore.current();
          return copyServed(launcherCopyStore.current(), {
            crewId: held?.crew?.crewId ?? null,
            leads: held !== null && held.crew !== null && held.lead === null,
          });
        },
        source: (read) => {
          crewLauncherRows = read;
        },
      };

/**
 * What the two standby-shaped crew routes need from this process (`router.ts` → `StandbySurface`).
 *
 * `undefined` on a lead and on solo — a lead has no lead to be silent, no warrant naming itself and
 * nothing to sync. That absence is what makes `/crew/v1/pairing` refuse and a takeover probe read as
 * maximally silent, both of which are the closed readings.
 */
const standbySurface: CrewRouterDeps["standby"] =
  standbyStore === null
    ? undefined
    : {
        warrantsSelf: () => holdsOwnWarrant(),
        // Gap A's number, from the one holder — the door below reads this same call (RFC §10.1).
        silentForMs: () => silenceOf(leadContact.facts(), Date.now()),
        armMs: standbyArmMs,
        collidingLabels: (devices: readonly SyncedDevice[]) => collidingLabels(pairing.registry(), devices),
        // §18.14's report: what this collie ACTUALLY holds, read off the store on every call. It is
        // what makes the lead's re-push decision survive a restart on either side.
        syncedDigest: () => pairingReportOf(standbyStore.current()),
        // §18.14's finding, re-derived from disk on every answer: which of THIS machine's own paired
        // devices share a label with the registry it was synced. Empty is the ordinary case.
        // An unreadable registry reports no finding rather than failing the hello it rides on: the
        // finding is advisory, and the next hello after the repair carries it.
        syncedCollision: () => {
          const own = readableRegistry();
          return own === null ? [] : collisionReportOf(own, standbyStore.current());
        },
        // §25: the tricks copy (and the Hill copy beside it), with its report on `hello` and `snapshot`.
        carry: tricksCopyStore === null || hillCopyStore === null ? undefined : carrySurface([tricksCarryRoutes(tricksCopyStore), hillCarryRoutes(hillCopyStore)]),
        // ADR 0127 point 5: the launcher copy's report and its write, beside the device registry's.
        copyDigest: () => copyReportOf(launcherCopyStore?.current() ?? null),
        applyCopy:
          launcherCopyStore === null
            ? undefined
            : async (copy) => {
                // Wholesale, never a merge, and into its own file: never `launchers.toml` or
                // `launchers-added.json`, which stay this machine's own.
                await launcherCopyStore.replace({
                  version: STANDBY_LAUNCHERS_VERSION,
                  crewId: copy.crewId,
                  from: copy.from,
                  at: Date.now(),
                  rows: copy.rows,
                });
              },
        applySync: async (sync) => {
          // Wholesale, never a merge: the lead's registry is the whole truth, so a revocation there
          // has to be able to REMOVE a device here.
          await standbyStore.replace({
            version: STANDBY_DEVICES_VERSION,
            crewId: sync.crewId,
            leadMemberId: sync.leadMemberId,
            syncedAt: Date.now(),
            devices: sync.devices,
          });
        },
      };

// From here on the process knows the four things a store cannot say, so the checkpoint can say them
// (§18.9).
//
// ── WHICH GENERATION THIS PROCESS ACTUALLY ACTIVATED AT BIND TIME ────────────
// RFC §5's phase 2 is "the restart made the stored warrant real", and a peer can be on EITHER side of
// that sentence — which is the bug the live drill found. There are two roles and they activate two
// different things:
//
//   • a peer the warrant does NOT name activates a SECOND TLS ANCHOR — `deputyAnchorOf`, which is
//     what lets the deputy complete a handshake there one day;
//   • the peer the warrant DOES name activates its own DEPUTY ROLE — the standby door and the
//     takeover exchange — and anchors nothing at all, because a machine does not anchor its own
//     certificate (`transport.ts`'s `deputyAnchor` refuses exactly that case, by name).
//
// Deriving this from `deputyAnchorPem` alone therefore reported the DEPUTY — the one machine the
// whole feature is about — as "stored, NOT anchored" forever, through any number of clean restarts.
// Both roles are read here, off one clock, and the store says which one applies.
//
// It is also captured AT BIND rather than read per checkpoint: the question is what this listener
// came up holding, and a warrant that landed a minute after boot is stored without being active.
const boundWarrantGeneration = currentWarrant(trustStore.current())?.warrant.generation ?? null;
const deputyRoleAtBind = warrantNamesSelf(crew.mode, trustStore.current(), listenerBuiltAt);
const activatedGeneration =
  deputyAnchorPem === null && !deputyRoleAtBind ? null : boundWarrantGeneration;

runtimeFacts = () => {
  const facts = leadContact.facts();
  // §25: what this lead knows of its deputy's copy of the tricks, for `crew status` and `approve-promote`.
  const deputyNow = trustStore.current()?.deputy ?? null;
  const tricksFact = tricksCopySync?.deputyFact() ?? null;
  const base: CrewRuntimeFacts = {
    anchoredGeneration: activatedGeneration,
    leadLastDialledAt: facts.lastDialledAt,
    leadRefusedSecretAt: facts.leadRefusedSecretAt,
    deposed: deposed === null ? null : { ...deposed, outcome: outcomeNow(deposed, facts) },
    pairingCollision,
  };
  const hillFact = hillCopySync?.deputyFact() ?? null;
  // The open Decisions ride the tricks line ("… and N open questions on the Hill") once the deputy holds them.
  const questions = hillFact !== null && hillFact.member === deputyNow && hillFact.state === "current" ? hillFact.open : 0;
  const fact = tricksFact !== null && tricksFact.member === deputyNow ? (questions > 0 ? { ...tricksFact, questions } : tricksFact) : null;
  const held: CrewRuntimeFacts = fact === null ? base : { ...base, deputyTricks: fact };

  // For `collie doctor`'s `durable-lead` row: only a durable peer that has heard its lead state one.
  const leadRelease = oldLead?.leadRelease() ?? null;
  return leadRelease === null ? held : { ...held, leadRelease };
};
void checkpointRuntime();

if (deputyAnchor !== undefined) {
  console.log(
    `[crew] this peer anchors its deputy "${deputyAnchor.memberId}" as a second TLS anchor — every ` +
      "caller must now attest its dials, and a caller that is not this peer's lead is refused on every route.",
  );
}
if (crew.mode === "peer" && !transportPinned) {
  console.warn(
    "[crew] this peer could not build its pinned listener (no enrolled lead certificate in the trust " +
      "store) — the crew surface will refuse every request. Re-run `collie join` on this machine.",
  );
}
if (transportPinned && crew.peerServesBrowser) {
  console.warn(
    `[crew] ${PEER_BROWSER_ENV} is set, but this peer's port now requires the lead's client certificate ` +
      "at the TLS handshake — a browser cannot present one, so the browser surface is unreachable here. " +
      "Use the lead's front door, or leave the crew on this machine.",
  );
}
// The peer's crew listener binds COLLIE_HOST (one address, CREW_PROTOCOL.md §3) — the operator owns
// that bind, exactly as they own reachability everywhere else. A wildcard bind is not a hole: pinned
// mutual TLS + the crew secret still gate every request. But it widens WHICH networks can attempt the
// gate to all of them, so say so, loudly, once — and do NOT refuse to start (ADR 0013: a peer warns
// rather than fails; the same posture as the lead's front-door detection). A specific overlay/LAN
// address bounds it; loopback-only refuses the lead, which is why the operator set it wide.
if (warnsOnWildcardBind(crew.mode, cfg.host)) {
  const shown = cfg.host.trim() === "" ? "0.0.0.0/:: (COLLIE_HOST empty → all interfaces)" : cfg.host;
  console.warn(
    `[crew] this peer's crew listener binds ${shown} — reachable on ALL interfaces, not one. It is ` +
      "gated only by pinned mutual TLS + the crew secret; the bind bounds nothing further. Set " +
      "COLLIE_HOST to the specific overlay/LAN address the lead dials (CREW_PROTOCOL.md §3).",
  );
}

// The per-peer budget is clamped by the poll interval, and a clamp nobody is told about reads as a
// knob that does nothing. Said once, at boot, next to the other crew warnings.
{
  const clamped = crewTimeoutClampWarning(cfg.pollMs);
  if (clamped !== null) console.warn(clamped);
}

/**
 * This collie's own id and operator-facing MACHINE label (§9.2), resolved in ONE place.
 *
 * `servers[0]` (the merged snapshot) and `members[0]` (the crew overview) name the same machine, so
 * they take the same value rather than two computations that agree today. Never the CREW's name,
 * which is not a roster member and would collide visually with every peer's per-machine label — see
 * `leadLabel`'s doc for the hostname/fallback rule.
 */
/** The lead's own host name as `crewStatusBody` takes it: the key is absent where the OS gives none. */
function hostSource(): { readonly host?: string } {
  const host = machineHost();
  return host === null ? {} : { host };
}

function crewSelfOf(data: TrustStoreData) {
  return { id: data.self.memberId, name: leadLabel(hostname(), data.self.memberId) };
}

/**
 * §25, the lead's half: keep the deputy's copy of the tricks this lead runs current. Built only on a lead
 * with tricks; `deputyTricksFact` is what `collie crew status` and `approve-promote` read of it.
 */
let tricksCopySync: TricksCopySync | null = null;
let hillCopySync: HillCopySync | null = null;

const crewLead = (() => {
  if (crew.mode !== "lead") return undefined;
  const data = trustStore.current();
  if (data === null) return undefined;
  const crewRegistry = new CrewRegistry({
    sessions: registry,
    self: data.self.memberId,
    // Read through the store on every call, never snapshotted: `join`, `leave` and a rotation all
    // change the roster under a running bridge, and a captured array would keep dialling a member
    // the operator has revoked.
    members: () => trustStore.current()?.peers ?? [],
  });
  const client = crewPeerClient(data);
  crewLeadClient = client;
  return new CrewLead({
    registry: crewRegistry,
    // §13's refuse-before-forward budget: this lead's own cap, not a constant (COLLIE_MAX_UPLOAD_MB).
    maxUploadBytes: cfg.maxUploadBytes,
    // The sweep's ask is the LEAD's decision, not this wiring's: `CrewLead` passes the view (M22/06)
    // and this hands it to the transport unchanged.
    snapshot: (link, view, freshPreflight, follow) => client.snapshot(link, view, freshPreflight, follow),
    // §20's half of the sweep: what this lead may state about itself, and the queue that hands out
    // one turn at a time. Every member of it is read through, never captured — a lead settles
    // mid-life, and the roster changes under a running bridge.
    follow: {
      leadRelease: () => leadReleaseHeader({ version: crewVersion, run: readUpdateRun(cfg.stateDir) }),
      // The lead's line, and its step after a rollback or a switch back to Stable (M60 spec 01).
      leadLine: () =>
        leadLineHeader({
          version: crewVersion,
          run: readUpdateRun(cfg.stateDir),
          line: readUpdateLineSync(cfg.stateDir).line,
        }),
      leadRun: () => readUpdateRun(cfg.stateDir),
      turns: updateTurns,
      enrolledAt: (memberId) =>
        trustStore.current()?.peers.find((m) => m.memberId === memberId)?.enrolledAt ?? 0,
    },
    // The re-ask a timed-out sweep earns (§10.4). Off the tick, on the patient budget — and the
    // connection it warms is the one the next strict-budget snapshot rides, which is what makes a
    // high-latency member converge on `reachable` instead of never bootstrapping at all.
    hello: (link) => client.hello(link),
    // The per-pane forward (§5, §9.1). `proxy`, not `raw`: the peer's own status codes — its 304
    // above all — are the answer, and flattening them would cost the conditional-GET win end to end.
    // The budget is passed THROUGH rather than chosen here: `forward.ts` owns the read/write split
    // (§10.1's 2026-09-08 amendment), and a write's WRITE_BUDGET_MS must not be a wiring detail.
    proxy: (link, route, params, init, budgetMs) => client.proxy(link, route, params, init, budgetMs),
    self: crewSelfOf(data),
    // The multiplexer this lead drives, for its `servers` row: the primary session's adapter, the
    // same one `hello` publishes.
    selfMux: () => registry.get()?.herdr.mux ?? null,
    // This machine's own host name, for the same row (M77 spec 01).
    selfHost: machineHost,
    // Notifications for a peer's panes, derived on the lead from the body this sweep just parsed and
    // pushed through the same coordinator machinery a local session uses (M4/06).
    onPeerSnapshot: (memberId, body) => {
      peerNotifier?.observe(memberId, body);
      // A member's watched pane warns FROM THE LEAD, where the subscriptions are, and on the hook the
      // member's alerts already ride (§10.1: no second timer). The body's panes carry spec 02's
      // reading, so nothing is probed here; a peer's pane is keyed by the identity the lead has
      // (bridge/cache/watch-key.ts).
      cacheWarden.tick(
        body.agents.flatMap((p) => {
          const pane = peerWatchPane(p, memberId);
          return pane === undefined ? [] : [pane];
        }),
      );
    },
    // ADR 0084: a member's own load, off the answer this sweep already parsed, on this lead's clock.
    onMachineStats: (memberId, sample, at) => machineWatch?.observe(memberId, sample, at),
    // §21: how a message this lead routed ended on that member, into this lead's own walky log, and
    // the report's cursor, acked on the next dial of that member. Then the outcomes go back.
    onWalkyReceipts: (memberId, receipts, cursor) => {
      walkyLeadSide?.report(memberId, receipts, cursor);
    },
    walkyAck: (memberId) => walkyLeadSide?.ackFor(memberId) ?? null,
    onWalkySwept: (memberIds) => walkyLeadSide?.swept(memberIds),
    onPeerGone: (memberId) => {
      peerNotifier?.forget(memberId);
      walkyLeadSide?.forget(memberId);
      // A member that left takes its last sample and its day of history with it (ADR 0084).
      machineWatch?.forget(memberId);
      // The client remembers one thing that reaches a verdict, how long this member has been
      // answering without a protocol header (M20/03). A member pruned with that run nearly spent,
      // then enrolled again under the same id, would inherit it and land on the ladder at once.
      client.forget(memberId);
    },
    // Warrant distribution (§18). Read through the store on every sweep for the reason the secret and
    // the roster are: `crew deputy` writes the designation in another process, and a captured copy
    // would keep pushing a warrant the operator has already superseded. A lead that has named nobody
    // has no warrant, `current()` answers `null`, and not one byte moves.
    warrant: {
      pending: () => pendingRePin(trustStore.current()),
      // RFC §9's other half: the member took the proof, so it never needs telling again. One extra
      // round trip, once per member, on the first contact after a takeover — and never again.
      confirm: async (memberId) => {
        await commitCrewChange(trustStore, audit, (current) =>
          current === null ? null : clearRePin(current, memberId),
        );
      },
      current: async (at) => {
        // The refresh is a WRITE, and it is the only one on this path: at most one an hour, and only
        // when a warrant exists (`refreshWarrant` answers `null` for everything else, including a
        // warrant already past its 30 days — a dark crew disarms rather than silently re-arming).
        await commitCrewChange(trustStore, audit, (current) =>
          current === null ? null : refreshWarrant(current, at),
        );
        const held = trustStore.current();
        const stored = currentWarrant(held);
        if (stored === null || held === null) return null;
        // The deputy's certificate rides the push because a peer has no roster beyond its lead and
        // could not otherwise pin the second anchor (§18). Taken from THIS lead's roster, so it is
        // the certificate the lead itself pins — never a copy kept beside the warrant.
        const named = stored.warrant.deputyMemberId;
        // The SPENT warrant, after a takeover: this collie is the member its own warrant names. It
        // carries no certificate (nobody anchors the lead) and no roster; it is pure proof, and the
        // only thing left to do with it is hand it to the members that were down (RFC §9).
        if (named === data.self.memberId) return { warrant: stored.warrant, address: selfAddress(held) };
        const deputy = held.peers.find((p) => p.memberId === named);
        if (named !== null && deputy === undefined) return null;
        if (deputy === undefined) return { warrant: stored.warrant, address: selfAddress(held) };
        return {
          warrant: stored.warrant,
          deputyCertPem: deputy.certPem,
          // The roster rides to the DEPUTY and is stripped for everyone else in `push` below (RFC
          // §7.4). It is refreshed on every push, so an enrollment, a removal or a `reconnect` reaches
          // the deputy on the same body that was going there anyway.
          roster: rosterRowsOf(held.peers),
          address: selfAddress(held),
        };
      },
      push: (link, payload) => {
        // TO THE DEPUTY AND ONLY TO THE DEPUTY. An ordinary peer discards a roster it is sent
        // (`checkWarrantPush`), so this is not a security boundary — it is the wire cost, and a
        // certificate for every member on every push to every member is a body nobody reads.
        if (link.memberId === payload.warrant.deputyMemberId) return client.warrant(link, payload);
        const trimmed: WarrantPush =
          payload.deputyCertPem === undefined
            ? { warrant: payload.warrant, address: payload.address ?? "" }
            : { warrant: payload.warrant, deputyCertPem: payload.deputyCertPem, address: payload.address ?? "" };
        return client.warrant(link, trimmed);
      },
    },
    // RFC §6.5: keep the DEPUTY's copy of the paired-device registry current, and nobody else's.
    // Hashes only, and never merged into that machine's own registry — the reasoning is in
    // `bridge/crew/standby-devices.ts` and in the amended note at `bridge/server.ts`.
    pairing: {
      deputy: () => trustStore.current()?.deputy ?? null,
      current: () => {
        const held = trustStore.current();
        if (held === null || held.crew === null) return null;
        // `null` is "nothing to send" (lead.ts): an unreadable registry must not reach the deputy as
        // an empty list, which would revoke every phone at its standby door.
        const own = readableRegistry();
        if (own === null) return null;
        const devices = syncedDevicesOf(own);
        return {
          sync: { crewId: held.crew.crewId, leadMemberId: held.self.memberId, devices },
          digest: syncDigest(devices),
        };
      },
      push: (link, sync) => client.pairing(link, sync),
      // §18.14's refusal, carried to the checkpoint so `collie crew status` here can name the labels.
      // An empty list would be a warning with nothing to rename in it, so it reads as "no finding".
      collision: (labels) => {
        pairingCollision = labels === null || labels.length === 0 ? null : { at: Date.now(), labels };
      },
    },
    // §25: the tricks this lead runs, to the DEPUTY only, as an inert copy it starts only at the
    // person's takeover tap. Read off this lead's approved copies, never its live folders.
    carry: [
      ...(() => {
        // §25: the Hill's open Decisions, beside the tricks, to the same deputy by the same rules.
        const sync = new HillCopySync({
          source: { view: (max) => hill.carryView(max), media: (id, m) => hill.carryMedia(id, m), tricks: (ids) => carriedMapRecords(cfg.stateDir, ids) },
          client: { list: (link, body) => client.carryPost(link, "hill-copy", body), media: (link, body) => client.carryPost(link, "hill-copy/media", body) },
        });
        hillCopySync = sync;
        return [{ name: "copy of the open asks", deputy: () => trustStore.current()?.deputy ?? null, sync: (link: CrewLink, body: JsonValue | undefined) => sync.run(link, body) }];
      })(),
      ...(() => {
      const configRoot = tricksConfigRoot;
      if (configRoot === null) return [];
      const sync = new TricksCopySync({
        read: () => leadTricks(cfg.stateDir, configRoot),
        client: {
          list: (link, body) => client.carryPost(link, "tricks-copy", body),
          code: (link, body) => client.carryPost(link, "tricks-copy/code", body),
          state: (link, body) => client.carryPost(link, "tricks-copy/state", body),
        },
      });
      tricksCopySync = sync;
      return [{ name: "copy of the tricks", deputy: () => trustStore.current()?.deputy ?? null, sync: (link: CrewLink, body: JsonValue | undefined) => sync.run(link, body) }];
    })(),
    ],
    // ADR 0127 point 5: the crew's launcher rows to the DEPUTY, beside its device registry. The rows
    // are the ones a launch on this lead matches, its own and any copy it serves after a takeover.
    launchersCopy: {
      deputy: () => trustStore.current()?.deputy ?? null,
      current: async () => {
        const held = trustStore.current();
        if (crewLauncherRows === null || held === null || held.crew === null) return null;
        const rows = copiedRowsOf(await crewLauncherRows(), homedir());
        return { rows, digest: copyDigest(rows) };
      },
      push: (link, rows) => client.launchersCopy(link, rows),
    },
    // §18.10's fast path: a member told this lead, in as many words, that it follows somebody else.
    // Best-effort and time-boxed (it works only while this lead is still in that member's anchor
    // list), so it is a shortcut on top of the boot gate and never a replacement for it.
    onLeadConflict: (memberId, proof) =>
      void (async () => {
        if (deposed !== null) return;
        deposed = await applyDeposition(proof, `"${memberId}" says it follows another lead`);
      })(),
  });
})();

// Walky talky's lead half (§21): a message for another member goes to that member through the lead's
// own forward, with this lead's attestation beside it; `who` lists every member's agent panes from the
// bodies the sweep already holds.
if (crewLead !== undefined && walkyMemberId !== null) {
  const lead = crewLead;
  walkyMemberVersion = (memberId) => lead.contributions().find((c) => c.state.memberId === memberId)?.state.version ?? null;
  // §22: a session on a member this lead cannot reach now, by the sweep's own reading (the one `who`
  // shows as `unreachable`). Its Decisions wait.
  hillOffline = (address) => {
    const at = parseAddress(address);
    if (at === null || at.kind !== "pane") return null;
    // The lead's own sessions are not a contribution, so they never read as away.
    const member = lead.contributions().find((c) => c.state.memberId === at.memberId);
    if (member === undefined) return null;
    return member.state.health === "reachable" ? null : member.name;
  };
  hillMembers = () => lead.contributions().map((c) => ({ memberId: c.state.memberId, reachable: c.state.health === "reachable", sessions: c.body?.sessions ?? null }));
  walkyLeadHalf = {
    route: leadRouteRemote({
      self: walkyMemberId,
      // A member whose reported version predates walky talky is refused `older member` without a dial.
      older: (memberId) => olderThanWalky(lead.contributions().find((c) => c.state.memberId === memberId)?.state.version ?? null, crewVersion, compareSemver),
      // A member below 1.26.1 never rests a pane: a `wake` message goes to it as a plain send.
      olderThanWake: (memberId) => olderThanWake(lead.contributions().find((c) => c.state.memberId === memberId)?.state.version ?? null, crewVersion, compareSemver),
      // A member below 1.29.0 cannot check the space border (M98): this lead checks it for it, from the
      // sweep's pane list and its own log, and sends it the message without the space and outside lines.
      olderThanSpace: (memberId) => olderThanSpace(walkyMemberVersion(memberId), crewVersion, compareSemver),
      border: (message, memberId, paneId) => walky.deliverer.remoteBorder(message, memberId, paneId),
      members: () => (trustStore.current()?.peers ?? []).filter(isActiveMember).map((member) => member.memberId),
      // A message from another member travels with that member's pinned certificate and this lead's
      // voucher, so the receiving member checks the origin itself (§21, added 2026-10-18).
      senderCert: (memberId) => (trustStore.current()?.peers ?? []).find((member) => member.memberId === memberId && isActiveMember(member))?.certPem ?? null,
      signing: () => {
        const held = trustStore.current();
        return held === null || held.crew === null ? null : { keyPem: held.self.keyPem, crewId: held.crew.crewId };
      },
      post: async (memberId, segment, payload, signal): Promise<CrewDialAnswer> => {
        const resolved = lead.resolve({ kind: "member", id: memberId });
        if (resolved === undefined || resolved.kind !== "peer") return { kind: "refused", reason: "no such member" };
        const url = new URL(`http://collie.invalid/api/pane/${encodeURIComponent(segment)}/walky`);
        url.searchParams.set("host", memberId);
        // The leg's signal rides the forward: at the leg's bound the member's dial is aborted, its answer
        // body included, not only no longer waited for (review round 9).
        const req = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: payload, signal });
        const res = await lead.forward(req, url, resolved, {
          device: null,
          audit: (entry) => audit.record({ action: entry.action, host: entry.host, device: null, detail: forwardAuditDetail(entry) }),
        });
        const body = await res.json().catch(() => null);
        // SAFETY: `Response.json()` output IS a JsonValue by construction; only `code` and `error` are read here.
        const row = asJsonObject(body as JsonValue);
        // The lead's own refusals (§10.3): nothing reached the member, or it may have and is not re-sent.
        if (row?.code === "write_outcome_unknown") return { kind: "unknown", reason: "crew: outcome unknown" };
        if (row?.code === "host_unreachable" || row?.code === "host_incompatible") {
          return { kind: "refused", reason: asJsonString(row.error) ?? String(row.code) };
        }
        // SAFETY: as above.
        return { kind: "answer", status: res.status, body: body as JsonValue | null };
      },
    }),
    targets: () =>
      crewTargets(
        lead.contributions().map((c) => ({ memberId: c.state.memberId, name: c.name, reachable: c.state.health === "reachable", body: c.body })),
        !cfg.redact,
      ),
    skipped: () =>
      crewSkipped(
        lead.contributions().map((c) => ({ memberId: c.state.memberId, name: c.name, reachable: c.state.health === "reachable", body: c.body })),
        !cfg.redact,
        (pane) => isResting(pane, Date.now()),
      ),
  };
}

/**
 * `GET /api/crew`'s body, asked for per request and answered from memory (bridge/crew/status-wire.ts).
 *
 * `undefined` unless this process leads a crew, which is the route's 404 for a solo instance and for
 * a peer alike (ADR 0013: a peer is not a front door). The closure still re-reads
 * `trustStore.current()` on every call — a cached value, no disk — because a rotation, a
 * `crew remove` or a `crew deputy` in another process lands there while this one runs, and a body
 * composed from a snapshot taken at boot would report a roster the operator has already changed.
 *
 * Nothing here can dial: `contributions()` is the sweep's own ledger, read, never refreshed.
 */
const crewStatus =
  crewLead === undefined
    ? undefined
    : (): CrewStatusResponse | null => {
        const data = trustStore.current();
        if (data === null) return null;
        return crewStatusBody({
          store: data,
          self: crewSelfOf(data),
          // The same string `hello` answers with (§7.1) — resolved once at boot, like the crew
          // router's, so the two surfaces cannot name this build two different versions.
          version: crewVersion,
          mux: cfg.mux,
          ...hostSource(),
          peers: crewLead.contributions(),
          now: Date.now(),
        });
      };

// THE SWEEP RIDES THE EXISTING POLL — there is no second timer (§10.1, §11). The primary session's
// engine is the lead's clock: it is created eagerly, never disposed, and already ticks at
// COLLIE_POLL_MS (relaxing to the idle cadence with the herd), so the crew inherits the exact
// cadence and idle relaxation the herd link has. `onTick` rather than `onUpdate` so a local Herdr
// outage cannot freeze a healthy peer's freshness.
// A DEPOSED collie stops polling (§18.12): its roster is void as a *lead's* roster, and dialling it
// would be a second lead's traffic on a crew that has already moved on. It keeps the roster's
// CONTENTS — the self-heal reads the new lead's certificate out of it — but it dials nobody.
/**
 * §20's SECOND immediate sweep: this lead's own health gate has settled.
 *
 * It also does the re-derivation a restart needs. An update restarts this very process, so the run
 * that started the crew levelling belongs to a bridge that no longer exists — the record on disk is
 * what survives it, and reading it here is what makes a restarted lead pick the turns back up
 * instead of leaving every member waiting for the next confirm. `UpdateTurns.begin` is idempotent
 * per run id, so the sweep fires once and the queue is rebuilt from the roster, never from disk.
 */
let settledRunId: string | null = null;
function settleUpdateGate(): void {
  const start = crewTurnStart(readUpdateRun(cfg.stateDir));
  if (start === null) return;
  if (start.runId === settledRunId) return;
  settledRunId = start.runId;
  // A RUN OLDER THAN THE WALL CLOCK IS OVER (M20/01). The record on disk survives a crash, a power
  // cut and a week of downtime, and re-deriving the queue from it would start levelling peers
  // against a confirm the operator gave long ago and has every right to consider finished. The leg
  // wall clock is the same bound the live run uses, so a run cannot end one way in memory and
  // another way across a restart.
  const age = Date.now() - start.at;
  if (start.at > 0 && age >= LEG_WALL_CLOCK_MS) {
    console.log(
      `[crew] update ${start.runId}: not levelling, that run finished ${Math.round(age / 60_000)} minutes ago`,
    );
    return;
  }
  // The one line an operator can grep for in the BRIDGE's own journal, which is the journal they
  // are already tailing. The update that wrote this record ran under a transient `--collect` unit
  // whose name nobody knows and whose journal outlives it by nothing, so a trace left only there is
  // a trace left nowhere. Once per run id per process, so a poll tick cannot make it a stream.
  console.log(`[crew] update ${start.runId}: levelling peers to ${start.to}`);
  updateTurns.begin(start.runId, start.to, Date.now(), start.down);
  crewLead?.resweep();
}

// ── Machines: every machine's load (ADR 0084) ────────────────────────────────
// Every collie samples itself — a peer for the `machineStats` sibling it answers its lead with, a lead
// and a solo collie for their own row. The sampler reads `/proc` (Linux) or `node:os` and nothing
// else, except on macOS, where one async, killed-after-1-s `vm_stat` run per sample gives the memory
// Activity Monitor shows, served one tick late (machine-stats.ts, VmStatWatch). Only a lead and a solo collie keep the watch: the day of minutes,
// the alert rules and the push. A peer is not a front door (ADR 0013), so it has no Machines page.
const machineSampler = new MachineSampler({
  host: HOST,
  readText: (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  },
  // Only macOS runs a command (`vm_stat`). Async, never awaited by the tick, killed after 1 s; any
  // failure resolves null.
  run: async (command, args) => {
    try {
      const proc = Bun.spawn([command, ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", env: { LC_ALL: "C" } });
      const timer = setTimeout(() => proc.kill("SIGKILL"), 1000);
      try {
        const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
        return code === 0 ? text : null;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    }
  },
  os: { cpus, totalmem, freemem, loadavg },
  now: Date.now,
  // The disks that hold the home folder, the root (the system drive on Windows) and the state folder.
  // Every read is async and started, never awaited, from the sampler's tick (machine-disks.ts).
  disks: new DiskWatch({
    platform: HOST.platform,
    paths: [homedir(), HOST.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : "/", cfg.stateDir],
    statfs: (path) => statfsAsync(path),
    dev: async (path) => (await statAsync(path)).dev,
    realpath: (path) => realpathAsync(path),
    mounts: () => readFileAsync("/proc/self/mounts", "utf8").catch(() => null),
    now: Date.now,
  }),
});

/**
 * The machines a lead or a solo collie answers for, read on every call. A lead's list is the crew
 * overview's own rows (the same closure `GET /api/crew` answers from), so the two pages cannot name a
 * machine two ways. A solo collie that never enrolled has no member id and answers as `local`.
 */
function machineRoster(): MachineRosterEntry[] {
  const data = trustStore.current();
  return machineRosterOf(
    crewStatus?.() ?? null,
    data === null ? { id: SOLO_MACHINE_ID, name: hostname() } : crewSelfOf(data),
  );
}

const machineWatch =
  crew.mode === "peer"
    ? undefined
    : new MachineWatch({
        now: Date.now,
        roster: machineRoster,
        history: await loadMachineHistory(cfg.stateDir, Date.now()),
        alerts: await MachineAlertStore.load(cfg.stateDir),
        saveHistory: (history, now) => saveMachineHistory(cfg.stateDir, history, now),
        // The cache warning's two gates, for the cache warning's reason (ADR 0042): quiet hours apply,
        // and the operator's switch for the kind is read live.
        muted: () => snooze.isMuted(),
        enabled: () => notifyPrefs.current().machines,
        send: (msg) => void push.send(msg),
        // A deposed lead's roster is void (§18.12): it stops sweeping, and it must stop judging and
        // pushing about machines it no longer answers for, and stop recording its own minutes too.
        active: () => deposed === null,
      });

// The same tick the crew sweep rides (CREW_PROTOCOL.md §10.1, §11): no second timer. The sampler reads
// at most once every 15 s, or every 5 s while a phone has the Machines list or the Crew tab open (the
// watch says which, `machines.ts` holds the arithmetic); a peer has no watch and always reads at the
// slow rate. The watch judges once a minute.
registry.get()?.engine.onTick(() => {
  const sample = machineSampler.tick(machineWatch?.sampleEveryMs());
  if (machineWatch === undefined) return;
  if (sample !== null) {
    const self = machineRoster().find((m) => m.isLead);
    if (self !== undefined) machineWatch.observe(self.id, sample, Date.now());
  }
  machineWatch.tick();
});

if (crewLead) {
  registry.get()?.engine.onTick(() => {
    if (deposed !== null) return;
    settleUpdateGate();
    void crewLead.sweep();
  });
}

/**
 * The client the TAKEOVER dials with. A deputy is a peer — it has no `peers` in its own store — so its
 * pins come out of the roster that rode the warrant push (RFC §7.4) plus its own lead, and nowhere
 * else. It signs no request bodies: the deputy is in nobody's roster, so a §8.6 signature could only
 * ever fail to verify and become a refusal. What authenticates it is the pinned handshake against the
 * certificate the receiver anchored, plus the dial attestation naming which anchor is calling.
 *
 * **Except toward the LEAD, where there is no handshake to pin** — its crew surface rides a front
 * door that terminates TLS before the process ({@link takeoverDialTls}). There the crew secret and
 * the dial attestation are the whole of it, and both ride EVERY call this client makes.
 */
/**
 * A member's one dial to its lead for walky talky (§21): the ordinary crew client, signed per §8.6
 * and attested on every dial, with no pin for the lead (its address is a front door that terminates
 * TLS, the CLI's rule). Built on first use and kept (`walkyLeadClient`): the store is read on every dial.
 */
async function walkyToLead(payload: string, route: string = CREW_WALKY_ROUTE, budgetMs: number = WRITE_BUDGET_MS): Promise<CrewDialAnswer> {
  const data = trustStore.current();
  const lead = data?.lead ?? null;
  if (data === null || lead === null) return { kind: "refused", reason: "this machine has no lead" };
  walkyLeadClient ??= new PeerClient({
    self: data.self.memberId,
    secret: () => trustStore.current()?.crew?.secret ?? null,
    timeoutMs: crewTimeoutBudget(cfg.pollMs),
    patientTimeoutMs: crewHelloBudget(cfg.pollMs),
    fetch: (url, init) => fetch(url, init),
    sign: (parts) => signRequest(trustStore.current()?.self.keyPem ?? data.self.keyPem, parts),
    dialSign: (parts) => signDial(trustStore.current()?.self.keyPem ?? data.self.keyPem, parts),
    tls: (link) => takeoverDialTls(trustStore.current(), link.memberId),
  });
  const outcome = await walkyLeadClient.proxy(
    { memberId: lead.memberId, address: lead.address },
    route,
    undefined,
    // Read in full below, so it ends by the whole-answer deadline (review round 9).
    { method: "POST", headers: { "content-type": "application/json" }, body: payload, bodyMax: CREW_JSON_MAX, bodyDeadlineMs: wholeDeadlineMs(budgetMs) },
    budgetMs,
    true,
  );
  if (outcome.ok) {
    const body = await outcome.value.json().catch(() => null);
    // SAFETY: `Response.json()` output IS a JsonValue by construction; `receiptsOfAnswer` reads it.
    return { kind: "answer", status: outcome.status, body: body as JsonValue | null };
  }
  // Nothing was sent, or the lead answered and refused: the message did not land there.
  if (outcome.state !== "unreachable") return { kind: "refused", reason: `lead: ${outcome.reason}` };
  if (outcome.authRefused === true) return { kind: "refused", reason: "signature" };
  if (outcome.attempted === false) return { kind: "refused", reason: `lead: ${outcome.reason}` };
  // It may have landed (§10.3): never re-sent, and said so.
  return { kind: "unknown", reason: `crew: ${outcome.reason}` };
}

/**
 * The lead's push of a member's walky outcomes (§21, added 2026-10-18): `POST /crew/v1/walky/outcomes`
 * on that member, through this lead's own crew client, pinned and attested like every lead → peer dial.
 */
async function walkyPushOutcomes(memberId: string, payload: string): Promise<CrewDialAnswer> {
  const lead = crewLead;
  const client = crewLeadClient;
  if (lead === undefined || client === null) return { kind: "refused", reason: "this machine does not lead" };
  const resolved = lead.resolve({ kind: "member", id: memberId });
  if (resolved === undefined || resolved.kind !== "peer") return { kind: "refused", reason: "no such member" };
  const outcome = await client.walkyOutcomes(resolved.link, payload);
  if (outcome.ok) {
    const body = await outcome.value.json().catch(() => null);
    // SAFETY: `Response.json()` output IS a JsonValue by construction; only the status is acted on.
    return { kind: "answer", status: outcome.status, body: body as JsonValue | null };
  }
  if (outcome.state === "unreachable" && outcome.attempted !== false && outcome.authRefused !== true) return { kind: "unknown", reason: `crew: ${outcome.reason}` };
  return { kind: "refused", reason: outcome.reason };
}

function takeoverClient(data: TrustStoreData): PeerClient {
  return new PeerClient({
    self: data.self.memberId,
    secret: () => trustStore.current()?.crew?.secret ?? null,
    timeoutMs: crewTimeoutBudget(cfg.pollMs),
    patientTimeoutMs: crewHelloBudget(cfg.pollMs),
    fetch: (url, init) => fetch(url, init),
    dialSign: (parts) => signDial(trustStore.current()?.self.keyPem ?? data.self.keyPem, parts),
    // Re-read from the store on every dial, and NOT the same answer for every member: a witness is
    // pinned to the certificate the warrant push carried, and the LEAD is dialled with no pin at all,
    // because a lead's address is a front door that terminates TLS before the process
    // (`bridge/crew/transport.ts`'s note; the CLI's dials were fixed the same way in `b126989`).
    // The rule is a pure function of the store, so it is decided — and tested — in `takeover.ts`.
    tls: (link) => takeoverDialTls(trustStore.current(), link.memberId),
  });
}

/**
 * RFC §7, wired: the exchange, the local commit, and the one restart in this file.
 *
 * **The restart is the deliberate exception to "the bridge does not restart itself".** Every other
 * membership change says so in the journal and waits for `collie restart`, because the supervision
 * tier is the CLI's knowledge. This one cannot: the operator asked from a phone, on the bad day, and
 * a machine whose store says `lead` while its process still runs a peer's pinned listener is a
 * machine nobody can reach. So it commits, says so, and exits — a supervised install (systemd
 * `Restart=always`, the Herdr plugin) comes straight back up as the lead, and an unsupervised one is
 * left with a store that is correct and a message naming the command.
 */
/**
 * §25: the copies are held for the whole exchange, so the lead's syncs take nothing while it runs: what
 * the page showed (the door checked its mark just before this) is what the tap leaves for the next boot.
 * The hold waits for a write in flight, then the mark is read again (review 7 R5): a list that landed
 * between the door's check and the hold refuses the tap as changed, and the page is drawn again.
 */
async function performTakeover(deviceLabel: string, shown: string | null): Promise<TakeoverAnswer> {
  const release = await holdForTap([tricksCopyStore, hillCopyStore], shown, () => carriedSeen(tricksCopyStore, hillCopyStore));
  if (release === null) return { ok: false, message: CARRIED_CHANGED, changed: true };
  try {
    return await performTakeoverHeld(deviceLabel);
  } finally {
    release();
  }
}

async function performTakeoverHeld(deviceLabel: string): Promise<{ ok: boolean; message: string }> {
  const data = trustStore.current();
  if (data === null || data.lead === null) {
    return { ok: false, message: takeoverMessage({ kind: "refused", reason: "no-roster" }) };
  }
  const client = takeoverClient(data);
  const outcome = await runTakeover({
    warrant: () => (holdsOwnWarrant() ? (currentWarrant(trustStore.current())?.warrant ?? null) : null),
    leadLink: () => {
      const held = trustStore.current();
      return held?.lead === null || held?.lead === undefined
        ? null
        : { memberId: held.lead.memberId, address: held.lead.address };
    },
    witnesses: () => {
      const held = trustStore.current();
      if (held === null) return [];
      return (held.standbyRoster ?? [])
        .filter((r) => r.memberId !== held.self.memberId && r.memberId !== held.lead?.memberId)
        .map((r) => ({ memberId: r.memberId, address: r.address }));
    },
    address: () => selfAddress(data) || `${cfg.host}:${cfg.port}`,
    hello: (link) => client.hello(link),
    ask: (link, body) => client.takeover(link, body),
    commit: async (confirmed): Promise<CommitOutcome> => {
      const held = trustStore.current();
      if (held === null || held.lead === null) return { kind: "refused", reason: "commit-failed" };
      const roster = held.standbyRoster ?? null;
      if (roster === null) return { kind: "refused", reason: "no-roster" };
      // RFC §6.5: the synced entries become this machine's OWN paired devices at commit and only at
      // commit, because after it this machine IS the lead and the phone must keep working against the
      // credential it already holds. A label collision refuses the whole takeover and writes nothing —
      // checked BEFORE the store is rewritten, so a refusal really does leave everything as it was.
      const devices = syncedDevices();
      // An unreadable registry cannot be checked for a collision, and adopting into it would write a
      // torn reading back: refuse before anything is written, as a collision does.
      const own = readableRegistry();
      if (own === null) return { kind: "refused", reason: "commit-failed" };
      const clash = collidingLabels(own, devices);
      if (clash.length > 0) return { kind: "refused", reason: "pairing-collision", labels: clash };
      // §25: the role change below would otherwise remove the copies before this tap adopts them.
      const release = await holdCopies([tricksCopyStore, hillCopyStore]);
      try {
        const formerLead = held.lead.memberId;
        const result = await commitCrewChange(trustStore, audit, (current) =>
          current === null ? null : adoptLeadership(current, { roster, confirmed, now: Date.now() }),
        );
        if (result === null) return { kind: "refused", reason: "commit-failed" };
        const collisions = await pairing.adopt(devices);
        if (collisions.length > 0) {
          // Belt and braces: the read-only check above already passed, so reaching this means the
          // registry changed underneath. The store is already a lead's, which is the state that matters;
          // say so rather than pretending the adoption happened.
          console.warn(`[crew] takeover: could not adopt ${collisions.join(", ")} — rename or revoke, then re-pair.`);
        }
        // §25: the copies are adopted at the next boot, as the lead; the restart below is that boot.
        try {
          await writeAdoptMarker(cfg.stateDir, { lead: formerLead, by: "takeover", at: Date.now() });
        } catch (err) {
          console.warn(`[crew] takeover: could not leave the copies for the next boot: ${err instanceof Error ? err.message : String(err)}`);
        }
        return { kind: "committed", pending: result.pending };
      } finally {
        release();
      }
    },
    now: Date.now,
  });

  const message = takeoverMessage(outcome);
  audit.record({
    action: "crew.takeover",
    device: deviceLabel,
    detail: { outcome: outcome.kind === "committed" ? "committed" : outcome.reason },
  });
  if (outcome.kind !== "committed") return { ok: false, message };
  console.warn(
    `[crew] TOOK OVER — this machine is the lead of crew "${data.crew?.name ?? "?"}" now (warrant ` +
      `generation ${currentWarrant(trustStore.current())?.warrant.generation ?? 0}), confirmed by ` +
      `${outcome.repinned.length} peer(s). Exiting ${TAKEOVER_RESTART_EXIT} so the supervisor brings ` +
      "this machine back up in LEAD mode — that status is non-zero on purpose, because `Restart=" +
      "on-failure` does not revive a clean exit. If nothing restarts this process, its supervision is " +
      `unmanaged: run \`${restartCommandFor(installKind, restartLane)}\` here.`,
  );
  // Long enough for the answer above to reach the phone, short enough that the failover proxy's next
  // health check finds a lead. Not unref'd: this timer is the whole remaining purpose of the process.
  setTimeout(() => process.exit(TAKEOVER_RESTART_EXIT), 1000);
  return { ok: true, message };
}

/** The door proper — peer-only. A lead binds the port above for its health answer and nothing else. */
const standbyDoor = standbyStore === null ? null : createStandbyDoor({
  // What this machine is running, for the updater's health gate reading this port (M15/05) — the
  // same `<semver>+<sha>` `/api/health` answers with, and the same bundle id `/api/config` reports.
  version: crewVersion,
  build: () => buildId(),
  facts: (): StandbyFacts => {
    const held = trustStore.current();
    const roster = held?.standbyRoster ?? [];
    return {
      warrantsSelf: holdsOwnWarrant(),
      silentForMs: silenceOf(leadContact.facts(), Date.now()),
      armMs: standbyArmMs,
      deviceCount: syncedDevices().length,
      witnessCount: roster.filter(
        (r) => r.memberId !== held?.self.memberId && r.memberId !== held?.lead?.memberId,
      ).length,
      leadMemberId: held?.lead?.memberId ?? null,
      selfMemberId: held?.self.memberId ?? "this machine",
      crewName: held?.crew?.name ?? null,
    };
  },
  devices: syncedDevices,
  takeover: (device, shown) => performTakeover(device, shown),
  // §25: what the tap starts again, read off this machine's own disk, never off the lead's word.
  carried: async () => ({
    tricks: await tricksStartingAtTap(tricksCopyStore, cfg.stateDir, tricksConfigRoot),
    questions: (await hillCopyStore?.openCount()) ?? 0,
  }),
  seen: () => carriedSeen(tricksCopyStore, hillCopyStore),
});

/**
 * The standby door's listener (RFC §6.2), or nothing at all.
 *
 * **`COLLIE_STANDBY_PORT` absent ⇒ nothing is bound**, and a deputy without it is a plain peer that
 * can still be taken over from a keyboard by §14's promotion. Collie BINDS this; it publishes
 * nothing — no `tailscale serve`, never `funnel`, no ownership record (ADR 0001 untouched).
 *
 * **This is its OWN listener on its OWN address (`COLLIE_STANDBY_HOST`), and that is why neither
 * loopback gate reaches it.** The bind refusal above reads `COLLIE_HOST`, and the peer-address check
 * lives in `server.ts`'s `fetch`; this door binds elsewhere and answers here. It is meant to be
 * dialled from off-box — a failover proxy is the whole point (ADR 0028) — and what admits its one
 * action is the operator's own pairing credential, not the address it arrived from. Don't route it
 * through the front door's `fetch` to "share" those gates: that would refuse the very caller it exists
 * for.
 *
 * **A LEAD with the key set binds it too, and answers only the health check.** That is not an
 * oversight in the other direction: a failover proxy's fallback backend points at THIS port
 * (RFC §14.2), so a deputy that took over and came back up as the lead would leave the proxy
 * health-checking a closed port and swinging the phone back onto the machine that died. One port,
 * one question — *should anything route here?* — and a lead answers it `200` on both of its ports.
 */
const standbyPort = standbyPortOf(process.env);
/**
 * Run a listen, or end the process (issue 699). Bun throws when a door cannot listen, and this
 * module starts at top level, so the throw would fail the import while the hold socket, the walky
 * socket, the poll loop and the timers kept a bridge with no listener alive. launchd, systemd and
 * the Windows task restart only an exit, so the line below is printed and the process exits 1.
 */
function listenOrExit<T>(door: "front door" | "standby door", host: string, port: number, listen: () => T): T {
  try {
    return listen();
  } catch (err) {
    console.error(
      listenFailureLine({
        door,
        host,
        port,
        code: err instanceof Error && "code" in err ? String(err.code) : undefined,
        message: err instanceof Error ? err.message : String(err),
        interfaces: interfaceAddresses(),
      }),
    );
    process.exit(1);
  }
}

const standbyServer =
  standbyPort === null || bootTrust === null
    ? null
    : listenOrExit("standby door", standbyHostOf(process.env), standbyPort, () => Bun.serve({
        hostname: standbyHostOf(process.env),
        port: standbyPort,
        fetch: async (req) => {
          const url = new URL(req.url);
          // Three kinds of machine answer here, in the order their states supersede one another: a
          // DEPOSED collie fails the check (§18.12), a LEAD passes it, and a peer holding a warrant
          // runs the door. A path nobody owns gets a bare 404 with no body worth reading — three
          // routes exist on this port and nothing else does.
          // `/standby/update` FIRST, before every role: an update restarts the front door, so this
          // is the one door still answering in the window the operator most wants to look (M15/04).
          // It is the same file `/api/update/check` reports, read through the same staleness rule.
          const update = standbyUpdateAnswer(req, url, () => readUpdateRun(cfg.stateDir));
          if (update !== null) return withStandbyVersion(update, crewVersion);
          const answered =
            deposed !== null
              ? deposedAnswer(deposed, outcomeNow(deposed, leadContact.facts()), url, collieInstance)
              : (frontDoorHealth(crew.mode, url) ?? (standbyDoor === null ? null : await standbyDoor(req, url)));
          // STAMPED HERE, ONCE, so it covers every answer this port can make — including the 404 for
          // a path nobody owns and the deposed page, which are exactly the answers a runner probing a
          // machine mid-update is most likely to meet (M15/05).
          return withStandbyVersion(answered ?? new Response("not found", { status: 404 }), crewVersion);
        },
      }));

if (standbyServer !== null && standbyDoor !== null) {
  console.log(
    `[crew] standby door listening on http://${standbyHostOf(process.env)}:${standbyPort} — it arms ` +
      `after ${Math.round(standbyArmMs / 1000)}s of silence from this peer's lead, and only while a ` +
      "verified warrant names this machine and its lead has synced a paired device here.",
  );
} else if (standbyServer !== null) {
  console.log(
    `[crew] standby port ${standbyPort} answers the failover proxy's health check only — this collie ` +
      "is not a deputy standing by.",
  );
}

// Collie tricks (M94 slice 01): the runner over `<configDir>/tricks/`. It reads nothing but a missing
// folder until the operator makes one, writes nothing until a trick is switched on and runs, and its
// timers wait for a paired phone to look (bridge/tricks/service.ts).
/**
 * One of this machine's own agent panes, read for a trick's inputs (M99 slice 6): its Files root off the
 * live snapshot of every runtime (bridge/server.ts `agentPaneFilesRoot`), then the Files view's walk and
 * reads. Shared by the lead's own fetch and a member's answer to its lead.
 */
async function readOwnPaneInputs(paneId: string, globs: readonly string[], have: ReadonlyMap<string, string>, budget: InputsBudget): Promise<WirePaneInputs> {
  const found = await agentPaneFilesRoot(registry.all().map((rt) => rt.engine.current()), paneId, homedir());
  if (found === null) return { state: "no-pane", files: [] };
  if (found.root === null) return { state: "no-folder", files: [] };
  return readPaneInputs({ root: found.root, home: homedir(), privateFolders: filesPrivateFolders(cfg) }, globs, have, budget, cfg.redact);
}

/** A crew answer's body as text, read only up to `cap` bytes, or null past it. */
async function readAnswerCapped(res: Response, cap: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) {
    void res.body?.cancel();
    return null;
  }
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > cap) {
      void reader.cancel();
      return null;
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// A contract 2 trick's inputs (M99 slice 6): this machine's own sessions read locally, and on a crew's
// lead each member's by one call (`POST /crew/v1/tricks/inputs`, CREW_PROTOCOL §23).
const tricksInputs = new TrickInputs({
  isOwn: (memberId) => isOwnId(bridgeId, memberId),
  readLocal: readOwnPaneInputs,
  member: (memberId) => {
    const found = crewLead?.contributions().find((c) => c.state.memberId === memberId);
    if (found === undefined) return null;
    // A member below 1.29.0 never gets the call: it would not know the route (§23).
    return { reachable: found.state.health === "reachable", older: olderThanTricksCrew(found.state.version ?? null, crewVersion, compareSemver) };
  },
  call:
    crewLead === undefined
      ? undefined
      : async (memberId, body): Promise<InputsCallResult> => {
          const lead = crewLead;
          const client = crewLeadClient;
          if (lead === undefined || client === null) return { kind: "failed" };
          const resolved = lead.resolve({ kind: "member", id: memberId });
          if (resolved === undefined || resolved.kind !== "peer") return { kind: "failed" };
          const outcome = await client.tricksInputs(resolved.link, body);
          if (!outcome.ok) return { kind: "failed" };
          return { kind: "answer", status: outcome.status, text: await readAnswerCapped(outcome.value, INPUT_ANSWER_BODY_MAX_BYTES).catch(() => null) };
        },
  // One line per run: the trick id, the file count and the bytes, never a name.
  audit: (detail) => audit.record({ action: "tricks.inputs", detail: { trick: detail.trick, files: detail.files, bytes: detail.bytes } }),
});

const tricksFolders = createSessionFolders(cfg.spacesFile ?? null);
// Where tricks run when this bridge schedules none: a peer names its lead, a deposed lead the one that deposed it.
const tricksRunsOn = (): TricksRunsOn | null => {
  if (crew.mode !== "peer" && deposed === null) return null;
  const lead = crew.mode === "peer" ? trustStore.current()?.lead?.memberId : deposed?.leadMemberId;
  return lead === undefined || lead === null ? {} : { lead };
};
const tricksLabels = createSessionLabels(cfg.spacesFile ?? null);
// A trick's repository facts for its About sheet (bridge/tricks/repo-facts.ts): stars and the last commit of a
// github.com repository, read lazily when a phone lists tricks, cached 6 h (1 h after a failed read) in memory
// and in the state folder, one read per repository at a time, at most 20 reads an hour for the whole bridge.
// No timer reads; a read that lands moves the tricks rev once, so the next list carries it.
let onRepoFacts = (): void => {};
const repoFacts =
  cfg.tricksDir === undefined
    ? undefined
    : new RepoFacts({
        stateDir: cfg.stateDir,
        fetch: (url, init) => fetch(url, init),
        onChange: () => onRepoFacts(),
        warn: (line) => console.warn(`[tricks] ${line}`),
      });
// The local API (M105 spec 03): a read-only Unix socket at `<stateDir>/api/sock`, open only while tricks
// are switched on AND tricks run on this bridge (TricksService tells it: never on a crew peer, a deputy, a
// deposed lead or Windows). No tricks folder, no socket ever. Every operation sees the
// bridge through `ApiWorld` (bridge/api/world.ts) alone: reads only.
// THE ONE CONDITION of the socket (decision 14, as Altan changed it on 2026-11-17): every start and stop
// of the local API goes through this function and nothing else decides it. "The local API is on while
// tricks are switched on, on a bridge where tricks run", with or without a trick on: the TricksService
// tells it (`onLocalApi`, from `TricksService.localApiWanted`: `switchedOn()` and `deps.active`) when it
// moves, on a scan and on every tick, so a switch written by the terminal closes the socket within a second.
const localApiWanted = (wanted: boolean): boolean => wanted;
// The API's world, once: the trick socket's table reads it, and so do the MCP endpoint's tools (M109 spec 03,
// `startServer({ apiWorld })`), so both faces see the bridge through the same narrow getters.
const apiWorld = buildApiWorld({
  version: () => collieVersion(rootDir),
  machine: () => bridgeId.id,
  // The one filter for real panes (review row 30): no trick session reaches an operation.
  panes: () => registry.all().flatMap((rt) => realAgentPanes(rt.engine.current().agents).map((pane) => ({ muxSession: rt.name, pane }))),
  instances: walkyInstances,
  bus: eventBus,
  accounts,
  inside: insideHub,
  // The phone's own read of a pane (server.ts `readPane`): same request shape, same hint.
  readScreen: async (muxSession, paneId, lines) => {
    const rt = registry.all().find((candidate) => candidate.name === muxSession);
    if (rt === undefined) return { ok: false };
    const grid = await rt.herdr.readGrid(paneId, recentRead(lines, paneReadHint(rt.engine, paneId)));
    return grid.ok ? { ok: true, text: grid.value.text, truncated: grid.value.truncated } : { ok: false };
  },
  hill,
  // `machines` (spec 04, decision 6): the Machines page's rows and the crew overview, from memory.
  machineWatch: machineWatch ?? null,
  crewStatus: () => crewStatus?.() ?? null,
  // A crew peer keeps no watch: its own row, from the sampler it serves its lead from.
  selfMachine: () => {
    const self = machineRoster().find((entry) => entry.isLead) ?? { id: bridgeId.id, name: hostname() };
    const row: MachineRow = { id: self.id, name: self.name, isLead: true, health: "reachable", alerts: {}, firing: [] };
    const sample = machineSampler.latest();
    if (sample !== null) row.sample = sample;
    return row;
  },
  defaultLines: cfg.readLines,
});
/** How often the lead looks at the program's messages held on members (M109 spec 04, decision 6). */
const CLIENT_SWEEP_MS = 10_000;

/** The lead's half of the client path for a program's message, or nothing on a bridge that leads no crew. */
function clientCrewDeps(): Pick<ClientSendDeps, "knowsMember" | "memberTakes" | "toMember" | "offToMember"> {
  const lead = crewLead;
  if (lead === undefined) return {};
  return clientCrewDoor(lead, (entry) => audit.record({ action: entry.action, host: entry.host, detail: forwardAuditDetail(entry) }));
}

// A program's message to one session and its mailbox (M109 spec 04): the HTTP routes and the MCP tools call it.
// Sessions are resolved as the local API resolves them; the delivery is walky's own.
const clientSend = new ClientSend({
  sessions: sessionViewOf(apiWorld),
  memberId: () => walkyMemberId,
  walky,
  enabled: () => cfg.walky,
  boxes: clientBoxes,
  inline: () => !walkySocketUp,
  audit: (action, detail) => audit.record({ action, detail }),
  // On a lead, a member's session by the client path, version 2 (bridge/walky/client-crew.ts). The forward's own
  // line names the member and the outcome; the text is in no line.
  ...clientCrewDeps(),
});
// A program's ask on the person's phone (M109 spec 04, build 2): the HTTP routes and the MCP tool call it.
const clientAsks = new ClientAsks({
  hill,
  boxes: clientBoxes,
  audit: (action, detail) => audit.record({ action, detail }),
});
// On a lead, the take-back across the crew (decision 6): every 10 seconds one look at the messages held on members;
// a dial only for a client that stopped working, once per member and client.
const clientSweepTimer = setInterval(() => void clientSend.sweepRemote(), CLIENT_SWEEP_MS);
clientSweepTimer.unref();
const localApi =
  cfg.tricksDir === undefined
    ? undefined
    : new ApiSocket({
        socketPath: apiSocketPath(cfg.stateDir),
        // The run tokens (M105 spec 05): a connection is answered only after its `hello` names the token of a
        // trick's live run. The table is the trick runner's; the socket sees it through this one function.
        tokens: {
          resolve: (token: string): RunTokenHolder | null => tricks?.resolveRunToken(token) ?? null,
          alive: (key: string): boolean => tricks?.runTokenAlive(key) ?? false,
        },
        // Exactly the API's world (bridge/api/world.ts `buildApiWorld`): the real services by narrow types;
        // the builder holds the one literal, `satisfies ApiWorld`, then `narrowWorld`.
        table: apiTable(apiWorld),
        granted: LOCAL_TIER_RIGHTS,
        platform: HOST.platform,
      });
// A trick's decisions go into the hill (M94, M96); `<stateDir>/hill/tricks.json` keeps the map.
const trickHill =
  cfg.tricksDir === undefined
    ? undefined
    : new TrickHill({
        stateDir: cfg.stateDir,
        // With the Hill switched off (`hill.isOn()`) a trick's Decisions are not posted, and the map stays.
        hill,
        // A key of another member resolves only when the run's own facts listed it (M99 slice 5), through
        // the lead's pane list, so a program cannot name a machine outside the crew.
        addressOf: (scopeKey, listed) => scopeKeyAddress(scopeKey, (memberId) => isOwnId(bridgeId, memberId), walkyMemberId ?? LOCAL_MEMBER, hillPlace, listed),
      });
// A trick added under the id of an earlier one starts with none of that one's agent views or Hill keys
// (approved.ts `forgetLeftovers`): the official list, the repository index and a proposal's yes call it.
const forgetTrick = (id: string): void => {
  views?.forgetTrick(id);
  trickHill?.forget({ id, name: id, memberId: bridgeId.id });
};
// At each good scan: the views and Hill keys of a trick id with no folder go (ADR 0168), so a remove that crashed
// after its commit, or a folder deleted by hand, leaves nothing a later trick of that id would inherit.
const pruneTrickStores = (present: ReadonlySet<string>): void => {
  views?.forgetAbsentTricks(present);
  trickHill?.forgetAbsent(present, bridgeId.id);
};
const tricks =
  cfg.tricksDir === undefined
    ? undefined
    : new TricksService({
        configDir: dirname(cfg.tricksDir),
        stateDir: cfg.stateDir,
        memberId: bridgeId.id,
        previousId: bridgeId.previous,
        keepId: bridgeId.keep,
        // A trick's decisions go into the hill (M94, M96); `<stateDir>/hill/tricks.json` keeps the map.
        decisions: trickHill,
        forgetTrick,
        pruneTrickStores,
        inputs: tricksInputs,
        crewWide: () => crewLead !== undefined,
        world: (memberId, opts) => {
          void tricksFolders.refresh();
          void tricksLabels.refresh();
          // The tap check asks for every session (fault A); a program's facts stay capped.
          const caps = opts?.all === true ? NO_FACTS_CAPS : FACTS_CAPS;
          const world = factsWorldOf({
            caps,
            memberId,
            machine: hostname(),
            runtimes: registry.all().map((rt) => {
              const now = rt.engine.current();
              return { name: rt.name, agents: now.agents, shellPanes: now.shellPanes, workspaces: now.workspaces };
            }),
            folderOf: (name) => tricksFolders.folderOf(name),
            labelOf: (name) => tricksLabels.labelOf(name),
            activeAt: (session, paneId) => activity.get(session, paneId)?.activeAt,
          });
          // On a crew's lead the facts list every member's sessions too, off the sweep's own bodies, read and
          // never refreshed (M99 slice 5). A solo bridge and a member see their own only.
          const lead = crewLead;
          const merged =
            lead === undefined
              ? world
              : crewFactsWorld(
                  world,
                  lead.contributions().map((c) => ({ memberId: c.state.memberId, name: c.name, reachable: c.state.health === "reachable", body: c.body })),
                  (id) => isOwnId(bridgeId, id),
                  caps,
                );
          const out: Omit<FactsWorld, "memberId"> = { machine: merged.machine, sessions: merged.sessions, spaces: merged.spaces };
          if (merged.sessionsOmitted !== undefined) out.sessionsOmitted = merged.sessionsOmitted;
          return out;
        },
        // Contract 2, bound parts (bound.ts): the walky instance token of a facts session's pane, the one the
        // phone's snapshot shows for it. This machine's own pane from the instance registry; a crew member's
        // from the lead's last sweep of it, kept only as the four characters the merge keeps; none fails closed.
        instanceOf: (sessionId) => {
          const colon = sessionId.indexOf(":");
          if (colon <= 0) return null;
          const memberId = sessionId.slice(0, colon);
          const paneId = sessionId.slice(colon + 1);
          if (isOwnId(bridgeId, memberId)) {
            const rt = registry.all().find((candidate) => candidate.engine.current().agents.some((view) => view.paneId === paneId));
            return rt === undefined ? null : walkyInstances.tokenOf(rt.name, paneId);
          }
          const body = crewLead?.contributions().find((c) => c.state.memberId === memberId)?.body ?? null;
          const instance = body?.agents.find((pane) => pane.paneId === paneId)?.instance;
          return instance !== undefined && INSTANCE_TOKEN.test(instance) ? instance : null;
        },
        // The binding generation (bound.ts): this machine's own pane's agent and the agent session it names,
        // the Send Protocol's generation. A crew member's pane has none on the wire: its binding is checked by
        // its token alone. A pane not among the agents now (gone, or a shell between two agents) reads null.
        generationOf: (sessionId) => {
          const colon = sessionId.indexOf(":");
          if (colon <= 0 || !isOwnId(bridgeId, sessionId.slice(0, colon))) return null;
          const paneId = sessionId.slice(colon + 1);
          for (const rt of registry.all()) {
            const view = rt.engine.current().agents.find((candidate) => candidate.paneId === paneId);
            if (view !== undefined) return `${view.agent}:${view.agentSession?.value ?? "-"}`;
          }
          return null;
        },
        env: process.env,
        // The shell of a run line, and the Windows gate (service.ts `gated`): on Windows no trick runs yet.
        platform: HOST.platform,
        // Only a lead or a solo bridge that is not deposed schedules tricks (§18.12): a peer, a deputy and
        // a deposed lead run no timer, so one trick never runs on two machines of a crew.
        active: () => crew.mode !== "peer" && deposed === null,
        // And says so: Settings → Tricks and `collie trick list` on such a machine name the lead that runs them.
        runsOn: tricksRunsOn,
        // Every version the bridge approves, declines or undoes, `auto` included, leaves an audit line; a remove
        // names the paired device that asked (ADR 0168).
        audit: (entry) => audit.record({ action: entry.action, device: entry.device ?? null, detail: entry.detail }),
        // A new version that waits gets its card on the Hill; the card goes when nothing waits any more.
        versions: versionCards,
        // Fault B: a trick stopped for its rights says so on the Hill too, once per trick and mismatch.
        rights: new RightsCards({ hill, warn: (line) => console.warn(`[tricks] ${line}`) }),
        repoFacts,
        // The switch for tricks as a whole: off, no program runs and no part draws (service.ts `switchedOff`).
        feature: tricksFeature,
        // The local API stands while `localApiWanted` says so (the tricks switch on, tricks run here); start and
        // stop run one at a time, and the rows are told after each so a trick's "the local API is off" note follows.
        onLocalApi: (wanted) => void Promise.resolve(localApiWanted(wanted) ? localApi?.start() : localApi?.stop()).finally(() => tricks?.apiMoved()),
        // A trick that declares `access` gets the socket's path in its facts while the socket stands (M105 spec 04).
        localApi: () => (localApi?.running() === true ? apiSocketPath(cfg.stateDir) : null),
        // A run token that dies ends every local API connection bound to it at once (M105 spec 05): an `events`
        // wait gives its slot back with the run, not 25 seconds later.
        runTokenEnded: (key) => localApi?.endToken(key),
        // A trick that lists `on` runs on the bus's events (bridge/tricks/triggers.ts).
        bus: eventBus,
      });
onRepoFacts = () => tricks?.repoFactsMoved();
tricks?.start();
// One scan at start, where a trick is on and tricks run here, so reacting tricks and the local API stand
// without a phone's look (TricksService.boot). It never throws.
void tricks?.boot();

// The official list (bridge/tricks/official-install.ts): what this release can add with a tap, and the
// add itself, in the runner's lane. Nothing is fetched until the person taps Add.
// One fetch at a time on this bridge, from the official list or from a repository's index.
const trickFetchSlot = new FetchSlot();
const officialTricks =
  tricks === undefined || cfg.tricksDir === undefined
    ? undefined
    : new OfficialTricks({
        slot: trickFetchSlot,
        configDir: dirname(cfg.tricksDir),
        stateDir: cfg.stateDir,
        env: process.env,
        runsOn: tricksRunsOn,
        // The Windows gate lives in the tricks service; the list asks it before anything is fetched.
        gate: () => tricks.gateLine(),
        // Tricks switched off as a whole: the list stays readable, an add or an update is refused.
        offLine: () => tricks.offLine(),
        lane: (work) => tricks.officialLane(work),
        audit: (entry) => audit.record({ action: entry.action, detail: entry.detail }),
        forgetTrick,
        repoFacts,
      });
// A repository's index (bridge/tricks/repo-index.ts): Settings, Tricks, "Add a trick from a repository". Nothing is
// fetched until the person taps; github.com, gitlab.com and codeberg.org only; the fetch slot is shared.
const repoTricks =
  tricks === undefined || cfg.tricksDir === undefined
    ? undefined
    : new RepoIndexTricks({
        configDir: dirname(cfg.tricksDir),
        stateDir: cfg.stateDir,
        env: process.env,
        slot: trickFetchSlot,
        runsOn: tricksRunsOn,
        gate: () => tricks.gateLine(),
        offLine: () => tricks.offLine(),
        lane: (work) => tricks.officialLane(work),
        audit: (entry) => audit.record({ action: entry.action, detail: entry.detail }),
        forgetTrick,
      });
// A fetch a stopped bridge left behind under <stateDir>/tricks/ goes now, before anyone can tap Add.
void officialTricks?.sweep();
void repoTricks?.sweep();

// The local door (ADR 0181): `<stateDir>/door/sock`. OFF until a person runs `collie door on`; the switch
// file is read again every two seconds (bridge/door/switch.ts), so the door opens and closes with no
// restart. `COLLIE_DOOR=off` locks it shut. Built before the front door so `startServer` can hand it the
// handler, first switched after it listens. No door on Windows or macOS in this build, and none where the
// peer credentials cannot be read (fail closed, one log line per reason).
let doorHandler: DoorHandler | null = null;
const doorLiveness = procBeaconLiveness();
const doorProc = procProbe();
const readProcText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
const doorParentOf = procParentOf(readProcText);
/**
 * A pane's foreground pids for the door's guard, from the asks' foreground book. A read through the door takes
 * a reading up to 30 s old (the age ADR 0180 allows for a mark), so a polling client starts at most one read per
 * pane in that time; a write needs one at most 3 s old (the age ADR 0180 demands before an answer). Null: no fact.
 */
function doorForegroundOf(session: string, paneId: string, write: boolean): Promise<readonly number[] | null> {
  return askForeground.within(session, paneId, write ? ASK_FOREGROUND_ANSWER_MS : ASK_FOREGROUND_MARK_MS);
}
// The bridge's own ancestors, read once: an unreadable one (the user's `systemd --user`) ends the guard's walk.
const doorSharedAncestors = ancestorsOf(process.pid, doorParentOf);
const doorSocket = !cfg.doorAllowed
  ? null
  : new DoorSocket({
      socketPath: doorSocketPath(cfg.stateDir),
      platform: HOST.platform,
      loadReader: () => loadPeerReader(HOST.platform),
      handler: () => doorHandler,
      startTimeOf: (pid) => doorLiveness.startTimeOf(pid),
      place: (pid, startTime, ask) =>
        placeDoorCaller(pid, startTime, {
          environOf: (p, names) => doorProc.environOf?.(p, names) ?? null,
          parentOf: doorParentOf,
          uidOf: procUidOf(readProcText),
          uid: process.getuid?.() ?? -1,
          sharedAncestors: doorSharedAncestors,
          startTimeOf: (p) => doorLiveness.startTimeOf(p),
          targets: () => {
            const live = new Set(registry.ordered().map((runtime) => runtime.name));
            return [...doorTargets].filter(([name]) => live.has(name)).map(([, target]) => target);
          },
          agentProcesses: () => edgeRouter?.agentProcesses() ?? [],
        }, ask),
      audit: (entry) => audit.record(entry),
    });
if (!cfg.doorAllowed) console.log("[door] no local door: COLLIE_DOOR=off locks it");
if ((process.env.COLLIE_DOOR ?? "").trim().toLowerCase() === "on") console.log("[door] COLLIE_DOOR=on turns nothing on; the door opens with `collie door on`");

/** Follow the door's switch: open or close the door when it moves, and write what happened for `collie door status`. */
let doorStamp: string | null | undefined;
let doorTurning = false;
const followDoorSwitch = async (): Promise<void> => {
  if (doorTurning) return;
  const stamp = doorSwitchStamp(cfg.stateDir);
  if (stamp === doorStamp) return;
  doorStamp = stamp;
  doorTurning = true;
  try {
    const on = readDoorSwitch(cfg.stateDir).on;
    let open = false;
    let reason: string | null = null;
    if (doorSocket === null) reason = on ? "COLLIE_DOOR=off locks it" : null;
    else if (on) {
      open = await doorSocket.start();
      reason = open ? null : doorSocket.closedReason();
    } else await doorSocket.stop();
    writeDoorState(cfg.stateDir, { pid: process.pid, open, reason, at: new Date().toISOString() });
  } catch (err) {
    console.warn(`[door] could not follow the switch: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    doorTurning = false;
  }
};

const server = listenOrExit("front door", cfg.host, cfg.port, () => startServer({
  cfg,
  door: doorSocket === null ? undefined : { instance: collieInstance, ready: (handler) => { doorHandler = handler; } },
  registry,
  push,
  snooze,
  notifyPrefs,
  updateMonitor,
  // The preflight and the handoff, or undefined on an install with no compiled binary to run —
  // where the route answers 503 and the phone says so (M15/05).
  updateAction,
  // The release line record (M60 spec 01): `update-line.json` in the state dir, read per request.
  updateLine: {
    read: () => readUpdateLineSync(cfg.stateDir),
    write: (record) => writeUpdateLine(diskWriter, cfg.stateDir, record),
    now: Date.now,
  },
  // The anonymous install ping's state and the phone's switch (M86 spec 01).
  telemetry,
  // The bare `<semver>+<sha>` this process answers `/api/health` and `/crew/v1/hello` with — one
  // string, resolved once, so the detached updater's health gate and a peer can never be told two
  // different things about this machine (M15/04).
  version: crewVersion,
  // Report a problem's doctor rows (M71 spec 05): the same sends section `collie doctor` prints, over
  // this bridge's own state dir, read when the route is called. Read-only: it lists and reads
  // `sends/` and `held/` and builds no store. None with the Send Protocol off.
  sendHealth: cfg.sendProtocol ? () => sendsReportRows({ ctx: { stateDir: cfg.stateDir }, files: realFiles, now: Date.now }) : undefined,
  // The Surface counters' totals for `/api/health` (M56 spec 09); null with no ledger.
  surfaceTotals: () => surfaceLedger?.totals() ?? null,
  audit,
  activity,
  order: orderStore,
  parents: parentStore,
  // Built above so the cache tracker probes through the same adapters this serves history from.
  journals: journals ?? undefined,
  cache: paneCache ?? undefined,
  todos: todos ?? undefined,
  subagents: subagents ?? undefined,
  usage,
  gitHeads,
  projectPictures,
  walkyInstance: (session, paneId) => walkyInstances.tokenOf(session, paneId),
  // The pane read's `linked` (M99 spec 15): the session half of the send pick, one function.
  paneLinked: paneIsLinked,
  walkyPaneOff: (session, paneId) => {
    const instance = walkyInstances.peek(session, paneId);
    return instance !== null && walkyOff.isOff({ session, paneId, instance });
  },
  walky,
  hill,
  views,
  pins: pinStore,
  cacheWatch,
  folders,
  worktreeReceipts,
  worktreeBases,
  launchReceipts,
  launchWindow,
  starterReceipts,
  answerReceipts,
  controlReceipts,
  worktreeChoices,
  worktreeFolderSetting,
  harnesses: harnessProbe,
  accounts,
  addedLaunchers,
  recentRuns,
  sent: sentStore,
  // The name Sent gives this machine: the crew's member id, or `local` with the host name (ADR 0107).
  sentSelf: () => {
    const data = trustStore.current();
    return data === null ? { id: SOLO_MACHINE_ID, name: hostname() } : crewSelfOf(data);
  },
  // Every machine's load and its alert rules (ADR 0084). Undefined on a peer, whose routes then 404.
  machines: machineWatch,
  tricks,
  officialTricks,
  repoTricks,
  crew,
  pairing,
  clients,
  clientSend,
  clientAsks,
  events: eventBus,
  // The MCP endpoint's tools (M109 spec 03) read through the same world as the trick socket's table.
  apiWorld,
  launcherCopy: launcherCopySeam,
  localCredential,
  stt,
  crewLead,
  crewStatus,
  peerNotifier,
  // Registered on the EXISTENCE of a trust store, not on the mode: a lead answering its very first
  // `collie join` still has zero peers and is therefore still `solo` by mode. An instance that never
  // enrolled has no store, gets no handler, and so registers no crew route at all (§11). The
  // surface is handed back by server.ts so a peer answers its lead out of the same closures its own
  // browser routes use — the same snapshot body, and the same session-scoped handlers (§5).
  walkyCrew,
  crewRouter:
    trustStore.current() === null
      ? undefined
      : (surface) =>
          createCrewRouter({
            store: trustStore,
            audit,
            // §21: a lead takes a member's message; a member reports how messages from elsewhere ended.
            walky: {
              fromMember: (body, member) => walkyCrew.fromMember(body, member),
              // §21 (added in 1.29.0, M98): a lead lists the crew's panes for a member that asks.
              who: crew.mode === "lead" ? () => walkyCrew.who() : undefined,
              report:
                walkyReport === null
                  ? undefined
                  : (ack) => {
                      walkyReport.ack(ack);
                      return walkyReport.report();
                    },
              // §21 (added 2026-10-18): a member takes its lead's push of how its own messages ended.
              outcomes: crew.mode === "peer" ? (body, from) => walkyCrew.outcomes(body, from) : undefined,
            },
            // §23 (added in 1.29.0, M99): a member reads a trick's inputs for its lead, while its trick
            // reads are on (`COLLIE_CREW_TRICK_READS`, crew/config.ts). Only its own agent panes.
            tricks:
              crew.mode === "peer"
                ? {
                    inputs: (body) =>
                      answerInputsRequest(body, {
                        rootOf: (paneId) => agentPaneFilesRoot(registry.all().map((rt) => rt.engine.current()), paneId, homedir()),
                        home: homedir(),
                        privateFolders: filesPrivateFolders(cfg),
                        redact: cfg.redact,
                        // The Windows gate (tricks/service.ts `gated`): a Windows member reads no file for a trick.
                        // A member whose own switch for tricks as a whole says off reads none either; with no file
                        // it follows its lead, as a member with no Hill file does (feature-switch.ts).
                        allowed: () => crew.trickReads && tricks?.gated() !== true && tricksFeature.reading() !== "off",
                        audit: (detail) => audit.record({ action: "tricks.inputs", detail: { trick: detail.trick, files: detail.files, bytes: detail.bytes } }),
                      }),
                  }
                : undefined,
            // §22 (added in 1.29.0): a lead takes a member's Decision, its images and its follow-up calls.
            hill:
              hillCrewLead === null
                ? undefined
                : {
                    media: (body, member) => hillCrewLead.media(body, member.memberId),
                    post: (body, member) => hillCrewLead.post(body, member.memberId),
                    op: (body, member) => hillCrewLead.op(body, member.memberId),
                  },
            // §24 (added in 1.29.0, crew slice 8): a lead takes a trick a member's agent or terminal proposed.
            // A lead without tricks still answers the route, with "not set up", so its member never reads it as older.
            proposals: crew.mode === "lead" ? { propose: (body, member) => proposeDoor.fromMember(body, member.memberId) } : undefined,
            transportPinned,
            // Present only on a two-anchored peer. Its presence is what makes a dial attestation
            // mandatory and identity signature-resolved (§8.1's 2026-08-20 amendment).
            deputyAnchor,
            version: crewVersion,
            // §18.17: what THIS listener activated, reported so the lead stops inferring it from
            // whether its own operator once restarted this machine. A restart done any other way —
            // an update, a systemd unit, a hand on a keyboard — is invisible to `crew-ops.json` and
            // was therefore rendered as `anchor INACTIVE` on a machine that was fully armed.
            warrantActiveGeneration: activatedGeneration,
            // §19: this machine's own `collie update --check --local` verdict, published beside the
            // snapshot body so one confirm on the phone can cover the whole crew. A REPORT and never
            // an order — it names no code, no route and no version anybody should install.
            updatePreflight: updatePreflightReport,
            // §20: this machine's own run, beside its preflight. It is what lets a lead's page say
            // "updating" or "rolled back" about a member instead of only "still behind".
            updateRun: () => peerRunWire(readUpdateRun(cfg.stateDir)),
            // ADR 0084: this machine's own last load sample, the one the sampler already holds.
            machineStats: () => machineSampler.latest(),
            // §20's two REQUEST headers, handed to this peer's own follow, and the release header to a
            // durable peer's old-lead notice. A build with neither — a lead, or a checkout with nothing
            // compiled that drives no durable program — passes `undefined` and ignores both, which is
            // a correct peer.
            onFollow,
            onMembershipChange: () => {
              crewStoreChanged();
              // A warrant naming another deputy, or none, ends this machine's copy (ADR 0127 point 5).
              void reconcileLauncherCopy();
              // And its copy of the lead's tricks (§25), by the same rule.
              void reconcileTricksCopy();
            },
            // Gap A (§18.9), and its rotation-shaped sibling. Two receipts, one holder, in memory.
            onLeadDialled: (at) => leadContact.record(at),
            // M20/02: a peer that speaks to us is due. It marks the member due now and dials nothing;
            // the sweep 1.5 s later is what dials. A solo instance and a peer both pass a `crewLead`
            // of `undefined`, so this is a no-op there.
            onMemberDialled: (memberId) => crewLead?.noteAdmittedContact(memberId),
            onLeadRefused: (at) => leadContact.recordSecretRefusal(at),
            // §18.12's delivery path 1: the new lead tells this one, on first contact. The router has
            // already verified the proof against THIS collie's own certificate and written the healed
            // store; what is left is for the process to say so and to stop being a front door.
            onDeposed: (state) => {
              deposed ??= state;
            },
            // The standby half (RFC §6.5, §7), or nothing at all — see `standbySurface` above.
            standby: standbySurface,
            ...surface,
          }),
  // Peer only, and only when the pin could actually be built. See `transportPinned` above.
  tls: listenerTls ?? undefined,
  // The one page a deposed collie serves, and the health check it must now fail (§18.12). `undefined`
  // until something deposes this process, so an ordinary instance's dispatch is byte-identical.
  // The paths this file's route table does not name and must not: `/standby/*` is declared in
  // `bridge/crew/deposed.ts` and `bridge/crew/standby.ts`, so `solo-baseline.test.ts` can keep
  // proving by grep that server.ts routes exactly today's set. Three answers, in order:
  //
  //   1. a DEPOSED collie serves its one page everywhere and FAILS `/standby/health` (§18.12) — the
  //      asymmetry that stops a proxy swinging the phone back onto a machine with a stale roster;
  //   2. a LEAD answers `/standby/health` with 200 while it leads (RFC §14.2's health check);
  //   3. `/standby` and `/standby/takeover` on the FRONT door are reserved and honest: the door is a
  //      separate port on a different machine, and the alternative is the SPA fallback handing the
  //      operator the app shell of the collie they were trying to escape.
  //
  // A solo instance answers `null` to all three and gains no route at all (§11).
  deposed: (_req, url) => {
    if (deposed !== null) return deposedAnswer(deposed, outcomeNow(deposed, leadContact.facts()), url, collieInstance);
    if (bootTrust === null) return null;
    const health = frontDoorHealth(crew.mode, url);
    if (health !== null) return health;
    if (url.pathname === STANDBY_PREFIX || url.pathname.startsWith(`${STANDBY_PREFIX}/`)) {
      return new Response(
        "This machine is not standing by. The standby door is a separate port on the crew's deputy " +
          "(COLLIE_STANDBY_PORT), reachable through your failover proxy — see CREW_PROTOCOL.md \u00a718.15.\n",
        { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } },
      );
    }
    return null;
  },
}));
await followDoorSwitch();
const doorSwitchTimer = setInterval(() => void followDoorSwitch(), DOOR_SWITCH_POLL_MS);
doorSwitchTimer.unref?.();

const shutdown = async () => {
  console.log("\n[bridge] shutting down");
  // Stop accepting new connections and let in-flight requests drain briefly (non-forced stop)
  // before we tear down the poll loops and exit.
  await server.stop();
  // The CLI's read credential dies with the process that holds its hash (bridge/local-secret.ts).
  await removeLocalSecret(cfg.stateDir, localSecret);
  clearInterval(refreshTimer);
  clearInterval(walkyInstanceTimer);
  clearInterval(clientSweepTimer);
  edgeRouter?.stop();
  hookTarget?.remove();
  holdServer?.stop();
  stopInsideWatch?.();
  insideServer?.stop();
  walkyServer.stop();
  // Closes the trick runner's file watches and its bus subscription.
  tricks?.stop();
  await localApi?.stop();
  clearInterval(doorSwitchTimer);
  await doorSocket?.stop();
  try {
    writeDoorState(cfg.stateDir, { pid: process.pid, open: false, reason: "this Collie stopped", at: new Date().toISOString() });
  } catch {
    // The status reads a dead pid as closed anyway.
  }
  registry.disposeAll();
  // Lets go of whatever the speech-to-text provider holds open. A no-op when speech-to-text is off, or
  // configured to a provider that holds nothing open.
  stt.close();
  // Writes are debounced, so the last few seconds of "you looked at this" live only in memory —
  // persist them before exiting, or every restart quietly resurrects alerts you'd already cleared.
  activity.stop();
  await activity.flush();
  // The surface counters write at most once a minute; the last few go to disk here (sync, never throws).
  surfaceLedger?.flush();
  // The day of minutes is saved every five minutes from the tick; the last few go to disk here.
  await machineWatch?.flush();
  clearInterval(sweepTimer);
  clearTimeout(updateFirstCheck);
  clearInterval(updateTimer);
  clearTimeout(telemetryFirstTick);
  clearInterval(telemetryTimer);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
