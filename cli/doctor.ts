import { readRefusals, refusalLine, refusalsPath } from "../bridge/walky/refusals.ts";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { doorStatusLine, doorSwitchPath, readDoorState, readDoorSwitch } from "../bridge/door/switch.ts";
import { doorLocked } from "./door.ts";

import { BEACON_HOOKS } from "./beacon.ts";
import {
  claudeSettingsTargets,
  asksInstalledIn,
  oldCheckLeftIn,
  hookBinaryOf,
  HOOK_MARKER_VERSION,
  markedCommandsByEvent,
  markerVersionOf,
  resolveHookCommand,
  type HookTarget,
} from "./hooks.ts";
import { NATIVE_FLAG, NATIVE_MARKER_VERSION, readNativeState, type NativeReading } from "./codex-native.ts";
import { BY_HAND, skillReport } from "./skill-install.ts";
import { oldMorphSkillCopies, oldMorphSteps } from "./old-morph-skill.ts";
import { HOST, type Host } from "../bridge/host.ts";
import { doubledNameNote } from "../bridge/instance-name.ts";
import { beaconReader } from "../bridge/beacon-io.ts";
import { readBeacons, type BeaconSweepDeps } from "../bridge/beacon/reader.ts";
import { hasStartTimeProbe } from "../bridge/beacon/liveness.ts";
import { DEFAULT_PORT, envBool, isLoopbackBindHost, nonLoopbackBindRefusal, resolveBridgeHost } from "../bridge/config.ts";
import { configFilePaths } from "../bridge/config-source.ts";
import type { MuxCapabilityDeclaration } from "../bridge/mux/capabilities.ts";
import { buildMuxRegistry, DEFAULT_MUX, factoryFor, type MuxTarget } from "../bridge/mux/registry.ts";
import { TMUX_BINARY_OPTION } from "../bridge/mux/tmux/adapter.ts";
import { ZELLIJ_BINARY_OPTION } from "../bridge/mux/zellij/adapter.ts";
import { DURABLE_MUX } from "../bridge/mux/durable/adapter.ts";
import { HERDR_CORE_MUX } from "../bridge/mux/herdr-core/adapter.ts";
import { REX_BINARY_OPTION } from "../bridge/mux/rex/adapter.ts";
import { TERN_BINARY_OPTION } from "../bridge/mux/tern/adapter.ts";
import { bindIsWildcard } from "../bridge/crew/config.ts";
import { deriveMode } from "../bridge/crew/mode.ts";
import { crewUrl, type HelloResult, type CrewFetch, type PeerOutcome } from "../bridge/crew/peer-client.ts";
import { crewRuntimePath, parseMarker, rosterDrift, type CrewRuntimeMarker } from "../bridge/crew/staleness.ts";
import { enrollmentOf, TrustStore, type TrustedMember, type TrustStoreData } from "../bridge/crew/trust-store.ts";
import {
  currentUserSid,
  foreignOwners,
  isOwnerOnly,
  type OwnerOnlyDeps,
  privateCommand,
  PRIVATE_ROOTS,
  realOwnerOnlyDeps,
  scopeOf,
  whoCanRead,
} from "../bridge/owner-only.ts";
import { sidName } from "../bridge/sddl.ts";
import { DEVICES_FILENAME, isExpired, parseRegistryText } from "../bridge/pairing.ts";
import { pairedRegistryOf } from "./pairing.ts";
import { sameBuild } from "../bridge/version.ts";
import {
  parseTelemetryRecord,
  parseTelemetryDecider,
  TELEMETRY_DECIDERS,
  telemetrySwitchWarning,
  type TelemetryDecider,
  telemetryOrigin,
  telemetryPath,
  telemetryState,
} from "../bridge/telemetry.ts";
import { asJsonBoolean, asJsonObject, asJsonString, parseJson } from "../web/src/lib/json.ts";
import { identityHeader, readOwnSnapshot, restartVerdictOf } from "./snapshot-read.ts";
import { collieVersionBare, type CliContext } from "./context.ts";
import { CrewOpsStore } from "../bridge/crew/ops-store.ts";
import { crewDelta, deltaLines } from "./crew-delta.ts";
import { projectFileFindings } from "./project-file-finding.ts";
import { shortcutsFinding } from "./shortcuts-finding.ts";
import { aboutCrew, bad, blockingUpdate, ok, skipped, warn, type DoctorStatus, type Finding } from "./finding.ts";
import { statusLineState } from "./statusline.ts";
import { parseAccountWindowsSetting } from "../bridge/account-windows-setting.ts";
import { accountWindowsDoctorLine } from "../bridge/account-windows.ts";
import { muxFinding, muxSettings, pathLinkFinding, tailscaleFindings, type MuxSettings } from "./setup-findings.ts";
import { cacheFindings } from "./cache-findings.ts";
import { surfaceFindings } from "./surface-findings.ts";
import { harnessFindings, harnessReader, type ReadHarness } from "./harness-findings.ts";
import { linkFindings } from "./harness-link.ts";
import { sendsSection } from "./send-findings.ts";
import { durableFindings, sourcesFindings } from "./durable-findings.ts";
import { herdrCoreFindings, type HcDial } from "./herdr-core-findings.ts";
import { historyFindings, type HistoryDeps, type SnapshotRead } from "./history.ts";
import { EXIT, type Io } from "./io.ts";
import {
  binaryLayout,
  type BinaryLayout,
  classifyInstall,
  DEFAULT_UPDATE_REPO,
  type InstallKind,
  originMatches,
  originOf,
  probeInstall,
  publishedBinary,
  updateRepoOf,
  PACKAGED_SENTENCE,
} from "./install-kind.ts";
import { packageCommand } from "./package-command.ts";
import { linkPath, type LinkReader, realLinkFs, resolveLinkTarget } from "./link.ts";
import { classifyExe, exePathOf, type ExeEvidence } from "../bridge/exe-replaced.ts";
import { queryTask, TASK_QUERY_PATIENT_MS, taskOwner, windowsPathKey } from "./task-scheduler.ts";
import { collieBinary, scheduledTaskName, unitName } from "./unit.ts";
import { pidFilePath } from "./lifecycle.ts";
import { DEFAULT_COLUMNS, type Ui } from "./render.ts";
import { layoutFindings } from "./doctor-layout.ts";
import {
  failureLine,
  type MemberReach,
  parseCrewArgs,
  probeMemberReach,
  soloCrewHint,
  VERSION_REPORTED_SINCE,
} from "./crew.ts";
import { fingerprintRoot, handMadeDoors, mountName, parseRecord, parseServeStatus, rootAvailability } from "./serve.ts";
import type { Exec, Files } from "./sys.ts";
import { removedProviderFindings, whistleModelFindings, type WhistleSeams } from "./stt-whistle.ts";
import { tricksFindings } from "./trick-findings.ts";
import { BUILD_MARKER, currentVersionDir, listVersions, platformId, readBuildMarker } from "./update.ts";
import { settingsHold } from "./hold-entry.ts";
import { loadProfiles } from "../web/src/lib/surface/profile.ts";
import {
  certDomains,
  HTTPS_DISABLED_HINT,
  readTailscale,
  TAILSCALE_PROBE_MS,
  tailnetInboundBlocked,
  tailnetName,
} from "./tailnet.ts";

// `collie doctor` — one read-only pass over the traps that fail silently (M7/02).
//
// ── READ-ONLY IS THE CONTRACT, NOT A GUIDELINE ───────────────────────────────
// Nothing here writes a file, touches a service, mutates a store or publishes/tears down a front
// door. That is what makes `doctor` safe to run on a machine that is already misbehaving — a
// diagnostic that "helpfully" fixes something has changed the evidence before you read it. It is
// enforced structurally rather than by care: {@link DoctorDeps} names no lifecycle verb, no audit
// log and no mutating store method, so there is nothing to call.
//
// ── IT REUSES `crew status`'s PROBES ─────────────────────────────────────────
// `deriveMode`, `bindIsWildcard`, `probeMembers`, `parseMarker`/`rosterDrift` (the two pure halves
// `reportDrift` itself prints from), `tailnetInboundBlocked`, and `serve.ts`'s ownership parsing are
// all imported, never re-derived. A second implementation of a probe is a second thing to drift, and
// a doctor that disagrees with `crew status` is worse than no doctor.
//
// ── EVERY FINDING NAMES A VERB ───────────────────────────────────────────────
// Each check is one line with a status and, unless it passed, the remedy. "Something is wrong"
// without a verb is not a finding — the whole value of this verb is that each of these traps
// currently announces itself as something else (a loopback bind reads as "the lead can't reach the
// peer", a deny-all ACL as "server down", clock skew as a 401, a rebuilt-not-restarted bridge as "my
// change didn't take").

// The finding type and its four constructors live in `cli/finding.ts`, so a check can be written in
// its own module without importing this verb. Re-exported here because `Finding` is `doctor`'s own
// public shape and every caller and test already imports it from this file.
export type { DoctorStatus, Finding };

/**
 * Where `doctor` reaches the world. Same shape as `crewDeps` minus everything that could change
 * something: no `restart`/`serve`/`unserve`, no audit log, no identity minter, no entropy.
 */
export interface DoctorDeps {
  readonly ctx: CliContext;
  readonly io: Io;
  readonly exec: Exec;
  readonly files: Files;
  /** Reading the published PATH name, and nothing else — {@link LinkReader} cannot write one. */
  readonly link: LinkReader;
  /** Read-only use: `load()` and nothing else. */
  readonly store: TrustStore;
  /**
   * The ops store, for `crew-candidates` (`cli/crew-delta.ts`): `load()` and nothing else. Absent
   * reads as "no crew to compare", so the finding is omitted.
   */
  readonly ops?: Pick<CrewOpsStore, "load">;
  /**
   * The injected transport — the `hello` probe and one `snapshot` READ per member, plus one GET of
   * THIS bridge's own `/api/snapshot` (the history section, issue #137). Every one of them is a
   * read, which is what keeps this verb's contract; there is no mutating route on the other end.
   */
  readonly fetch: CrewFetch;
  /**
   * The agent-beacon sweep's two seams — a directory listing and a pid probe, both READS
   * (`bridge/beacon/reader.ts`). There is no writer of a beacon anywhere in the bridge: an agent's
   * own hook writes them, so this is a diagnostic reading somebody else's file.
   */
  readonly beacons: BeaconSweepDeps;
  readonly now: () => number;
  /** The path rules and binary name this run judges the install by (`bridge/host.ts`). */
  readonly host: Host;
  /**
   * The owner-only check's seams (`bridge/owner-only.ts`): a `stat`, and on Windows the `icacls` and
   * `whoami` reads. `doctor` calls `isOwnerOnly` and `currentUserSid` only, which read; the repair
   * functions are never called from here. A read writes `icacls /save`'s answer to a file in the
   * user's temp folder and removes it at once: that file is the tool's output, not Collie's state.
   */
  readonly ownerOnly: OwnerOnlyDeps;
  /**
   * The folder doctor runs in, for the `project-file` row (ADR 0160). Absent, which is what every test
   * sees, means no row.
   */
  readonly folder?: string;
  /**
   * The terminal renderer, when this run landed on one (`cli/render.ts`). Absent — which is what
   * every test and every piped run sees — means the plain lines below, unchanged.
   */
  readonly ui?: Ui | null;
  /**
   * The width the plain lines wrap at. The edge reads it once (`terminalColumns`, `cli/render.ts`)
   * and passes it in, so this verb reads no global. Absent means 80, which is what every pipe sees.
   */
  readonly columns?: number;
  /** The Whistle model check's stand-in pin, for the tests. Production leaves it. */
  readonly whistle?: WhistleSeams;
  /**
   * Reads each harness's binary and version for the harnesses table (`cli/harness-findings.ts`). It
   * runs the harness's own version command, which is a read. Absent means no table, which is what
   * the tests that are not about it see.
   */
  readonly harnesses?: ReadHarness;
  /**
   * The herdr-core dial the `hc-socket` row makes (`hello` and `server.status`). Absent means the real
   * socket; the tests that are not about it never reach it, because they have no core socket file.
   */
  readonly hcDial?: HcDial;
}

// ── §8.6's window, and the shoulder before it ────────────────────────────────
// Past ±5 minutes every signed membership request is refused as the uniform 401 of §8.1 — an error
// that says nothing about clocks, which is exactly why this check exists. ±2 minutes is not a
// protocol number: it is the shoulder at which a drifting clock is worth fixing before it becomes
// an outage nobody can diagnose.
const CLOCK_ERROR_MS = 5 * 60_000;
const CLOCK_WARN_MS = 2 * 60_000;

/** `collie doctor [--json]`. Exit 0 unless some check is error-severity. */
export async function cmdDoctor(deps: DoctorDeps, args: readonly string[]): Promise<number> {
  const { bare } = parseCrewArgs(args, ["json"]);
  const data = await deps.store.load();
  const { mode } = deriveMode(enrollmentOf(data));
  const inCrew = data !== null && data.crew !== null;

  // The members this collie talks to: its peers on a lead, its one lead on a peer. Probed ONCE, and
  // read by three checks (reachability, versions, clocks). Two calls per member and no more: the
  // `hello` verdict probe, and the one real data request that keeps `member-reach` honest.
  const members: readonly TrustedMember[] =
    data === null ? [] : data.lead === null ? data.peers : [data.lead, ...data.peers];
  const reaches: Map<string, MemberReach> =
    inCrew && data !== null && members.length > 0 ? await probeMemberReach(deps, data, members) : new Map();
  // Versions and clocks read the `hello` half alone — they are questions about the far side's build
  // and clock, which a data request cannot answer better.
  const probes: Map<string, PeerOutcome<HelloResult>> = new Map(
    [...reaches].map(([id, answered]) => [id, answered.hello]),
  );

  // The emitter's two findings ride together: the second one's wording depends on whether an install
  // was found, and reading the settings files twice would be two answers to one question.
  const hookEntries = installedEntries(deps);
  // Codex's own hooks (`hooks install codex --native`), read once: their row, and whether ANY emitter
  // is installed, which the beacon and session rows ask (the bridge's own probe counts both too).
  const codexNative = readNativeState({ files: deps.files, fs: deps.link, ctx: deps.ctx }, resolveHookCommand(deps.ctx, deps.link).binary);
  const anyHooks = hookEntries.length > 0 || codexNativeInstalled(codexNative);
  // The third thing that rides with them: whether the configured multiplexer names its own agents.
  // An unknown mux name reads as `true` here — `mux` is already an error about exactly that, and a
  // second red line derived from the same typo teaches an operator to skim.
  // The chosen multiplexer, resolved ONCE and exactly as `collie start` resolves it — `COLLIE_MUX`,
  // else the config the bridge would read, else the probe. Every question below that only makes
  // sense under one multiplexer is scoped by this same answer, so `doctor` can never report a check
  // about an adapter this install does not drive.
  const chosen = muxSettings(deps);
  const declaration = muxDeclaration(chosen);
  // A multiplexer that names its agents but not their sessions gets the session id from the hooks
  // (herdr-core, M74 spec 04): the join is the decorator's session-only mode.
  const sessionsFromHooks = lacksSessionRef(chosen, declaration);
  // How this Collie got here, and where its updates come from — read once, and by the same functions
  // `collie update` decides on, so the two verbs can never disagree about what they are looking at.
  const install = classifyInstall(probeInstall(deps, deps.ctx.root));
  // The one artefact a running bridge leaves behind, read once: `restart-pending` takes the pid and
  // the boot stamp out of it, and `storeDrift` below reads the same marker for the roster.
  const runtimeMarker = parseMarker(deps.files.read(crewRuntimePath(deps.ctx.stateDir)));
  // This bridge's own `/api/snapshot`, read ONCE and handed to the two sections that ask for it: the
  // history section reads the panes off it, and `restart-pending` reads the bridge's own verdict on
  // whether it is still running the collie on disk (issue #238). One request, two readers.
  // A crew member is not read over HTTP (its listener takes the lead's mutual TLS only), so on one the
  // read is not made and both readers say so in place of "the bridge did not answer".
  const ownRead = once((): Promise<SnapshotRead> => (mode === "peer" ? Promise.resolve({ kind: "member" }) : ownSnapshot(deps)));
  const harnessRows = deps.harnesses === undefined ? [] : await harnessFindings(deps.harnesses);
  const local: Finding[] = [
    identity(deps),
    configFile(deps),
    webDist(deps),
    pathLinkFinding(deps),
    installKind(deps, install),
    versionsLayout(deps, install),
    updateSource(deps, install),
    ...quarantine(deps, install),
    herdrSocket(deps),
    bindCheck({
      deps,
      mode,
      leadOnLoopback: leadIsOnLoopback(data?.lead?.address ?? null),
      leadLastDialledAt: runtimeMarker?.leadLastDialledAt ?? null,
    }),
    bindWildcard(deps),
    // The setup check's Tailscale rows (`cli/setup-findings.ts`): installed and signed in, a tailnet
    // name with HTTPS certificates, and on Linux the operator setting. `collie start` prints the
    // same rows when they are not fine; `mux` and `path-link` are its other two, at their own lines.
    ...tailscaleFindings(deps),
    acl(deps),
    frontDoor(deps, mode),
    pairedDevices(deps, mode),
    muxFinding(deps),
    ...(await crewCandidates(deps)),
    // A durable program has no binary or listing to ask. Six rows say which transport is configured,
    // whether its socket or its URL and token may be used, and whether the program answers, and a
    // seventh whether the lead is new enough to show its panes: only when `durable` is the
    // multiplexer this install drives.
    ...(chosen.name === DURABLE_MUX ? await durableFindings({ ctx: deps.ctx, crew: { mode, marker: runtimeMarker } }) : []),
    // herdr-core's socket and `hc --version`, in place of the two Herdr rows `appliesToMux` drops (M74).
    ...(chosen.name === HERDR_CORE_MUX ? await herdrCoreFindings({ env: deps.ctx.env, exec: deps.exec, files: deps.files, endpoint: chosen.endpoint, dial: deps.hcDial }) : []),
    // The programs in `sources.json` (M55): one row for the file, then one block per program, each row
    // named `<row>:<program>`. Nothing when there is no file. The `durable-lead` row comes once: with
    // the env form's rows above on a durable-only install, after these blocks otherwise.
    ...(await sourcesFindings({ ctx: deps.ctx, durableOnly: chosen.name === DURABLE_MUX, crew: chosen.name === DURABLE_MUX ? undefined : { mode, marker: runtimeMarker } })),
    // Windows only: who the Task Scheduler task belongs to (M43 spec 05), the long-path switch, and
    // whether the secret folders are owner-only by their access list (M43 spec 04). No line elsewhere:
    // on POSIX the mode bits are checked where the files are read, as before.
    ...(deps.host.platform === "win32" ? [windowsTask(deps), windowsLongPaths(deps), secretsPrivate(deps)] : []),
    beaconHooks(deps, hookEntries, declaration?.supports.agentDetection ?? true, sessionsFromHooks),
    ...statusLineWrap(deps, hookEntries.length > 0),
    ...askReminderHook(deps, hookEntries),
    codexHooks(deps, codexNative, declaration?.supports.agentDetection ?? true, sessionsFromHooks),
    await beacons(deps, anyHooks),
    skillWalkyTalky(deps),
    // The local door (ADR 0181): on, off, or on but closed and why. No row before anyone switched it or a
    // bridge of this build ran.
    ...localDoor(deps),
    ...skillOldMorph(deps),
    ...walkyRefusals(deps),
    accountWindowsFinding(deps),
    // The `collie.toml` that speaks for the folder doctor runs in (ADR 0160): one row when there is one.
    ...(deps.folder === undefined ? [] : await projectFileFindings({ env: deps.ctx.env, folder: deps.folder, stateDir: deps.ctx.stateDir, configDir: deps.ctx.configDir })),
    // The lines of `shortcuts.toml` Collie dropped (M108): one row when there are some, none otherwise.
    ...shortcutsFinding({ configDir: deps.ctx.configDir, files: deps.files }),
    // Whether the anonymous install ping is on and which switch decided (M86 spec 01). Info only.
    ...(await telemetryFindings(deps)),
    // The Whistle model (ADR 0096): one finding when the model, or the host engine that needs it, is
    // on this host, and none otherwise. A host that never heard of Whistle reads exactly as before.
    ...(await whistleModelFindings(deps)),
    // Speech settings that still name the removed `codex` provider (ADR 0192): one row, and none otherwise.
    ...removedProviderFindings(deps),
    // Collie tricks (M94): one `tricks` row with each trick's state, last error and the runner's PATH, and
    // none when there is no tricks folder, so a host that never made a trick reads exactly as before.
    ...(await tricksFindings(deps)),
    // Why a pane's History link is not there (issue #137) — its own module, because the chain it
    // walks (Herdr's build, its per-agent hook, the interpreter that hook needs, what the bridge
    // reports per pane, where a journal would be read from) is a section rather than a check.
    ...(await historyFindings({
      ctx: deps.ctx,
      exec: deps.exec,
      files: deps.files,
      snapshot: ownRead,
      host: deps.host,
      ...sessionRefDeps(declaration, chosen, sessionsFromHooks, anyHooks),
    })),
    // Whether the prompt-cache chip is telling the truth: every TTL's date, and the one variable
    // `doctor` can read that the bridge deliberately cannot (ADR 0041). Its own module for the same
    // reason `historyFindings` is one — a section, not a check.
    ...cacheFindings({ ctx: deps.ctx, files: deps.files, env: deps.ctx.env, now: () => Date.now() }),
    // What the input readers saw, per harness and version, over the last seven days (M56 spec 09): a
    // summary line and one line per row, read from the bridge's own day files. A read, like the rest.
    ...surfaceFindings({ ctx: deps.ctx, files: deps.files, now: deps.now }),
    // The binary and version of every harness with a profile, and what the profile says (1.24.1).
    ...harnessRows,
    // Which harnesses are linked for the data path (M99 spec 09): one row each, read from files.
    ...linkFindings({ ctx: deps.ctx, files: deps.files }, (harness) => harnessRows.find((row) => row.harness === harness)?.version ?? null),
    // Whether sends reach each harness (M71 spec 01): the outcomes of its recent sends, read from the
    // receipts in `<stateDir>/sends/` without a store, and three rules over them. Local: no stamp.
    // Then the held sends still open and how often a send met a screen it could not type into (spec 02).
    ...sendsSection({ ctx: deps.ctx, files: deps.files, now: deps.now }),
    restartPending(deps, install, runtimeMarker, await ownRead()),
    // STAMPED `crew` when it is a comparison at all (ADR 0050), while still PRINTING here, where it
    // always has. `clock` measures this machine against a member's `Date` header and its own remedy
    // says "enable NTP on whichever machine is off", so the machine at fault may be entirely the far
    // one: a laptop that wakes six minutes out before NTP resyncs would otherwise turn this desktop's
    // update button off, which is the exact incident ADR 0050 exists to end. Solo it is `skipped`,
    // about nobody, and carries no stamp. Together with `store-drift` below this is the rule: these
    // two arrays are RENDER SECTIONS, and `aboutCrew` is applied per finding on its own merit.
    inCrew ? aboutCrew(clock(inCrew, probes)) : clock(inCrew, probes),
  ].filter((f) => appliesToMux(f.check, chosen.name) && appliesToHost(f.check, deps.host));
  // STAMPED `scope: "crew"`, every one of them (ADR 0050). These four describe the crew's health,
  // never this machine's readiness to take a new version, and `collie update --check` is the reader
  // that must not confuse the two: a laptop asleep in another room is not a reason this desktop
  // cannot update. The stamp rides the finding into `--json` as well, so a script gets the same
  // split the renderer below already draws as two sections.
  //
  // THE STAMP IS NOT A GROUP PASS, AND IT IS NOT THE RENDER SECTION EITHER. ADR 0050's rule is that
  // a crew fault stops an update only when the update would make it worse, and that is asked of each
  // check on its own terms. Taken one at a time:
  //
  //   `reach`           — CAN be an error, and IS a crew fact. A member that did not answer is
  //                       already out of contact and levels itself to its lead when it returns
  //                       (ADR 0016). Stamped, so it is amber.
  //   `clock`           — CAN be an error, and IS a crew fact, though it prints in the LOCAL section
  //                       above. Its own remedy says "whichever machine is off", so the machine at
  //                       fault may be the far one. Stamped there, at its line.
  //   `store-drift`     — CAN be an error, and is NOT a crew fact. It compares this machine's running
  //                       bridge to this machine's own store, so it is local. The update's restart
  //                       cures it, so it holds an update back (`blocksUpdate`) only on a packaged
  //                       install, where no update restarts anything; see the note at the list below.
  //   `secret-generation` — `warn` at worst, so it never reaches the preflight's error filter and the
  //                       stamp changes nothing for it. A rotation a member slept through does strand
  //                       that member, which is why it is reported at all, but the strand is already
  //                       done and an update neither causes nor deepens it. The remedy is a fresh
  //                       invite, not a held-back release.
  //   `member-versions` — `warn` at worst, for the same reason: §7.1 makes build skew refuse nothing
  //                       on the wire, so it is never an error to begin with.
  //
  // `cli/doctor.test.ts` holds that last pair to `warn` by reading this file, so a future `bad(` in
  // either is a failing test rather than a silent downgrade to amber. Two crew checks can therefore
  // turn the preflight amber: `reach` and `clock`. Stamping anything else crew means re-arguing it
  // here. A local error is amber too unless its line stamps `blocksUpdate` (cli/finding.ts).
  const crew: Finding[] =
    inCrew && data !== null
      ? [
          // RENDERED in the crew section, NOT stamped as a crew fact. `store-drift` compares this
          // machine's running bridge to this machine's own trust store; it needs no answer from
          // anywhere else, and its remedy is `collie restart` HERE. `scope` says which machine a
          // finding is about (`cli/finding.ts`), so stamping this one `crew` would be the group pass
          // ADR 0050 refuses, and it would read on the phone as "the crew reports: store-drift" when
          // no other machine reported anything. On a PACKAGED install it is stamped `blocksUpdate`, so
          // it stays red there: `collie update` refuses outright, and no update will restart anything.
          storeDrift(deps, data, install),
          ...[
            secretGeneration(data, members),
            reach(data, members, reaches),
            memberVersions(deps, members, probes),
            ...memberSurface(members, probes),
          ].map(aboutCrew),
        ]
      : [];

  const findings = [...local, ...crew];
  if (bare.has("json")) {
    // stdout and nothing else: the whole point of `--json` is that a script can read it.
    deps.io.out(JSON.stringify(findings, null, 2));
  } else {
    await render(deps, data, mode, local, crew);
  }
  return findings.some((f) => f.status === "error") ? EXIT.FAIL : EXIT.OK;
}

// ── The finding set is scoped by the CHOSEN multiplexer ──────────────────────
// Collie mirrors ONE multiplexer per install, and Herdr is one adapter of the three rather than the
// product. On a tmux or zellij install Herdr drives nothing: no socket is dialled, and the hooks
// that name an agent are Collie's own (`beacon-hooks-claude`), not `herdr integration`'s. So the
// checks below are DROPPED there rather than reported `ok` — a hollow pass is a line an operator
// learns to skim past, and a red one is worse: it fails `collie doctor` on a perfectly healthy host.
//
// A Herdr binary on PATH does not bring them back. Presence is not relevance — the same reading the
// config-dir resolution already takes — so the ONLY thing consulted is which multiplexer this
// install drives, the same answer `mux` reports.
//
// Membership is decided by what a check ASKS, never by how it is spelled: `herdr-socket` probes the
// socket only Herdr serves, `herdr-version` runs `herdr --version`, and `hook-python3` is here
// because the interpreter it hunts for is the one HERDR's agent hooks shell out to — Collie's own
// emitter needs none, so an absent `python3` costs a tmux host nothing and must not fail it.
const HERDR_ONLY_CHECKS = new Set(["herdr-socket", "herdr-version", "hook-python3"]);
/** `integration-<agent>`: every one of them is a line of `herdr integration status` (cli/history.ts). */
const HERDR_ONLY_PREFIX = "integration-";

// ── The finding set is scoped by the HOST too ───────────────────────────────
// `hook-python3` hunts for the interpreter Herdr's shell-flavoured hooks run under. On Windows Herdr
// installs PowerShell hooks instead (`herdr-agent-state.ps1` for claude, codex and grok, as
// `herdr integration status` names them on the VM, 2026-10-02), so a missing `python3` costs a
// Windows host nothing. It reported `error` there, which failed `collie doctor` on every healthy
// Windows install without Python, and through `collie update --check` turned the phone's Update
// button off (M43 spec 08). Dropped on Windows, the same way the multiplexer scoping above drops it.
const NOT_ON_WINDOWS = new Set(["hook-python3"]);

/**
 * `crew-candidates` (M84/04): where a multiplexer's machine list and this crew differ, the same
 * lines `collie start` and `crew status` print. Always `ok`: it tells and never fails the doctor.
 * Omitted (not `skipped`) when nothing differs, so an install with no such list reads as before.
 * `--json` carries the delta itself as `data`.
 */
async function crewCandidates(deps: DoctorDeps): Promise<readonly Finding[]> {
  if (deps.ops === undefined) return [];
  const delta = await crewDelta({ exec: deps.exec, store: deps.store, ops: deps.ops, host: deps.host });
  const lines = deltaLines(delta);
  if (lines.length === 0) return [];
  return [
    {
      ...ok("crew-candidates", lines.join("; ")),
      data: {
        missing: delta.missing.map((m) => ({ source: m.source, targets: [...m.targets] })),
        forgotten: delta.forgotten.map((f) => ({ memberId: f.memberId, source: f.source })),
      },
    },
  ];
}

/** Whether a check has anything to say on this host. */
function appliesToHost(check: string, host: Host): boolean {
  return host.platform !== "win32" || !NOT_ON_WINDOWS.has(check);
}

/** Whether a check has anything to say on an install driving `chosenMux`. */
function appliesToMux(check: string, chosenMux: string): boolean {
  if (chosenMux === DEFAULT_MUX) return true;
  return !HERDR_ONLY_CHECKS.has(check) && !check.startsWith(HERDR_ONLY_PREFIX);
}

// ── Rendering ────────────────────────────────────────────────────────────────

async function render(
  deps: DoctorDeps,
  data: TrustStoreData | null,
  mode: string,
  local: readonly Finding[],
  crew: readonly Finding[],
): Promise<void> {
  const heading = `collie doctor — ${collieVersionBare(deps.ctx.root, (p) => deps.files.read(p))} · mode ${mode}`;
  // The first line, before the heading, so a person with two lanes sees which one this run read.
  const instance = [instanceLine(deps.ctx), doubledNote(deps)].filter((line) => line !== null).join("\n");
  const crewNote = ["crew: none — this collie is not in a crew.", soloCrewHint(deps.host, deps.ctx.env)];
  // One findings list, two renderings. The terminal gets the columns laid out and the statuses
  // coloured; everything else gets exactly the lines below, which are what `--json`'s human twin has
  // always printed and what scripts/collie-cli.test.sh greps.
  if (deps.ui != null) {
    await deps.ui.doctor({
      instance,
      heading,
      local,
      crewTitle: crew.length === 0 ? "crew:" : `crew: ${data?.crew?.name ?? "?"}`,
      crew,
      crewNote: crew.length === 0 ? crewNote : [],
    });
    return;
  }
  const columns = deps.columns ?? DEFAULT_COLUMNS;
  for (const line of instance.split("\n")) deps.io.out(line);
  deps.io.out(heading);
  deps.io.out("");
  deps.io.out("local:");
  for (const l of layoutFindings(local, columns)) deps.io.out(l);
  deps.io.out("");
  if (crew.length === 0) {
    // One line, exactly as `crew status` does — never a column of padded `skipped` crew checks,
    // which would train an operator to skim past the ones that mean something.
    for (const n of crewNote) deps.io.out(n);
    return;
  }
  deps.io.out(`crew: ${data?.crew?.name ?? "?"}`);
  for (const l of layoutFindings(crew, columns)) deps.io.out(l);
}

// ── Local checks ─────────────────────────────────────────────────────────────

/** The `collie` finding, with the instance and state directory this run read. */
interface IdentityFinding extends Finding {
  /** The full name (`collie`, `collie-next`), never null (ADR 0194). */
  readonly instance: string;
  readonly stateDir: string;
}

/**
 * The very first line: this Collie's own version and platform. Not a check — there is nothing to
 * pass or fail — but an operator pasting a `doctor --json` block into a GitHub issue should never
 * have to be asked "which version was this" as a follow-up question.
 */
function identity(deps: DoctorDeps): IdentityFinding {
  const version = collieVersionBare(deps.ctx.root, (p) => deps.files.read(p));
  const platform = platformId(process.platform, process.arch) ?? `${process.platform}-${process.arch}`;
  // `instance` and `stateDir` ride on this finding so `--json` names the state it read (1.24.1).
  return { ...ok("collie", `v${version} · ${platform}`), instance: deps.ctx.instance, stateDir: deps.ctx.stateDir };
}

/** The first line of the human report: the instance's full name and the state directory read. */
function instanceLine(ctx: CliContext): string {
  return `instance: ${ctx.instance} · state ${ctx.stateDir}`;
}

/**
 * The plain note for an install 1.31.0 ran under a doubled name (ADR 0194, `doubledNameNote`): it
 * keeps that name, so the note gives no line to edit.
 */
function doubledNote(deps: DoctorDeps): string | null {
  const { ctx } = deps;
  const configRoot = join(ctx.home, ".config", "herdr", "plugins", "config");
  return doubledNameNote(ctx.env.COLLIE_INSTANCE, { configRoot, injectedDir: ctx.configDir, home: ctx.home, fileExists: (p) => deps.files.exists(p) });
}

/**
 * The two `config.toml` files (ADR 0040), both named whether or not they are there.
 *
 * BOTH paths are always in the message, because the failure this check exists for is a typo'd
 * `COLLIE_CONFIG` pointing at a file nobody wrote: the settings an operator believes they set are
 * then simply absent, and nothing else in Collie would say so. The verdict ladder is the layer's own
 * state — a dropped secret is the only `error`, because it is the only case where a value reached the
 * file and deliberately did not reach the process.
 */
function configFile(deps: DoctorDeps): Finding {
  const layer = deps.ctx.configLayer;
  // The PATHS come from the resolver, not from the layer, so both are named even when nothing was
  // read — which is exactly the typo'd-`COLLIE_CONFIG` case this check exists for.
  const present = new Map(layer.files.map((f) => [f.path, f.present]));
  const where = configFilePaths(deps.ctx.env, deps.ctx.home, deps.ctx.configDir)
    .map((f) => `${f.layer} ${f.path} (${present.get(f.path) === true ? "present" : "absent"})`)
    .join(" · ");
  if (layer.blocked.length > 0) {
    return bad(
      "config-file",
      `${where} — dropped ${layer.blocked.join(", ")}: the file holding them is not owner-only`,
      // Windows has no `chmod 600`: the loader's own warning above carries the `icacls` line for
      // that file (M43 spec 04), and on POSIX the remedy is what it always was.
      deps.host.platform === "win32"
        ? "run the `icacls` line the warning above names for that file, then `collie restart`"
        : "`chmod 600` that file, then `collie restart`",
    );
  }
  if (layer.problems.length > 0) {
    return warn(
      "config-file",
      `${where} — ${String(layer.problems.length)} problem(s)`,
      "`collie config check`",
    );
  }
  if (![...present.values()].includes(true)) {
    return skipped("config-file", `${where} — no config file, the env decides everything`, "`collie config init`");
  }
  return ok("config-file", `${where} — parsed clean`);
}

/** The bundle the bridge serves from disk at request time. Absent means a blank app, not an error page. */
function webDist(deps: DoctorDeps): Finding {
  const dist = join(deps.ctx.root, "web", "dist");
  const entries = deps.files.list(dist);
  if (!deps.files.exists(dist) || entries.length === 0) {
    return bad("web-dist", `${dist} is absent or empty — the app would load blank`, "`collie build`");
  }
  if (!entries.includes("index.html")) {
    return bad("web-dist", `${dist} has no index.html — a half-finished build`, "`collie build`");
  }
  return ok("web-dist", `${entries.length} entries, index.html present`);
}

/**
 * **How this Collie was installed.** Structural, never a marker file: a git dir makes it a checkout
 * (detached is the Herdr-managed shape), a `versions/X.Y.Z` parent with a `current` symlink beside it
 * makes it a binary install, and anything else is reported as unknown rather than guessed at. The
 * verdict comes from `classifyInstall`, which is also the one `collie update` forks on.
 */
/**
 * The PATH name that points INTO this root, or null when none of the usual ones does.
 *
 * A package installs `/usr/bin/collie` as a symlink into its own prefix, which is the layout
 * `bridge/root.ts` resolves the root back through. The candidates are read, never written, and a
 * name that points somewhere else is not this install's — so a second Collie on `$PATH` is reported
 * as "no PATH name points at it" rather than claimed.
 */
function packageSymlink(deps: DoctorDeps): string | null {
  const own = collieBinary(deps.ctx.root, deps.host);
  const candidates = ["/usr/bin/collie", "/usr/local/bin/collie", "/opt/homebrew/bin/collie", linkPath(deps.ctx.home)];
  for (const at of candidates) {
    const probe = deps.link.probe(at);
    if (probe.kind === "symlink" && resolveLinkTarget(at, probe.target) === own) return at;
  }
  return null;
}

function installKind(deps: DoctorDeps, install: InstallKind): Finding {
  const root = deps.ctx.root;
  const version = collieVersionBare(root, (p) => deps.files.read(p));
  switch (install.kind) {
    case "binary": {
      const layout = binaryLayout(root, deps.host);
      const kept = deps.files.list(layout.versionsDir).filter((v) => v !== layout.version).length;
      return ok(
        "install",
        `binary install, version ${layout.version} at ${layout.installRoot} (${kept} previous kept)`,
      );
    }
    case "linked-clone":
    case "detached-checkout": {
      if (isStagedCheckout(deps, root)) {
        // The normal shape since M15/02: a git WORKTREE of a release tag, under this install's own
        // `versions/`, with `current` beside it. Both signals are true here on purpose.
        const layout = binaryLayout(root, deps.host);
        return ok(
          "install",
          `staged checkout, version ${layout.version} at ${layout.installRoot} (worktree of ${root})`,
        );
      }
      if (install.alsoLayout) {
        // Both signals, and no build marker: a human put a working tree inside somebody's versions/
        // layout. `update` takes the git path — a `.git` means uncommitted work may be in there, and
        // the binary path would rename it into `.trash/`. Printed rather than hidden.
        return warn(
          "install",
          `a git checkout inside a binary layout (${root})`,
          "`collie update` will use the git path and leave the versions/ layout alone",
        );
      }
      if (install.kind === "detached-checkout") {
        return ok("install", `Herdr-managed checkout at ${root} (detached at ${version})`);
      }
      const branch = deps.exec.capture("git", ["-C", root, "symbolic-ref", "--short", "HEAD"]);
      const origin = originOf(deps.exec, root);
      const from = origin.kind === "repo" ? origin.repo : origin.kind === "other" ? origin.url : "no origin";
      return ok("install", `linked clone at ${root} (branch ${branch.stdout.trim() || "?"}, origin ${from})`);
    }
    case "packaged": {
      // THREE FACTS, because they are the three an operator needs to check the install by hand: the
      // kind, the prefix the root resolved to (which is what `bridge/root.ts` derived from a
      // realpath'd `execPath`, and what decides whether `web/dist` is found), and the PATH name
      // pointing into it (ADR 0021's pointer, here owned by the package manager rather than by
      // `collie link`). Healthy, never a warning: nothing is wrong with this install.
      const via = packageSymlink(deps);
      const named = packageCommand(root);
      const tail = [
        `version ${version}`,
        via === null ? "no PATH name points at it" : `via ${via}`,
        named === null ? PACKAGED_SENTENCE : `${PACKAGED_SENTENCE} — \`${named}\``,
      ].join(", ");
      return ok("install", `packaged install at ${root} (${tail})`);
    }
    case "unknown":
      if (install.why === "orphan-layout") {
        return warn(
          "install",
          `binary layout with no \`current\` symlink (${binaryLayout(root, deps.host).installRoot})`,
          "reinstall: curl -fsSL https://colliepwa.dev/install.sh | sh",
        );
      }
      if (install.why === "broken-checkout") {
        // NOT "cannot tell how this was installed" — we can tell, and the answer is why it stopped.
        // The remedy is a repair, and naming it matters: the alternative the operator would
        // otherwise reach for is a reinstall, which throws the working tree away.
        return warn(
          "install",
          `a checkout whose git data is unreadable (${root}/.git exists, git will not read it)`,
          "`git -C <root> status` to see what git says; repair or re-clone before updating",
        );
      }
      return warn(
        "install",
        install.why === "no-marker"
          ? `cannot tell how this Collie was installed (no herdr-plugin.toml at ${root})`
          : `cannot tell how this Collie was installed (${root} has no .git of its own and no versions/ layout above it)`,
        "`collie update` cannot run here; see docs/install.md",
      );
  }
}

/**
 * Is `root` a version of a STAGED checkout — a git worktree under a `versions/` directory that
 * carries the build marker its own build wrote? The marker is what tells this shape apart from a
 * clone someone dropped inside a binary install's layout, which is an ambiguity, not a design.
 */
function isStagedCheckout(deps: DoctorDeps, root: string): boolean {
  if (basename(dirname(root)) !== "versions") return false;
  return readBuildMarker(deps, root) !== null;
}

/**
 * **The `versions/` layout: what is live, what is retained, and whether `current` resolves.** This is
 * the outside view of the stage-then-swap shape both install kinds now use — the answer to "which
 * version am I running, and what would `--rollback` return to".
 *
 * On a checkout it also RECONCILES against `git worktree list`: a version is a worktree, and the two
 * halves of a worktree (its directory and git's administrative record of it) can be removed
 * separately. A record with no directory blocks the next `worktree add` of the same name, so it is
 * worth a line before it is worth an incident.
 */
function versionsLayout(deps: DoctorDeps, install: InstallKind): Finding {
  const root = deps.ctx.root;
  const staged = isStagedCheckout(deps, root);
  if (install.kind === "unknown") {
    return skipped("versions", "install kind unknown — nothing to report a layout for", "see docs/install.md");
  }
  if (install.kind === "packaged") {
    // The generic line below says "the next `collie update` stages one", which on this kind is a
    // promise about the exact command that refuses. Before `packaged` existed the same tree was
    // `unknown` and this check was skipped, so falling through would be a regression to a false
    // statement sitting three lines under an install line that says the opposite.
    return skipped(
      "versions",
      `a packaged install stages no versions — ${PACKAGED_SENTENCE}`,
      "your package manager keeps its own previous versions, if it keeps any",
    );
  }
  if (!staged && install.kind !== "binary") {
    if (install.kind === "detached-checkout") {
      return ok("versions", `in place at ${root} — a Herdr-managed checkout advances in place (ADR 0006)`);
    }
    return ok("versions", `in place at ${root} — no versions/ layout yet; the next \`collie update\` stages one`);
  }
  const kind = staged ? "checkout" : "binary";
  const layout = binaryLayout(root, deps.host);
  const versions = listVersions(deps, layout, kind);
  const at = currentVersionDir(deps, layout);
  const live = versions.find((v) => v.dir === at);
  // Newest first: what an operator scans this line for is the rollback target, which is the first
  // name after `current`.
  const newestFirst = versions.toReversed();
  const previous = newestFirst.filter((v) => v.complete && v.dir !== at).map((v) => v.dir);
  const kept = `${previous.length} retained${previous.length === 0 ? "" : ` (${previous.join(", ")})`}`;
  const drift = staged ? worktreeDrift(deps, layout, newestFirst.map((v) => v.dir)) : null;
  // Both errors below block an update: the runner rolls back only to the `current` it found, so with
  // no complete one a new version that fails its health check has nothing to switch back to, and
  // the service stays down. A retained version is no help there: the runner never picks one.
  if (at === null) {
    return blockingUpdate(bad(
      "versions",
      `${layout.currentLink} resolves to no version under ${layout.versionsDir} — ${kept}`,
      "`collie update` re-stages and re-points it; a binary install reinstalls with docs/install.md",
    ));
  }
  if (live === undefined || !live.complete) {
    return blockingUpdate(bad(
      "versions",
      `${layout.currentLink} → ${at}, which is ${live === undefined ? "not on disk" : `incomplete (no ${BUILD_MARKER})`} — ${kept}`,
      "`collie update --rollback` returns to the newest retained version",
    ));
  }
  if (drift !== null) return warn("versions", `current ${at} · ${kept} · ${drift}`, "`git worktree prune`");
  return ok("versions", `current ${at} · ${kept}`);
}

/** What `git worktree list` says that the directories under `versions/` do not, or null when they agree. */
function worktreeDrift(deps: DoctorDeps, layout: BinaryLayout, dirs: readonly string[]): string | null {
  const r = deps.exec.capture("git", ["-C", deps.ctx.root, "worktree", "list", "--porcelain"]);
  if (!r.found || r.code !== 0) return "git could not list the worktrees";
  const listed = r.stdout
    .split("\n")
    .filter((row) => row.startsWith("worktree "))
    .map((row) => row.slice("worktree ".length).trim())
    .filter((p) => dirname(p) === layout.versionsDir)
    .map((p) => basename(p));
  const orphaned = listed.filter((d) => !dirs.includes(d));
  const untracked = dirs.filter((d) => !listed.includes(d));
  if (orphaned.length === 0 && untracked.length === 0) return null;
  const said: string[] = [];
  if (orphaned.length > 0) said.push(`git still records ${orphaned.join(", ")} with no directory on disk`);
  if (untracked.length > 0) said.push(`${untracked.join(", ")} is on disk but git tracks no worktree there`);
  return said.join("; ");
}

/**
 * Where updates come from — the trust boundary, said out loud. On a binary install
 * `COLLIE_UPDATE_REPO` IS the source (it selects the tags endpoint and every constructed download
 * URL), and on a git install it is an assertion against `origin` that `collie update` refuses on.
 */
function updateSource(deps: DoctorDeps, install: InstallKind): Finding {
  const repo = updateRepoOf(deps.ctx.env);
  if (install.kind === "packaged") {
    // Naming a GitHub repo here would answer a question this install does not have. Nothing Collie
    // does fetches from it: `update` refuses, and the release listing is only ever read to say
    // whether a newer version exists. Where the new files actually come from is not on disk.
    const named = packageCommand(deps.ctx.root);
    return ok("update-source", named === null ? PACKAGED_SENTENCE : `${PACKAGED_SENTENCE} — \`${named}\``);
  }
  const isGit = install.kind === "linked-clone" || install.kind === "detached-checkout";
  if (!isGit) {
    return repo === DEFAULT_UPDATE_REPO
      ? ok("update-source", `github.com/${repo}`)
      : warn(
          "update-source",
          `github.com/${repo} (COLLIE_UPDATE_REPO) — updates come from a fork`,
          "unset COLLIE_UPDATE_REPO to take Collie's own releases",
        );
  }
  const origin = originOf(deps.exec, deps.ctx.root);
  if (originMatches(origin, repo)) {
    return repo === DEFAULT_UPDATE_REPO
      ? ok("update-source", `github.com/${repo}`)
      : warn(
          "update-source",
          `github.com/${repo} (COLLIE_UPDATE_REPO) — updates come from a fork`,
          "unset COLLIE_UPDATE_REPO to take Collie's own releases",
        );
  }
  if (origin.kind === "unresolvable") {
    return warn(
      "update-source",
      `this checkout cannot say where it came from (no \`origin\` remote, or no git), and updates are` +
        ` configured to come from github.com/${repo}`,
      "`collie update` will refuse rather than force-checkout; add an origin, or reinstall",
    );
  }
  const named = origin.kind === "repo" ? `github.com/${origin.repo}` : origin.url;
  // Blocks an update: it refuses before the fetch.
  return blockingUpdate(bad(
    "update-source",
    `origin is ${named} but updates are configured to come from github.com/${repo}`,
    '`collie update` will refuse; see docs/upgrading.md → "You run a fork"',
  ));
}

/**
 * macOS only, and only on a binary install: a browser-downloaded artifact carries
 * `com.apple.quarantine` and Gatekeeper then refuses the ad-hoc-signed binary with "the developer
 * cannot be verified". `curl` and `tar` do not set it, so the installer's path is unaffected — this
 * check exists to turn the one confusing macOS failure into a command. Gated on `xattr` existing,
 * which is how this stays a no-op everywhere else; reading an xattr changes nothing.
 */
function quarantine(deps: DoctorDeps, install: InstallKind): Finding[] {
  if (install.kind !== "binary") return [];
  if (deps.exec.which("xattr") === null) return [];
  const binary = collieBinary(binaryLayout(deps.ctx.root, deps.host).currentLink, deps.host);
  const r = deps.exec.capture("xattr", ["-p", "com.apple.quarantine", binary]);
  if (!r.found || r.code !== 0) return [];
  return [
    warn(
      "quarantine",
      `${binary} carries com.apple.quarantine — Gatekeeper will refuse to run it`,
      `xattr -d com.apple.quarantine ${binary}`,
    ),
  ];
}

/**
 * Herdr's socket. Existence is the whole probe: dialling it would need a `Bun.connect` seam this
 * suite cannot exercise (CLAUDE.md), and a socket file that exists with nothing behind it fails the
 * next check an operator runs anyway — `herdr status` — which is what the remedy names.
 */
function herdrSocket(deps: DoctorDeps): Finding {
  if (!deps.files.exists(deps.ctx.socket)) {
    return bad(
      "herdr-socket",
      `no socket at ${deps.ctx.socket} — everything the bridge shows comes through it`,
      "check `herdr status`, or point HERDR_SOCKET_PATH at the socket in use, then `collie restart`",
    );
  }
  return ok("herdr-socket", deps.ctx.socket);
}

/** A bind that only loopback can reach. Not loopback itself — `127.0.0.1` is the right answer solo. */
function isLoopbackBind(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "localhost" || h === "::1" || h === "[::1]" || h.startsWith("127.");
}

/**
 * Whether this peer dials its lead on loopback. The stored address goes through `crewUrl`, the same
 * builder the dial uses, so an address the dial would refuse never counts.
 */
function leadIsOnLoopback(address: string | null): boolean {
  const url = address === null ? null : crewUrl(address, "");
  return url !== null && isLoopbackBindHost(new URL(url).hostname);
}

/**
 * **The #1 field trap.** A peer that kept the default loopback bind answers its own machine and
 * nobody else, so the lead's `hello` never lands, the member never loses its `provisional` marker,
 * and every symptom points at the lead.
 *
 * Except when this peer reaches its lead on loopback too. Then the lead sits on this host or at the
 * far end of an operator-owned tunnel (an `ssh -L`/`-R` pair, say), the lead's own dial arrives over
 * that same tunnel, and loopback is the right bind: ADR 0013's table names both rows. This peer
 * cannot see the lead's dial, so a tunnel that runs one way only is the lead's `member-reach` to
 * catch.
 *
 * Or when the lead has already dialled this listener. A peer never stores its own advertised
 * address (only the lead holds `peers[].address`), so a member enrolled at `127.0.0.1:<port>` on the
 * lead's own machine, joined by the lead's public name, looks like the trap from here. The runtime
 * marker's `leadLastDialledAt` is the proof: an admitted call from the lead reached a loopback bind,
 * so the lead shares this machine or the tunnel.
 */
function bindCheck(input: {
  readonly deps: DoctorDeps;
  readonly mode: string;
  readonly leadOnLoopback: boolean;
  readonly leadLastDialledAt: number | null;
}): Finding {
  const { deps, mode, leadOnLoopback, leadLastDialledAt } = input;
  const host = resolvedBind(deps);
  const shown = bindIsWildcard(host) ? "0.0.0.0/:: (COLLIE_HOST empty)" : host;
  if (mode === "peer" && isLoopbackBind(host)) {
    if (leadOnLoopback) {
      return ok("bind", `${shown} (mode peer: this peer listens on loopback, and it reaches its lead on loopback too, so the lead sits on this host or at the end of a tunnel)`);
    }
    if (leadLastDialledAt !== null) {
      return ok(
        "bind",
        `COLLIE_HOST=${host} on a peer, and the lead dialled this listener at ${new Date(leadLastDialledAt).toISOString()}, so it shares this machine`,
      );
    }
    const suggestion = tailnetName(deps.exec) ?? "<address the lead can dial>";
    return bad(
      "bind",
      `COLLIE_HOST=${host} on a PEER — only this machine can reach the crew listener, so the lead's` +
        " probe has not landed yet and the member stays provisional until it does",
      `set COLLIE_HOST=${suggestion} in ${join(deps.ctx.configDir, ".env")}, then \`collie restart\``,
    );
  }
  // The other direction, and it stops the process rather than degrading it: outside a crew, a bind
  // that is not loopback is REFUSED at boot (bridge/index.ts), because every browser write gate is a
  // header a client can set. Asking bridge/config.ts rather than re-deciding here keeps one rule.
  if (
    mode === "solo" &&
    nonLoopbackBindRefusal({
      host,
      allowNonLoopbackBind: envBool("COLLIE_ALLOW_NON_LOOPBACK_BIND", false, deps.ctx.env),
    }) !== null
  ) {
    // Blocks an update: the new bridge and the rollback both exit at boot on the same setting.
    return blockingUpdate(bad(
      "bind",
      `COLLIE_HOST=${shown} is not loopback and this collie is in no crew — the bridge refuses to start`,
      `set COLLIE_HOST=127.0.0.1 in ${join(deps.ctx.configDir, ".env")} and put your ingress in front, or set COLLIE_ALLOW_NON_LOOPBACK_BIND=1 if you meant it`,
    ));
  }
  return ok("bind", `${shown} (mode ${mode})`);
}

/**
 * `COLLIE_HOST` as the BRIDGE resolves it (`resolveBridgeHost` in `bridge/config.ts`: absent ⇒
 * loopback, explicitly empty ⇒ every interface), which is also how `crew status` prints it and how
 * the `collie start`/`status` banner probes readiness. Resolving it differently here would make
 * `doctor` warn about a bind the process never had.
 */
const resolvedBind = (deps: DoctorDeps): string => resolveBridgeHost(deps.ctx.env);

/**
 * Whether any device is paired here (M46 spec 03). Pairing is always on (ADR 0086): with nothing in
 * `paired-devices.json` the bridge answers `/api/health` and `/api/pair` and refuses every other
 * `/api` route with `device not paired`, so the phone shows its pair screen and nothing else. A warning
 * and not an error: it is the state every fresh install starts in, and the remedy is one command.
 *
 * Read off disk through `pairedRegistryOf`, the reader `devices list` uses, so a half-written file
 * counts the same devices here as there. A PEER is skipped: it publishes no front door (ADR 0013), its phone
 * reads it through the lead, and the lead's registry is the one that decides.
 */
function pairedDevices(deps: DoctorDeps, mode: string): Finding {
  if (mode === "peer") {
    return skipped("pairing", "a peer is read through its lead — pair devices on the lead", "`collie pair` on the lead");
  }
  // A file that is THERE and not a registry is its own finding, before the count: `pairedRegistryOf`
  // reads it as empty, while the bridge answers every phone `503 pairing unavailable` until it can
  // read it (bridge/pairing.ts, RegistryUnreadableError). Saying "no device paired" would send the
  // operator to pair again over a registry that still holds every device.
  const raw = deps.files.read(join(deps.ctx.stateDir, DEVICES_FILENAME));
  if (raw !== null && parseRegistryText(raw) === null) {
    return warn(
      "pairing",
      `${DEVICES_FILENAME} is there and cannot be read: every phone gets 503 \`pairing unavailable\` until it can`,
      `restore ${join(deps.ctx.stateDir, DEVICES_FILENAME)} from a backup, or move it aside and run \`collie pair\` for each phone`,
    );
  }
  const devices = pairedRegistryOf(deps.files, deps.ctx.stateDir).devices;
  const live = devices.filter((d) => !isExpired(d, Date.now()));
  if (devices.length === 0) {
    return warn(
      "pairing",
      "no device paired yet: every /api route but health and pair answers 403 `device not paired`",
      "run `collie pair` here and enter the code on the phone",
    );
  }
  if (live.length === 0) {
    return warn(
      "pairing",
      `${String(devices.length)} device(s) paired, and every pairing has expired: no device can read or write`,
      "run `collie pair` here and enter the code on the phone",
    );
  }
  return ok("pairing", `${String(live.length)} device(s) paired`);
}

/** The operator's own decision, reported back — never a failure (ADR 0013's posture). */
function bindWildcard(deps: DoctorDeps): Finding {
  if (!bindIsWildcard(resolvedBind(deps))) return ok("bind-wildcard", "bound to one address");
  return warn(
    "bind-wildcard",
    "COLLIE_HOST is a wildcard — ALL interfaces, gated only by pinned mTLS + the crew secret (§3)",
    `deliberate? nothing to do. Otherwise set COLLIE_HOST to one address in ${join(deps.ctx.configDir, ".env")} and \`collie restart\``,
  );
}

/**
 * The tailnet ACL smoke alarm, and **its asymmetry is load-bearing**: an empty inbound packet filter
 * proves this node admits nobody; a non-empty one proves nothing at all (a filter can grant some peer
 * some port and still not grant your phone :443). So the pass reads `can't disprove`, never as proof
 * of reachability — the wording is the check.
 */
function acl(deps: DoctorDeps): Finding {
  if (deps.exec.which("tailscale") === null) {
    return skipped(
      "acl",
      "no `tailscale` here — this node's inbound packet filter cannot be read",
      "check your tailnet ACL policy by hand (`tailscale debug netmap`, on a host that has it)",
    );
  }
  if (tailnetInboundBlocked(deps.exec)) {
    return bad(
      "acl",
      "this node's inbound packet filter is EMPTY — no tailnet peer is admitted, so the URL is a" +
        " promise nothing can keep and the failure reads as `server down`",
      "grant this node access in your TAILNET ACL policy (not a Collie verb), then re-run `collie doctor`",
    );
  }
  return ok("acl", "inbound packet filter is non-empty — can't disprove reachability; non-empty proves nothing");
}

/**
 * `tailscale serve` reality vs. the `tailscale-managed-handler` record. Only a mapping matching the
 * record is ours (ADR 0001); a mapping we do not own is REPORTED, never touched — and a **peer** with
 * any mapping at all is an error, because a peer publishes nothing (ADR 0013).
 */
export function frontDoor(deps: DoctorDeps, mode: string): Finding {
  const skip = deps.ctx.env.COLLIE_SKIP_SERVE === "1";
  const raw = deps.files.read(deps.ctx.handlerFile);

  if (raw !== null && mode === "peer") {
    return bad(
      "front-door",
      `this collie is a PEER and still owns a \`tailscale serve\` mapping (${deps.ctx.handlerFile}) —` +
        " a peer publishes no front door (ADR 0013)",
      "`collie unserve` here",
    );
  }
  if (skip && raw !== null) {
    return warn(
      "front-door",
      "COLLIE_SKIP_SERVE=1, but a Collie-owned mapping is still recorded — the ingress you think is" +
        " closed may still be open",
      "`collie unserve` here",
    );
  }
  if (skip) return ok("front-door", "COLLIE_SKIP_SERVE=1 — the operator owns the ingress, Collie publishes nothing");

  if (deps.exec.which("tailscale") === null) {
    return skipped(
      "front-door",
      "no `tailscale` here — the published mapping cannot be read",
      "install tailscale and `collie serve`, or set COLLIE_SKIP_SERVE=1 if you own the ingress (docs/deployment.md Variant E)",
    );
  }
  // Read the state before the certificates: a signed-out Tailscale answers `status --json` with
  // exit 0 and no `CertDomains`, which reads as "no HTTPS" and blames the wrong thing.
  const state = readTailscale(deps.exec);
  if (state.kind === "down") {
    return skipped(
      "front-door",
      "Tailscale is not running here, so the published mapping cannot be read yet",
      "fix the tailscale line first, then run `collie doctor` again",
    );
  }
  if (state.kind === "slow") {
    return skipped(
      "front-door",
      `\`tailscale status --json\` did not answer within ${TAILSCALE_PROBE_MS / 1000} seconds, so the published mapping cannot be read yet`,
      "run `tailscale status` by hand, then `collie doctor` again",
    );
  }
  if (state.kind === "unreadable") {
    return skipped(
      "front-door",
      "`tailscale status --json` did not answer readably",
      "run it by hand, then `collie doctor` again",
    );
  }
  // No certificates, no https door — and `tailscale serve` says so by asking a question at a
  // terminal a service has not got (#172). `collie serve` refuses on this same fact; doctor names it
  // here so the operator reads it before they type the verb.
  if (deps.ctx.serveMode === "https" && state.kind === "running" && certDomains(state.json)?.length === 0) {
    return warn(
      "front-door",
      "this tailnet has no HTTPS certificates, so an https front door cannot be published",
      HTTPS_DISABLED_HINT,
    );
  }
  const status = liveServeStatus(deps);
  if (status === null) {
    return skipped(
      "front-door",
      "`tailscale serve status --json` did not answer readably",
      "run it by hand; then `collie serve` if this collie's root mount is missing",
    );
  }

  if (raw === null) {
    // No record. On a peer that is the correct state; on a lead it is a crew with no published URL.
    const proxy = `http://127.0.0.1:${deps.ctx.port}`;
    const listener = deps.ctx.serveMode === "http" ? deps.ctx.port : deps.ctx.servePort;
    let availability;
    try {
      availability = rootAvailability(status, listener, deps.ctx.serveMode, proxy, deps.ctx.basePath);
    } catch {
      return skipped("front-door", "the serve status was not readable", "run `tailscale serve status --json` by hand");
    }
    if (mode === "peer") {
      // Does not block an update: the mapping listens on the serve port, not on the port the peer
      // binds, so the new version starts beside it, and the update leaves it no worse.
      return availability === "adoptable"
        ? bad(
            "front-door",
            `this collie is a PEER and a root mount on :${listener} still proxies to ${proxy} — a peer publishes nothing (ADR 0013)`,
            "`collie unserve` here",
          )
        : ok("front-door", "a peer publishes nothing, and nothing of ours is published");
    }
    if (availability === "occupied" || availability === "protocol-mismatch") {
      return warn(
        "front-door",
        `:${listener} carries a root mount Collie does not own (${availability}) — reported, never touched`,
        "free that listener, or point Collie elsewhere, then `collie serve`",
      );
    }
    // A root that already proxies to us with no record of it: a door made by hand, which is what
    // docs/windows.md told Windows operators to do before 2026-10-28, or one published before
    // ownership was recorded at all. It works, and Collie cannot tear it down, because only a
    // recorded mapping is ours (ADR 0001). The next publish adopts it (`rootAvailability`).
    if (availability === "adoptable") {
      return warn(
        "front-door",
        `:${listener} proxies to ${proxy}, but Collie has no record of this mapping (it was made by hand)`,
        "run `collie start` once; it adopts this mapping and records it",
      );
    }
    const detail = `no Collie-managed mapping is recorded and nothing of ours is published on :${listener}`;
    const publishRemedy = "`collie serve` here (or COLLIE_SKIP_SERVE=1 if you own the ingress)";
    const stray = handMadeDoorFinding(deps, status, listener);
    if (stray !== null) return stray;
    return mode === "lead"
      ? bad(
          "front-door",
          `${detail} — the crew has a lead with no URL for the phone`,
          publishRemedy,
        )
      : warn(
          "front-door",
          `${detail} — the phone has nothing to point at`,
          publishRemedy,
        );
  }

  let record;
  try {
    record = parseRecord(raw);
  } catch (err) {
    return warn(
      "front-door",
      `the ownership record is unreadable — ${err instanceof Error ? err.message : String(err)}; Collie` +
        " will refuse to tear down what it cannot prove it owns",
      `fix or remove ${deps.ctx.handlerFile}, then \`collie serve\``,
    );
  }
  // The record names the mount the door was published at; the bridge serves the one in its
  // environment. When the two differ the phone opens one path and the app lives at another, and
  // nothing else reports it (ADR 0052).
  if (record.path !== deps.ctx.basePath) {
    return warn(
      "front-door",
      `the published door is the ${mountName(record.path)} on ${record.hostPort}, but COLLIE_BASE_PATH` +
        ` mounts this collie at ${deps.ctx.basePath} — the phone and the app name different paths`,
      "`collie serve` here to move the door to the configured mount",
    );
  }
  const fingerprint = fingerprintRoot(status, record.hostPort, record.port, record.path);
  if (fingerprint === `${record.mode}|proxy:${record.proxy}`) {
    const at = record.path === "/" ? "" : ` at ${record.path}`;
    return handMadeDoorFinding(deps, status, record.port) ?? ok("front-door", `${record.hostPort}${at} → ${record.proxy} (recorded and live)`);
  }
  if (fingerprint === "absent") {
    return handMadeDoorFinding(deps, status, record.port) ?? warn(
      "front-door",
      `the record names ${record.hostPort}, but no root mount is published there`,
      "`collie serve` here to republish it",
    );
  }
  return warn(
    "front-door",
    `the record names ${record.hostPort} → ${record.proxy}, but that root is now ${fingerprint} —` +
      " something else owns it and Collie will not touch it",
    `\`collie serve\` here, or clear ${deps.ctx.handlerFile} if that mapping is deliberately someone else's`,
  );
}

/**
 * A root mount on a listener other than `ownPort` that still proxies to this Collie's loopback: a
 * door made by hand (the old Headscale recipe used port 80). Collie never adopts it and
 * `collie uninstall` never removes it, so it is named. Null when there is none. Callers use it only
 * when the own door is fine or missing, so no other answer is hidden behind it.
 */
function handMadeDoorFinding(
  deps: DoctorDeps,
  status: NonNullable<ReturnType<typeof liveServeStatus>>,
  ownPort: number,
): Finding | null {
  const proxy = `http://127.0.0.1:${deps.ctx.port}`;
  const stray = handMadeDoors(status, ownPort, proxy, deps.ctx.basePath)[0];
  if (stray === undefined) return null;
  return warn(
    "front-door",
    `:${stray.listener} proxies to ${proxy}, made by hand on a port Collie does not manage; collie uninstall will not remove it`,
    `remove it with \`tailscale serve --${stray.protocol}=${stray.listener} --set-path=${deps.ctx.basePath} off\`, then run \`collie start\`, which publishes on Collie's own port (docs/windows.md)`,
  );
}

/** `tailscale serve status --json`, parsed — `null` for every "can't tell", as everywhere else. */
function liveServeStatus(deps: DoctorDeps): ReturnType<typeof parseServeStatus> | null {
  const r = deps.exec.capture("tailscale", ["serve", "status", "--json"], TAILSCALE_PROBE_MS);
  if (!r.found || r.code !== 0) return null;
  try {
    return parseServeStatus(r.stdout);
  } catch {
    return null;
  }
}

/**
 * This bridge's own `/api/snapshot`, as text — `null` when nothing answered there.
 *
 * The address is the one the bridge BOUND (`resolveBridgeHost`, as `status` probes it), not a
 * hard-wired loopback: a peer sets `COLLIE_HOST` to its tailnet address and never answers on
 * 127.0.0.1, and dialling loopback there would report "the bridge is down" against a bridge that is
 * up. A wildcard bind answers everywhere, so loopback is the right dial for it.
 *
 * A READ, and the only route this verb asks its own bridge for. The budget is short on purpose:
 * `doctor` is run when something is already wrong, and a hung diagnostic is a worse answer than
 * "it did not answer".
 */
async function ownSnapshot(deps: DoctorDeps): Promise<SnapshotRead> {
  // The configured login (issue #238, below) rides beside the bridge's local read credential, which
  // `readOwnSnapshot` adds itself: reads need a pairing token now (ADR 0086) and this process holds none.
  return readOwnSnapshot(deps, { extraHeaders: identityHeader(deps) });
}

/** A thunk that runs at most once: the first caller pays, every later one shares the same promise. */
function once<T>(run: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= run());
}

/** Why the bridge's own verdict was not available, for the sentence that falls back to the process. */
function ownAnswerSentence(read: SnapshotRead): string {
  switch (read.kind) {
    case "refused":
      return `the bridge refused this check's own read of \`/api/snapshot\` (${String(read.status)})`;
    case "silent":
      return "the bridge did not answer `/api/snapshot`";
    case "member":
      return "this check does not read `/api/snapshot` on a crew member";
    case "body":
      return "the bridge's `/api/snapshot` carries no restart verdict";
  }
}

/**
 * Is the running bridge still executing the collie that is installed?
 *
 * Two different questions live under one check id, because the operator's question is one:
 * "is what I am talking to the code that is on this disk?"
 *
 * ── ON A SINGLE-FILE INSTALL (`binary`, `packaged`) IT IS ANSWERED ───────────
 * The payload ships no `bridge/` — the bridge is compiled INTO `bin/collie` — so there is no source
 * tree for the process to be behind, and `bridgeStale` is permanently false there. What there IS is
 * an executable, and a package manager replaces it and restarts NOTHING. Observed on Arch:
 * `pacman -U` of a rebuilt `collie-bin` leaves the service active on a deleted inode, still serving
 * the old code, while every version file around it describes the new build. On a rebuild of the same
 * version the version comparison in `bridge/update.ts` cannot see it at all, because no version
 * string moved.
 *
 * THE BRIDGE IS ASKED FIRST (issue #238). It already answers this exact question about itself, on
 * every snapshot, as `update.restartNeeded`: two witnesses, the version files against the version it
 * booted with, and on Linux `/proc/self/exe` against the file on disk (`selfExeReplaced`,
 * bridge/index.ts). That answer needs no pid and no `/proc` from this side, which is what a launchd
 * or unsupervised install on a Mac had neither of — there `bridgePid` had no tier to ask, and even
 * with a pid there is no `/proc/<pid>/exe` to read, so the check said "no pid" against a bridge that
 * was up and could have said. The bridge also spells the restart command for its own install kind,
 * so the remedy is its sentence rather than a guess.
 *
 * Asking the process whether it is stale is not circular: neither witness runs new code. Both compare
 * a value captured at boot (the version, the inode) against a file on disk NOW, and a stale process
 * reads the disk as well as a fresh one. What it is, on Linux, is a superset of the read below, and
 * elsewhere the only read there is. Two limits are accepted and said rather than hidden: the bridge
 * recomputes the answer at most every `STALE_TTL_MS` (5s, bridge/update.ts), so a `doctor` run inside
 * that window after a swap can still read the previous answer; and off Linux the pass rests on the
 * version witness alone, which the finding's own sentence states.
 *
 * Only when the snapshot carried no verdict — refused, silent, or an older bridge — is the process
 * read from outside: `/proc/<pid>/exe` of the bridge's own pid, judged by {@link classifyExe}. The
 * check was once skipped here with the sentence "whatever installs the new version restarts it",
 * which is simply false for a package manager.
 *
 * ── ON A CHECKOUT IT STILL IS NOT ───────────────────────────────────────────
 * There the process may be behind `bridge/*.ts`, and the running bridge leaves exactly one artefact
 * (`crew-runtime.json`, bridge/crew/staleness.ts) recording `bootedAt`, `pid`, the mode and the
 * roster — not a version, and not a source stamp. Answering that would take a new field, a new file
 * or a new route, so it ships `skipped` rather than approximating.
 */
function restartPending(
  deps: DoctorDeps,
  install: InstallKind,
  marker: CrewRuntimeMarker | null,
  read: SnapshotRead,
): Finding {
  if (install.kind !== "binary" && install.kind !== "packaged") {
    return skipped(
      "restart-pending",
      "the running bridge records no version — `crew-runtime.json` carries its boot time, pid, mode and" +
        " roster, and nothing names the code it is executing",
      "`collie restart` after any build if in doubt; `collie logs` dates the running process",
    );
  }
  const own = restartVerdictOf(read);
  if (own !== null) {
    const binary = collieBinary(deps.ctx.root, deps.host);
    if (own.restartNeeded) {
      return warn(
        "restart-pending",
        `the running bridge reports that ${binary} no longer holds the collie it is executing — the` +
          " files were replaced under it and nothing restarted it",
        `\`${own.restartCommand ?? "collie restart"}\``,
      );
    }
    // On Linux the bridge compared both the version files and the executable's inode; elsewhere
    // there is no `/proc/self/exe`, so only the version witness spoke, and a same-version rebuild
    // by a package manager would pass unseen. Said, rather than reported as a full pass.
    return ok(
      "restart-pending",
      process.platform === "linux"
        ? `the running bridge reports it is executing ${binary}, the installed collie`
        : `the running bridge reports it is executing the version installed at ${binary} — judged by` +
            " version alone on this platform, where the executable itself cannot be compared",
    );
  }
  const pid = bridgePid(deps, marker);
  const evidence = exeEvidence(deps, pid, marker);
  const installed = exePathOf(evidence.exeLink) ?? collieBinary(deps.ctx.root, deps.host);
  switch (classifyExe(evidence)) {
    case "replaced":
      return warn(
        "restart-pending",
        `the running bridge is executing a collie that ${installed} no longer holds — the files were` +
          " replaced under it and nothing restarted it",
        "`collie restart`",
      );
    case "current":
      return ok("restart-pending", `the running bridge is executing ${installed}, the installed collie`);
    case "unknown":
      return skipped(
        "restart-pending",
        pid === null
          ? `${ownAnswerSentence(read)}, and there is no pid for the bridge — without one there is no` +
              " executable to compare against the installed collie"
          : `the executable behind pid ${String(pid)} could not be read, so it cannot be compared` +
              " against the installed collie",
        "`collie restart` after a package upgrade — a package manager replaces the files and restarts" +
          " nothing; `collie logs` dates the running process",
      );
  }
}

/**
 * The bridge's pid, from the tier that started it: the systemd unit's `MainPID`, else the pidfile
 * the unsupervised tier writes, else the pid the running bridge recorded in `crew-runtime.json`.
 *
 * Read-only throughout — `systemctl show` prints a property and touches nothing.
 */
function bridgePid(deps: DoctorDeps, marker: CrewRuntimeMarker | null): number | null {
  const shown = deps.exec.capture("systemctl", [
    "--user",
    "show",
    unitName(deps.ctx.instance),
    "--property=MainPID",
    "--value",
  ]);
  const main = shown.found && shown.code === 0 ? Number(shown.stdout.trim()) : Number.NaN;
  if (Number.isInteger(main) && main > 1) return main;
  const fromFile = Number(deps.files.read(pidFilePath(deps.ctx.configDir, deps.ctx.instance))?.trim() ?? "");
  if (Number.isInteger(fromFile) && fromFile > 1) return fromFile;
  // A bridge that neither systemd nor the pidfile tier owns still wrote its own pid, but only in a
  // crew — a solo instance writes no marker (CREW_PROTOCOL.md §11's zero-tax contract).
  return marker === null ? null : marker.pid;
}

/**
 * The five probes {@link classifyExe} judges. Each one is allowed to decline, and every one of them
 * is a read.
 *
 * `startedAtMs` comes from the marker only when it names THIS pid: it is the boot stamp of the
 * process that wrote it, and taken from any other pid it would be a start time for a process it does
 * not describe. That is the mtime fallback's only source here, which is why a non-Linux solo install
 * lands on `unknown` rather than on a guess.
 */
function exeEvidence(deps: DoctorDeps, pid: number | null, marker: CrewRuntimeMarker | null): ExeEvidence {
  if (pid === null) {
    return { exeLink: null, exeInode: null, installedInode: null, installedMtimeMs: null, startedAtMs: null };
  }
  const procExe = `/proc/${String(pid)}/exe`;
  const exeLink = deps.files.readlink(procExe);
  const installedPath = exePathOf(exeLink) ?? collieBinary(deps.ctx.root, deps.host);
  const installed = deps.files.stat(installedPath);
  return {
    exeLink,
    exeInode: deps.files.stat(procExe)?.inode ?? null,
    installedInode: installed?.inode ?? null,
    installedMtimeMs: installed?.mtimeMs ?? null,
    startedAtMs: marker !== null && marker.pid === pid ? marker.bootedAt : null,
  };
}

/**
 * Local clock vs. the far side's, from the HTTP `Date` on the `hello` this verb already sent —
 * **no new route, field or exchange** (§8.6's window is the threshold, and a failure there is the
 * uniform 401 that says nothing about clocks).
 */
function clock(inCrew: boolean, probes: Map<string, PeerOutcome<HelloResult>>): Finding {
  if (!inCrew) {
    return skipped(
      "clock",
      "solo — there is no far side to compare against, and inventing a reference clock is worse than silence",
      "re-run `collie doctor` once this collie is in a crew",
    );
  }
  const deltas: { member: string; delta: number }[] = [];
  for (const [member, outcome] of probes) {
    if (!outcome.ok || outcome.date === null) continue;
    deltas.push({ member, delta: outcome.date - outcome.receivedAt });
  }
  if (deltas.length === 0) {
    return skipped(
      "clock",
      "no member answered with a readable `Date` header — nothing to compare this clock against",
      "fix the link first (`collie crew status`), then re-run `collie doctor`",
    );
  }
  const worst = deltas.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a));
  const seconds = Math.round(Math.abs(worst.delta) / 1000);
  const direction = worst.delta > 0 ? "behind" : "ahead of";
  const detail = `this machine's clock is ${seconds}s ${direction} "${worst.member}"`;
  if (Math.abs(worst.delta) > CLOCK_ERROR_MS) {
    return bad(
      "clock",
      `${detail} — past §8.6's ±5m window, so every signed membership request is refused as a bare 401` +
        " that says nothing about clocks",
      "enable NTP on whichever machine is off (`timedatectl set-ntp true`), then `collie restart` there",
    );
  }
  if (Math.abs(worst.delta) > CLOCK_WARN_MS) {
    return warn(
      "clock",
      `${detail} — inside §8.6's ±5m window, but drifting toward it`,
      "enable NTP on whichever machine is off (`timedatectl set-ntp true`)",
    );
  }
  return ok("clock", `${detail} — well inside §8.6's ±5m window`);
}

// ── Which multiplexer this collie drives, and whether it is answering ────────
//
// THE PROBE IS A READ AND STAYS ONE. `tmux list-sessions` and `zellij list-sessions` are the two
// cheapest questions each multiplexer answers, and neither of them starts a server, attaches a
// client or creates a session — `doctor` never brings a multiplexer up, because a server this verb
// started is evidence it manufactured.
//
// EVERY NAME COMES FROM THE REGISTRY. The valid mux names, the endpoint variable and the per-adapter
// binary resolution are all imported from `bridge/mux/` rather than restated here, so a fourth
// multiplexer cannot leave this file quietly reporting a stale set. What is written out per mux —
// the argv of the liveness probe — is exactly what cannot be shared: each one has its own CLI.

/** The target the bridge would build for these settings (`bridge/index.ts`), minus nothing. */
function muxTarget(settings: MuxSettings): MuxTarget {
  return {
    endpoint: settings.endpoint,
    // Zero means "the adapter's own default" (`createMux`'s factories read `timeoutMs || DEFAULT`),
    // and nothing here ever calls the adapter, so no budget of this verb's is being declared.
    timeoutMs: 0,
    options: {
      [TMUX_BINARY_OPTION]: settings.tmuxBin,
      [ZELLIJ_BINARY_OPTION]: settings.zellijBin,
      [TERN_BINARY_OPTION]: settings.ternBin,
      [REX_BINARY_OPTION]: settings.rexBin,
    },
  };
}

/**
 * What the configured adapter DECLARES, or `null` when the name is not one this build drives.
 *
 * Built through the registry's own factory, so the declaration is the adapter's rather than a second
 * table here that would drift the day a multiplexer's capabilities changed. Constructing an adapter
 * is not a call to a multiplexer — every factory in the tree builds stateless configuration (a
 * socket path, a binary path, a session name) and dials nothing until a method is invoked, which
 * nothing here does.
 */
function muxDeclaration(settings: MuxSettings): MuxCapabilityDeclaration | null {
  const factory = factoryFor(buildMuxRegistry(), settings.name);
  return factory === undefined ? null : factory.create(muxTarget(settings)).capabilities;
}

/**
 * What the history section is told about session ids on this install (M74).
 *
 * A multiplexer that names agents itself but not their sessions reports one only through the hooks:
 * with none installed `agent-sessions` is skipped and says to install them, and with them installed it
 * is the observed result and its remedy is the hook. A multiplexer with no hook path at all (a
 * declaration with no matcher) is skipped with the adapter's own note.
 */
function sessionRefDeps(
  declaration: MuxCapabilityDeclaration | null,
  chosen: MuxSettings,
  sessionsFromHooks: boolean,
  hooksInstalled: boolean,
): Pick<HistoryDeps, "noSessionRefs" | "noSessionRefsRemedy" | "sessionsFromHooks"> {
  if (sessionsFromHooks) {
    return hooksInstalled
      ? { noSessionRefs: undefined, noSessionRefsRemedy: undefined, sessionsFromHooks: true }
      : {
          noSessionRefs: "the hooks are not installed, and a hook is what adds a Claude or Codex pane's session",
          noSessionRefsRemedy:
            "`collie hooks install claude` for Claude, `collie hooks install codex --native` for Codex (started as `codex --no-daemon`), then relaunch the agent in the pane",
          sessionsFromHooks: false,
        };
  }
  const bare = declaration !== null && declaration.supports.agentDetection && !declaration.supports.agentSessionRef;
  return {
    noSessionRefs: bare ? (declaration.notes.agentSessionRef ?? `${chosen.name} reports no agent session`) : undefined,
    noSessionRefsRemedy: undefined,
    sessionsFromHooks: false,
  };
}

/**
 * Does this multiplexer name its agents on its own wire and still lack the session id, so that only
 * a hook can supply it? True when it declares `agentDetection`, no `agentSessionRef`, and has a
 * beacon matcher to join the hook to its panes.
 */
function lacksSessionRef(settings: MuxSettings, declaration: MuxCapabilityDeclaration | null): boolean {
  if (declaration === null || !declaration.supports.agentDetection || declaration.supports.agentSessionRef) return false;
  return factoryFor(buildMuxRegistry(), settings.name)?.beaconMatcher !== undefined;
}

/** Where Windows keeps the long-path switch, and the value `reg query` reads. */
export const LONG_PATHS_KEY = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem";
/** An install folder longer than this leaves little room under 260 characters for what sits inside it. */
export const LONG_INSTALL_PATH = 200;
const PANE_PATH_LIMIT =
  "Herdr cannot start a pane in a folder whose path is longer than 260 characters (os error 267). Keep your work folders short.";

/**
 * `windows-long-paths`: Windows only, and never more than a warning. Measured on the VM on 2026-10-02:
 * with `LongPathsEnabled` 0, a pane asked for in a 280-character folder fails inside Herdr with
 * `CreateProcessW ... The directory name is invalid (os error 267)`. Read with `reg query`, which
 * needs no administrator.
 */
export function windowsLongPaths(deps: Pick<DoctorDeps, "ctx" | "exec">): Finding {
  const check = "windows-long-paths";
  const r = deps.exec.capture("reg", ["query", LONG_PATHS_KEY, "/v", "LongPathsEnabled"]);
  const value = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(r.stdout)?.[1];
  const enabled = value === undefined ? null : Number.parseInt(value, 16) !== 0;
  const long = deps.ctx.root.length > LONG_INSTALL_PATH;
  if (long) {
    return warn(
      check,
      `${PANE_PATH_LIMIT} The install folder ${deps.ctx.root} is ${String(deps.ctx.root.length)} characters long.`,
      "install Collie in a shorter folder: set COLLIE_DIR to a short path, then run install.ps1 again",
    );
  }
  if (enabled === false) {
    return warn(
      check,
      `${PANE_PATH_LIMIT} LongPathsEnabled is 0 on this machine.`,
      `in an Administrator PowerShell: Set-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name LongPathsEnabled -Value 1`,
    );
  }
  if (enabled === null) return skipped(check, "`reg query` could not read LongPathsEnabled", "run `collie doctor` from a PowerShell");
  return ok(check, `LongPathsEnabled is 1, and the install folder is ${String(deps.ctx.root.length)} characters long`);
}

/**
 * `secrets-private`: Windows only (M43 spec 04). The state folder and the config folder, each read
 * with everything below it (`isOwnerOnly`, one `icacls /T` each), and the owner of each folder and
 * secret file (one PowerShell `Get-Acl`, which `icacls` cannot answer). Three answers:
 *
 *   - a VERIFIED grant to an account outside the allowlist, or a foreign owner: `error`, the
 *     severity a `config.toml` secret dropped for a loose mode gets on POSIX (`config-file`);
 *   - a folder that could not be checked (no access list, a network share, a tool that failed):
 *     `warn`, "cannot confirm", never silent and never ok;
 *   - private: ok.
 *
 * `doctor` changes nothing (the contract at the top of this file). The bridge repairs Collie's own
 * folders at start, so "restart Collie" is the first fix there; the `icacls` line is the same repair
 * by hand, and the only fix for a folder Collie does not own.
 */
export function secretsPrivate(deps: Pick<DoctorDeps, "ctx" | "host" | "ownerOnly">): Finding {
  const check = "secrets-private";
  const { path } = deps.host;
  const roots = PRIVATE_ROOTS.map((root) => ({ root, dir: root.id === "state" ? deps.ctx.stateDir : deps.ctx.configDir })).filter(
    (r) => deps.ownerOnly.stat(r.dir) !== null,
  );
  if (roots.length === 0) {
    return skipped(check, "there is no Collie state or config folder yet", "`collie start` creates the state folder private");
  }
  const owned = roots.flatMap(({ root, dir }) => [dir, ...root.secrets.map((n) => path.join(dir, n))]).filter(
    (p) => deps.ownerOnly.stat(p) !== null,
  );
  const owners = foreignOwners(owned, deps.ownerOnly);
  const user = currentUserSid(deps.ownerOnly.acl);
  const problems: { detail: string; remedy: string }[] = [];
  const unconfirmed: string[] = [];
  for (const { root, dir } of roots) {
    const verdict = isOwnerOnly(dir, deps.host, deps.ownerOnly);
    const strangeOwners = owned.filter((p) => (p === dir || path.dirname(p) === dir) && owners.has(p));
    if (verdict.state === "not-checked" && strangeOwners.length === 0) {
      unconfirmed.push(`${root.label}: ${verdict.reason}\n${dir}`);
      continue;
    }
    const leaks = verdict.state === "loose" ? verdict.leaks : [];
    const own = leaks.filter((l) => l.path === dir);
    const inside = leaks.filter((l) => l.path !== dir);
    const ownCollie = scopeOf(dir, false, deps.host, deps.ownerOnly).allowed;
    const restart = ownCollie ? "restart Collie, or run: " : "run: ";
    if (own.length > 0 && user !== null) {
      problems.push({
        detail: `${root.label} can be read by other accounts (${whoCanRead(own)}).\n${dir}`,
        remedy: `Fix: ${restart}${privateCommand(dir, user, true, own)}`,
      });
    } else if (inside.length > 0) {
      const files = [...new Set(inside.map((l) => l.path))];
      const secret = files.every((f) => root.secrets.includes(path.basename(f)));
      problems.push({
        detail: `${root.label} holds files other accounts can read (${whoCanRead(inside)}): ${files.slice(0, 3).map((f) => path.relative(dir, f)).join(", ")}.\n${dir}`,
        remedy: `Fix: ${secret && ownCollie ? "restart Collie, or run: " : "run: "}icacls "${files[0]!}" /reset`,
      });
    }
    for (const p of strangeOwners) {
      const sid = owners.get(p)!;
      problems.push({
        detail: `${p === dir ? root.label : path.basename(p)} is owned by ${sidName(sid)} [${sid}], who can always change its permissions.\n${p}`,
        remedy: user === null ? "Fix: take ownership as your account" : `Fix: in an Administrator PowerShell, icacls "${p}" /setowner "*${user}"`,
      });
    }
  }
  if (problems.length > 0) {
    return bad(check, problems.map((p) => p.detail).join("\n"), problems.map((p) => p.remedy).join("; "));
  }
  if (unconfirmed.length > 0) {
    return warn(
      check,
      `cannot confirm who can read ${unconfirmed.join("\n")}`,
      "keep the state and config folders on an NTFS drive on this PC, and run `collie doctor` as the account that runs Collie",
    );
  }
  return ok(check, `${roots.map((r) => r.root.label).join(" and ")} are private to your account, SYSTEM and Administrators`);
}

/**
 * `windows-task`: the Task Scheduler task this install registers, read back. The failure it exists
 * for is silent: a task that still runs `contrib\windows\collie-ctl.ps1` after an update deleted that
 * file keeps the old loop alive until the next logon, and then starts nothing at all.
 */
export function windowsTask(deps: Pick<DoctorDeps, "ctx" | "exec" | "host" | "link">): Finding {
  const check = "windows-task";
  const name = scheduledTaskName(deps.ctx.instance);
  const lookup = queryTask(deps.exec, name, deps.host, TASK_QUERY_PATIENT_MS);
  // Not "no task is registered": the query did not answer, so Collie does not know (#762).
  if (lookup.kind === "unknown") {
    return skipped(check, `could not read the task ${name} (${lookup.why})`, `run \`collie doctor\` again, or \`schtasks /query /tn ${name}\` from a terminal`);
  }
  if (lookup.kind === "absent") return skipped(check, `no task ${name} is registered`, "`collie start` registers it");
  const query = lookup.task;
  switch (taskOwner(query, deps.ctx.root, deps.host)) {
    case "legacy":
      return warn(check, `Task ${name} still runs the old script (contrib\\windows\\collie-ctl.ps1)`, "Run: collie restart");
    case "foreign":
      return warn(
        check,
        `Task ${name} runs ${query.program}, another Collie install; one Collie per Windows machine`,
        "run `collie uninstall` from that install, then `collie start` here",
      );
    case "collie": {
      // A binary install's task must run the binary `current` points at, or a restart after an update
      // relaunches the version the task was registered from. `start` registers it there (M43 spec
      // 06), so this reads ok for a task this release wrote and warns for one an older build wrote.
      const published = publishedBinary(deps.ctx.root, deps.link, deps.host);
      if (windowsPathKey(query.program) !== windowsPathKey(published)) {
        return warn(
          check,
          `Task ${name} runs ${query.program}, not ${published}; after an update moves \`current\`, it keeps relaunching the old version`,
          "run `collie start` once: it registers the task on `current`",
        );
      }
      return ok(check, `Task ${name} runs ${query.program} (${query.state})`);
    }
  }
}

// ── The agent's own hooks, and the beacons they write (M11/05) ───────────────
//
// BOTH ARE READS, and both read the SAME CODE the verbs do: `claudeSettingsTargets` finds the files,
// `markedCommandsByEvent` says which entries are ours, `markerVersionOf` dates them, `hookBinaryOf`
// says what one runs and `resolveHookCommand` says what an install would write. A second probe here
// would be a second definition of "installed", and the drift would show up as a capability declared
// over beacons nobody writes.
//
// WHAT A MISSING INSTALL COSTS DEPENDS ON THE MULTIPLEXER, so this check ASKS THE ADAPTER rather
// than assuming. `agentDetection` is a declared mux capability (`bridge/mux/capabilities.ts`), and it
// is the whole question:
//
//  • Declared (Herdr), the multiplexer names the agent and its status from its own wire. The emitter
//    is optional there (it adds the hook edges of M56 spec 11), and a red line here would exit this
//    verb non-zero on a perfectly healthy machine. An operator who learns to ignore one red line ignores the next. `ok`.
//  • Absent (tmux, zellij) — the emitter is the ONLY thing that can give that adapter sight
//    (`beaconMatcher`, M11/03). Without it every pane reads as a shell: no agent list, no "needs
//    you", no notification. That is not a degraded Collie, it is the feature missing. `error`.
//
// The name is never read here. A fourth multiplexer inherits the right tier from its own declaration.

/** What one settings file carries: the commands we own, and where they were found. */
interface InstalledEntry {
  readonly target: HookTarget;
  readonly command: string;
}

/** Every entry Collie owns, across every settings file this host has. */
function installedEntries(deps: DoctorDeps): InstalledEntry[] {
  const found: InstalledEntry[] = [];
  for (const target of claudeSettingsTargets(deps.ctx)) {
    const text = deps.files.read(target.path);
    if (text === null || text.trim() === "") continue;
    let document;
    try {
      document = JSON.parse(text);
    } catch {
      // A file we cannot read is one `hooks install` refuses to merge into, so nothing of ours is in
      // it. `hooks status` says the same thing in its own words; neither of them repairs it.
      continue;
    }
    for (const command of markedCommandsByEvent(document)) {
      if (command !== null) found.push({ target, command });
    }
  }
  return found;
}

/**
 * `statusline-claude`: does Claude Code tell Collie the context window's size? Only a wrapped
 * statusLine does (.adr/0115, amended 2026-11-13), and without it the phone shows the context as a
 * token count, not a percent. `collie update` writes no settings, so an install from before the wrap
 * became the default keeps a plain statusLine until `hooks install claude` runs again: this row names
 * it, as a hint, never an error. No row where the beacon hooks are not installed (`beacon-hooks-claude`
 * speaks for that).
 */
export function statusLineWrap(deps: Pick<DoctorDeps, "ctx" | "files" | "host">, hooksInstalled: boolean): Finding[] {
  if (!hooksInstalled) return [];
  const check = "statusline-claude";
  if (deps.host.platform === "win32") return [ok(check, "not wrapped on Windows, so the phone shows the context as a token count")];
  const plain: string[] = [];
  let wrapped = 0;
  for (const target of claudeSettingsTargets(deps.ctx)) {
    const text = deps.files.read(target.path);
    if (text === null || text.trim() === "") continue;
    // A file that does not parse is `hooks install`'s refusal to speak of, not this row's.
    const document = asJsonObject(parseJson(text));
    if (document === undefined) continue;
    const state = statusLineState(document).kind;
    if (state === "plain") plain.push(target.path);
    if (state === "wrapped") wrapped += 1;
  }
  if (plain.length > 0) {
    return [
      warn(
        check,
        `your statusLine in ${plain.join(", ")} is not wrapped, so Claude Code does not tell Collie the context window's size and the phone shows the context as a token count, not a percent`,
        "`collie hooks install claude` wraps it; your command still prints exactly as before. To undo it: `collie hooks install claude --no-statusline`",
      ),
    ];
  }
  if (wrapped > 0) return [ok(check, "wrapped: the phone shows the context in percent of the window Claude Code states")];
  return [ok(check, "no statusLine configured, and Collie adds none (one would hide Claude Code's footer hints), so the phone shows the context as a token count")];
}

/**
 * `ask-reminder-claude` (.adr/0178): does each settings file that carries our hooks also carry the reminder of
 * open asks on `UserPromptSubmit` and `SessionStart`, and no longer the check at the end of a turn of an
 * older install? Without the reminder an agent is never shown its open asks again, and the phone marks them
 * "Not checked". A hint, never an error, and no row where the beacon hooks are not installed
 * (`beacon-hooks-claude` speaks for that).
 */
export function askReminderHook(deps: Pick<DoctorDeps, "files">, entries: readonly { readonly target: HookTarget }[]): Finding[] {
  if (entries.length === 0) return [];
  const check = "ask-reminder-claude";
  const paths = [...new Set(entries.map((entry) => entry.target.path))];
  const documents = paths.map((path) => {
    const text = deps.files.read(path);
    return { path, document: text === null ? null : (parseJson(text) ?? null) };
  });
  const missing = documents.filter((row) => !asksInstalledIn(row.document)).map((row) => row.path);
  if (missing.length > 0) {
    return [
      warn(
        check,
        `${missing.join(", ")} has no reminder of open asks, so an agent there is never shown its open asks again`,
        "`collie hooks install claude` adds it beside the emitter and leaves every other hook alone; running Claudes must be relaunched",
      ),
    ];
  }
  const old = documents.filter((row) => oldCheckLeftIn(row.document)).map((row) => row.path);
  if (old.length > 0) {
    return [warn(check, `${old.join(", ")} still has the check at the end of a turn, which costs a model step each turn`, "`collie hooks install claude` removes it and leaves every other hook alone; running Claudes must be relaunched")];
  }
  return [ok(check, "installed: an agent with open asks gets them next to each prompt and after a compaction; with none it prints nothing")];
}

/**
 * `beacon-hooks-claude` — is the emitter registered in the agent's own settings, is it current, and
 * does the command it runs still exist?
 *
 * The third question is the one this check is really for. A hook pinned to a checkout that has since
 * moved is still valid JSON, still carries our marker, and simply never runs: every pane goes on
 * reading as a shell and nothing anywhere says why.
 *
 * `muxReportsAgents` is the configured adapter's own `agentDetection` declaration, and it sets the
 * tier of a missing install — see the section header.
 */
function beaconHooks(
  deps: DoctorDeps,
  entries: readonly InstalledEntry[],
  muxReportsAgents: boolean,
  hooksGiveSessions: boolean,
): Finding {
  const check = "beacon-hooks-claude";
  const would = resolveHookCommand(deps.ctx, deps.link);
  const name = muxSettings(deps).name;
  const install =
    `\`collie hooks install claude\` (writes ${String(BEACON_HOOKS.length)} marked entries into` +
    " ${CLAUDE_CONFIG_DIR:-~/.claude}/settings.json; running Claudes must be relaunched)";
  if (entries.length === 0) {
    // The multiplexer names agents, and only a hook can add the session id that gives a pane History.
    if (muxReportsAgents && hooksGiveSessions) {
      return skipped(
        check,
        `${name} names each agent itself; the hooks add a Claude pane's session, which is what gives it History. Hooks installed: no`,
        install,
      );
    }
    return muxReportsAgents
      ? ok(check, `not needed — ${name} reports agents itself; hooks installed: no`)
      : bad(
          check,
          `no settings file here carries the beacon emitter, and ${name} cannot name an agent on its` +
            ' own — so every pane reads as a shell, "needs you" never lights and no notification can' +
            ` fire (an install would pin \`${would.binary}\`)`,
          install,
        );
  }

  // The path first: an entry that points at nothing never runs, so its version is beside the point.
  const dangling = entries.filter((entry) => {
    const binary = hookBinaryOf(entry.command);
    return binary !== null && !deps.files.exists(binary);
  });
  if (dangling.length > 0) {
    const binaries = [...new Set(dangling.map((entry) => hookBinaryOf(entry.command)))];
    return warn(
      check,
      `${dangling.length} installed entr${dangling.length === 1 ? "y" : "ies"} run \`${binaries.join(", ")}\`,` +
        " which is not there any more — the checkout moved, so the hook fires and does nothing",
      "`collie link` here (ADR 0021: the published name is a symlink, so it survives a move), then" +
        " `collie hooks install claude` to re-pin the entries",
    );
  }

  const versions = [...new Set(entries.map((entry) => markerVersionOf(entry.command)))];
  const stale = versions.filter((version) => version !== HOOK_MARKER_VERSION);
  if (stale.length > 0) {
    return warn(
      check,
      `installed at v${stale.join("/")}, and this build writes v${String(HOOK_MARKER_VERSION)} — the` +
        " entry is ours and out of date",
      "`collie hooks install claude` — it replaces our own entry in place and leaves every other hook alone",
    );
  }

  // Partial, exactly as `hooks status` reports it: some events registered and some not.
  const expected = BEACON_HOOKS.length;
  const perFile = new Map<string, number>();
  for (const entry of entries) perFile.set(entry.target.path, (perFile.get(entry.target.path) ?? 0) + 1);
  const partial = [...perFile].filter(([, count]) => count < expected);
  if (partial.length > 0) {
    return warn(
      check,
      `a settings file carries only some of the ${String(expected)} registrations` +
        ` (${partial.map(([path, count]) => `${path}: ${String(count)}/${String(expected)}`).join("; ")})`,
      "`collie hooks install claude` to complete it",
    );
  }
  // Installed under a multiplexer that names its own agents is still `ok`. That multiplexer does not
  // need the hooks to name an agent, so the line says what they still give: the hook edges of the
  // input surface (M56 spec 11).
  const spare = !muxReportsAgents
    ? ""
    : hooksGiveSessions
      ? `; ${name} names agents itself, so they give hook edges and each Claude pane's session (its History)`
      : `; ${name} names agents itself and does not need them for that, so they give hook edges only`;
  // The permission hold (M56 spec 12): which files hold permissions for the phone, if any.
  const holdEvent = loadProfiles().get("claude")?.hold?.event;
  const holding = holdEvent === undefined ? 0 : [...perFile.keys()].filter((path) => settingsHold(deps.files.read(path), holdEvent)).length;
  const holds = holding > 0 ? `; holds permissions in ${String(holding)}` : "";
  return ok(
    check,
    `v${String(HOOK_MARKER_VERSION)} in ${String(perFile.size)} settings file${perFile.size === 1 ? "" : "s"},` +
      ` running \`${hookBinaryOf(entries[0]?.command ?? "") ?? would.binary}\`${spare}${holds}`,
  );
}

/** Whether the native Codex hooks are in the file at all, current or not: an emitter is installed. */
function codexNativeInstalled(reading: NativeReading): boolean {
  const kind = reading.state.kind;
  return kind === "installed" || kind === "behind" || kind === "partial" || kind === "duplicate";
}

/**
 * `beacon-hooks-codex` — are Codex's own hooks (`collie hooks install codex --native`) in its
 * `hooks.json`, complete, and running a binary that is still there?
 *
 * The verdict is `readNativeState`'s, the one `hooks status` prints, so the two never disagree. A
 * missing install is tiered by the multiplexer, as `beacon-hooks-claude` tiers it: where only a hook
 * can name a Codex pane or its session (tmux, zellij, herdr-core) the row is skipped and names the
 * install; under Herdr, which names both itself, the hooks add edges only and the row is ok.
 */
function codexHooks(deps: DoctorDeps, reading: NativeReading, muxReportsAgents: boolean, hooksGiveSessions: boolean): Finding {
  const check = "beacon-hooks-codex";
  const { path, state } = reading;
  const name = muxSettings(deps).name;
  const install = `\`collie hooks install codex ${NATIVE_FLAG}\`, trust the hooks when Codex shows "Hooks need review", then start Codex as \`codex --no-daemon\``;
  const rerun = `\`collie hooks install codex ${NATIVE_FLAG}\``;
  switch (state.kind) {
    case "absent":
    case "not-installed":
      if (!muxReportsAgents || hooksGiveSessions) {
        const gives = muxReportsAgents ? "a Codex pane's session, which gives it Chat and History" : "a Codex pane and its session";
        return skipped(check, `${name} cannot name ${gives} on its own; Collie's native Codex hooks do. Hooks installed: no`, install);
      }
      return ok(check, `not needed — ${name} names Codex panes and their sessions itself; native hooks installed: no`);
    case "symlink":
      return warn(check, `${path} is a symlink, so the install will not write it`, `replace it with the real file, then ${rerun}`);
    case "unreadable":
      return warn(check, `${path} is there and cannot be read, so the install will not merge into it`, `give your user read access to it, then ${rerun}`);
    case "invalid":
      return warn(check, `${path} is not valid JSON, so Codex cannot read its hooks and the install will not merge into it`, `fix it or move it aside, then ${rerun}`);
    case "duplicate":
      return warn(check, `${path} has two Collie entries on ${state.event}`, `remove one by hand, then ${rerun}`);
    case "partial":
      return warn(check, `${path} carries only some of the native hooks; ${state.missing.join(", ")} missing`, `${rerun} to complete it`);
    case "behind":
    case "installed": {
      // The path first: a hook that points at nothing never runs, whatever its version.
      if (!deps.files.exists(state.binary)) {
        return warn(check, `the native hooks run \`${state.binary}\`, which is not there any more, so they fire and do nothing`, `\`collie link\` here, then ${rerun} to re-pin them`);
      }
      if (state.kind === "behind" && state.version !== NATIVE_MARKER_VERSION) {
        return warn(check, `installed at v${String(state.version)}, and this build writes v${String(NATIVE_MARKER_VERSION)}`, `${rerun} — it replaces only Collie's own entries`);
      }
      const daemon = hooksGiveSessions ? `; on ${name} start Codex as \`codex --no-daemon\`, or its hooks name no pane` : "";
      return ok(check, `installed in ${path}, running \`${state.binary}\`; Codex runs them once you trust them${daemon}`);
    }
  }
}

/**
 * `skill-walky-talky` — does any instruction file carry a walky talky skill older than this build's?
 *
 * Warn on stale, ok otherwise, as `hooksAreBehind` treats the hooks: a target with no skill is not
 * drift (the harness is not here, the sync is off, or the operator uninstalled it, ADR 0111). A refused
 * target is named, because install would not heal it, but it is not a warning either.
 *
 * An old block that an earlier build left in an instruction file (#770) is a copy behind this build:
 * sync cuts it. One that sync may not cut (damaged or doubled markers, a symlinked file) is a warning
 * of its own, because only the operator can take it out.
 */
function skillWalkyTalky(deps: DoctorDeps): Finding {
  const check = "skill-walky-talky";
  const report = skillReport({ ctx: deps.ctx, files: deps.files, fs: deps.link });
  const stuck = report.flatMap((r) => (r.legacy.kind === "refused" ? [r.legacy] : []));
  const stuckLine = stuck.length === 0 ? null : `an old WalkyTalky block Collie may not cut: ${stuck.map((l) => `${l.path} (${l.reason})`).join("; ")}`;
  const stale = report.filter((r) => r.state.kind === "stale" || r.legacy.kind === "block");
  const installed = report.filter((r) => r.state.kind === "installed");
  if (stale.length > 0) {
    // A stuck block does not hide a stale copy elsewhere: one row names both.
    const install = "`collie skill install all` — it replaces our own skill file and cuts an old block, and leaves every other line alone";
    return warn(
      check,
      `${String(stale.length)} installed copy behind this build (${stale.map((r) => r.file.target.harness).join(", ")}) — the agent reads old advice${stuckLine === null ? "" : `; ${stuckLine}`}`,
      stuckLine === null ? install : `${install}. ${BY_HAND}`,
    );
  }
  if (stuckLine !== null) return warn(check, stuckLine, BY_HAND);
  if (installed.length === 0) return ok(check, "not installed — `collie skill install all` teaches agents to message each other");
  const refused = report.filter((r) => r.state.kind === "refused").length;
  const left = refused > 0 ? `; ${String(refused)} target${refused === 1 ? "" : "s"} refused, see \`collie skill status\`` : "";
  return ok(check, `current in ${installed.map((r) => r.file.target.harness).join(", ")}${left}`);
}

/** `local-door`: what `collie door status` says, as a row. */
function localDoor(deps: DoctorDeps): Finding[] {
  const check = "local-door";
  const switched = readDoorSwitch(deps.ctx.stateDir);
  const state = readDoorState(deps.ctx.stateDir);
  if (state === null && !existsSync(doorSwitchPath(deps.ctx.stateDir))) return [];
  let bridgeAlive = false;
  if (state !== null) {
    try {
      process.kill(state.pid, 0);
      bridgeAlive = true;
    } catch (err) {
      bridgeAlive = err instanceof Error && "code" in err && err.code === "EPERM";
    }
  }
  const line = doorStatusLine({ locked: doorLocked(deps.ctx.env), switched, state, bridgeAlive });
  if (line.startsWith("on, but closed")) return [warn(check, line, "see the bridge log's `[door]` lines; `collie door on` tries again, `collie door off` turns it off")];
  return [ok(check, line)];
}

/**
 * `skill-old-morph` — the Morph skill an earlier build installed (review 9 R8). It tells an agent to obey a
 * prompt that starts `[morph `, a head this build never sends and refuses on every door. This build's
 * skill code no longer knows that skill, so it cannot remove it: one warning with the steps by hand. No
 * row when no copy is found, so a machine that never had Morph reads as before.
 */
function skillOldMorph(deps: DoctorDeps): Finding[] {
  const copies = oldMorphSkillCopies({ ctx: deps.ctx, files: deps.files });
  if (copies.length === 0) return [];
  const where = [...new Set(copies.map((copy) => copy.harness))].join(", ");
  return [
    warn(
      "skill-old-morph",
      `an earlier build installed the Morph skill (${where}); it tells agents to obey prompts that start \`[morph \`, which Collie no longer sends`,
      oldMorphSteps(copies).join("; "),
    ),
  ];
}

/**
 * `walky-refusals` — how many walky talky messages this machine refused, per reason (M62 hardening I).
 *
 * One row when `<stateDir>/walky/refusals.json` exists, none otherwise, so a host that never refused a
 * message reads as before. Never a warning: a refusal is the bridge doing its job. The row says which
 * limit agents keep hitting, which is the operator's question. The file holds no body and no sender.
 */
function walkyRefusals(deps: DoctorDeps): Finding[] {
  const raw = deps.files.read(refusalsPath(deps.ctx.stateDir));
  if (raw === null) return [];
  const held = readRefusals(raw);
  const total = Object.values(held.counts).reduce((sum, count) => sum + count, 0);
  if (total === 0) return [ok("walky-refusals", "none counted")];
  const since = held.since === null ? "" : ` since ${new Date(held.since).toISOString().slice(0, 10)}`;
  return [ok("walky-refusals", `${String(total)} refused${since}: ${refusalLine(held.counts)}`)];
}

/**
 * `telemetry` — whether this install sends its anonymous daily ping, and which switch decided it
 * (M86 spec 01). Info only: off is a choice. A pure read: it makes no ID and writes no file.
 *
 * THE RUNNING BRIDGE DECIDES, NOT THIS SHELL. A service reads its own `.env`, so `COLLIE_TELEMETRY` in
 * the shell that runs `collie doctor` says nothing about the bridge that would send. The bridge is asked
 * first, over the route the Settings card uses (`GET /api/telemetry`, the local read credential), and
 * the line says it is the bridge's answer. With no bridge answering, this verb evaluates the switches
 * from its own environment and config file and says that it did, and that the service reads its own
 * `.env`. A value of `COLLIE_TELEMETRY` that nobody knows is a warning of its own: it reads as off.
 */
export async function telemetryFindings(deps: Pick<DoctorDeps, "ctx" | "files" | "fetch">): Promise<Finding[]> {
  const asked = await readOwnSnapshot(deps, { path: "/api/telemetry", extraHeaders: identityHeader(deps) });
  const bridge = asked.kind === "body" ? bridgeTelemetryAnswer(asked.text) : null;
  const unknown = telemetrySwitchWarning(deps.ctx.env);
  const switchWarning =
    unknown === null
      ? []
      : [warn("telemetry-switch", unknown, "set COLLIE_TELEMETRY to 0 or 1, in the service .env for a service, then run `collie restart`")];
  if (bridge !== null) {
    return [ok("telemetry", `${bridge.on ? "on" : "off"}, decided by ${TELEMETRY_DECIDERS[bridge.decidedBy]} (as the running bridge sees it)`), ...switchWarning];
  }
  const { env, configLayer, root, stateDir } = deps.ctx;
  const setting = parseTelemetryRecord(deps.files.read(telemetryPath(stateDir))).setting;
  const state = telemetryState({
    env,
    origin: telemetryOrigin(env, configLayer),
    setting,
    version: collieVersionBare(root, (p) => deps.files.read(p)),
  });
  const own = `${state.on ? "on" : "off"}, decided by ${TELEMETRY_DECIDERS[state.decidedBy]}`;
  return [ok("telemetry", `${own} (as this shell sees it; the service reads its own .env)`), ...switchWarning];
}

/** The bridge's `GET /api/telemetry` body, or null when it is not that: an older bridge, or another answer. */
function bridgeTelemetryAnswer(text: string): { on: boolean; decidedBy: TelemetryDecider } | null {
  const doc = asJsonObject(parseJson(text));
  if (doc === undefined) return null;
  const on = asJsonBoolean(doc.on);
  const decidedBy = parseTelemetryDecider(asJsonString(doc.decidedBy));
  if (on === undefined || decidedBy === undefined) return null;
  return { on, decidedBy };
}

/**
 * `account-windows` — which harnesses show their account windows, and what each reads (ADR 0191):
 * Claude what Claude Code states to the wrapped statusLine, Codex its own session files. Neither reads
 * a login. Never a warning: off is a choice. A removed or unknown id in the setting is named.
 */
export function accountWindowsFinding(deps: Pick<DoctorDeps, "ctx">): Finding {
  const { env, home } = deps.ctx;
  const setting = parseAccountWindowsSetting(env["COLLIE_ACCOUNT_WINDOWS"]);
  return ok("account-windows", accountWindowsDoctorLine(setting, env, home));
}

/**
 * `beacons` — how many agents have identified themselves here, and how many of those are gone.
 *
 * An expired beacon is ORDINARY and never a warning: agents end. Its pane goes back to reading as a
 * shell the moment the agent's pid dies (M11/03), and the conversation it left behind stays readable
 * (M11/04). What this finding answers is the question `hooks status` cannot — whether anything has
 * actually been written since the emitter was installed.
 *
 * Nothing here removes a file. The sweep is a READ, on this path as on the bridge's.
 *
 * A platform with no start-time probe (`bridge/beacon/liveness.ts`: not Linux, macOS or Windows) never gets
 * a beacon, so with the emitter installed and none on disk the row says that rather than "not yet"
 * (M80 spec 11).
 */
async function beacons(deps: DoctorDeps, installed: boolean): Promise<Finding> {
  const readings = await readBeacons(deps.beacons);
  const live = readings.filter((reading) => reading.liveness === "live").length;
  const expired = readings.length - live;
  if (readings.length === 0 && installed && !hasStartTimeProbe(deps.host.platform)) {
    return skipped(
      "beacons",
      "no agent writes one on this platform, because Collie cannot read a process's start time here",
      "nothing to do here: only Linux, macOS and Windows have that probe",
    );
  }
  if (readings.length === 0) {
    return skipped(
      "beacons",
      installed
        ? "no agent has written one yet — the emitter is installed, and a beacon appears at an agent's first hook event"
        : "nothing writes one here, because the emitter is not installed",
      installed
        ? "start (or prompt) an agent in a pane and re-run `collie doctor`"
        : "`collie hooks install claude`",
    );
  }
  return ok(
    "beacons",
    `${String(live)} live, ${String(expired)} expired — an expired one's agent has ended, and its pane reads as a shell again`,
  );
}

// ── Crew checks ──────────────────────────────────────────────────────────────

/**
 * "Enrolled but INACTIVE" — a membership change that reached the store but not the running process.
 *
 * The comparison is `parseMarker` + `rosterDrift`, i.e. the two pure functions `crew status`'s
 * `reportDrift` prints from, so the two verbs cannot disagree about what drift is.
 */
export function storeDrift(deps: DoctorDeps, data: TrustStoreData, install: InstallKind): Finding {
  const marker = parseMarker(deps.files.read(crewRuntimePath(deps.ctx.stateDir)));
  if (marker === null) {
    return skipped(
      "store-drift",
      "no boot marker — no bridge has started here since this trust store existed, so there is no" +
        " running process for the store to be ahead of",
      "`collie start` here, then re-run `collie doctor`",
    );
  }
  const drift = rosterDrift(marker, data);
  if (drift === null) return ok("store-drift", "the running bridge holds this roster");
  const parts: string[] = [];
  if (drift.gained.length > 0) parts.push(`not yet active: ${drift.gained.join(", ")}`);
  if (drift.lost.length > 0) parts.push(`still wired for: ${drift.lost.join(", ")}`);
  if (drift.modeChanged !== null) parts.push(`a ${drift.modeChanged} on disk, a ${marker.mode} in memory`);
  const drifted = bad(
    "store-drift",
    `enrolled but INACTIVE — ${parts.join("; ")}`,
    "`collie restart` on THIS machine (nothing is lost meanwhile: the store is correct, the process is behind)",
  );
  // An update's restart is the cure everywhere but a packaged install, where `collie update` refuses
  // and no update will ever restart anything (ADR 0050), so only there does the drift hold it back.
  return install.kind === "packaged" ? blockingUpdate(drifted) : drifted;
}

/** A member that missed a rotation (§8.4), or one a rotation already dropped. */
function secretGeneration(data: TrustStoreData, members: readonly TrustedMember[]): Finding {
  const current = data.crew?.secretGeneration ?? 0;
  const behind = members
    .filter((m) => m.status === "enrolled" && m.secretGeneration !== current)
    .map((m) => `${m.memberId} (generation ${m.secretGeneration})`);
  const tombstones = members.filter((m) => m.status === "unenrolled").map((m) => m.memberId);
  if (behind.length === 0 && tombstones.length === 0) {
    return ok("secret-generation", `every member holds generation ${current}`);
  }
  const parts: string[] = [];
  if (behind.length > 0) parts.push(`behind generation ${current}: ${behind.join(", ")}`);
  if (tombstones.length > 0) parts.push(`unenrolled by a rotation they were offline for: ${tombstones.join(", ")}`);
  return warn(
    "secret-generation",
    parts.join("; "),
    "`collie crew rotate` on the lead — or, for one already unenrolled, `collie crew invite` here and" +
      " `collie join` there",
  );
}

/**
 * ` → \`collie crew set-address <member> <address>:8787\``, for a silent PEER row on a lead whose
 * stored address has no port and no scheme: the one repair that can be named exactly, because the
 * default port is what a member answers on unless it set `COLLIE_PORT`. Empty for everything else,
 * and for an address with any `:` in it, which may be an IPv6 literal that `:8787` would change.
 */
function portlessRepair(data: TrustStoreData, m: TrustedMember): string {
  if (data.lead !== null || m.role === "lead" || m.address === "" || m.address.includes(":")) return "";
  if (m.address.includes("/")) return "";
  return ` → \`collie crew set-address ${m.memberId} ${m.address}:${DEFAULT_PORT}\` (${DEFAULT_PORT} unless that machine set COLLIE_PORT)`;
}

/**
 * The link, not the machine: `member-reach` on a lead, `lead-reach` on a peer.
 *
 * **Both halves of {@link MemberReach}, because `hello` alone was a lie.** The verdict probe runs on
 * the patient budget and every real read runs on the strict clamped one, so a link whose handshake
 * outprices the poll answered the probe while the phone got nothing — and this check printed `✓` over
 * a crew that was 503ing every pane. A member that answers and then starves is now its own finding,
 * with its own remedy: the address is right, the budget is not.
 */
function reach(data: TrustStoreData, members: readonly TrustedMember[], reaches: Map<string, MemberReach>): Finding {
  const check = data.lead === null ? "member-reach" : "lead-reach";
  const enrolled = members.filter((m) => m.status === "enrolled");
  if (enrolled.length === 0) {
    return skipped(
      check,
      "no enrolled members to dial",
      "`collie crew invite` here, then `collie join` on the other machine",
    );
  }
  const silent: string[] = [];
  const starved: string[] = [];
  const served: number[] = [];
  for (const m of enrolled) {
    const answered = reaches.get(m.memberId);
    if (answered === undefined) {
      silent.push(`${m.memberId} — not dialled`);
      continue;
    }
    if (!answered.hello.ok) {
      silent.push(`${m.memberId} at ${m.address} — ${failureLine(answered.hello)}${portlessRepair(data, m)}`);
      continue;
    }
    // F21: on a peer the one enrolled member is the LEAD, and a peer asks its lead for no snapshot —
    // `/crew/v1/snapshot` is not on the closed peer → lead route set (`bridge/crew/router.ts`, RFC
    // §8.6), so the question has no answer but a refusal. `hello` is the whole verdict for that row.
    if (m.role === "lead") continue;
    if (answered.data === null || !answered.data.ok) {
      const why = answered.data === null ? "no data request was sent" : failureLine(answered.data);
      starved.push(`${m.memberId} at ${m.address} — ${why}`);
      continue;
    }
    served.push(answered.dataMs ?? 0);
  }
  if (silent.length > 0) {
    const note = starved.length === 0 ? "" : `; answered but served no data: ${starved.join("; ")}`;
    return bad(
      check,
      `${silent.length} of ${enrolled.length} did not answer: ${silent.join("; ")}${note}`,
      // On a lead every row is a PEER, and `set-address` refuses an address a crew link cannot dial
      // where `reconnect` takes anything (a portless one included). A peer's one row is its lead, and
      // `set-address` is the lead's verb, so there `reconnect` stays.
      (data.lead === null
        ? "`collie crew set-address <member> <host:port>` if the address is wrong or moved"
        : "`collie reconnect <address>` if the address moved") + "; otherwise `collie restart` on that machine",
    );
  }
  if (starved.length > 0) {
    return bad(
      check,
      `${enrolled.length} of ${enrolled.length} answered \`hello\`, but ${starved.length} served no data:` +
        ` ${starved.join("; ")} — the machines are there; their data misses the per-poll budget`,
      "raise BOTH `COLLIE_CREW_TIMEOUT_MS` and `COLLIE_POLL_MS` here (the first is clamped to 0.8 of the" +
        " second), then `collie restart`",
    );
  }
  // `lead-reach` sends no data request (above), so there is no timing to report and claiming one
  // would be an invention. The two checks say what each of them actually asked.
  if (served.length === 0) {
    return ok(check, `${enrolled.length} of ${enrolled.length} answered \`hello\` (a peer asks its lead nothing else, §8.6)`);
  }
  const slowest = Math.max(...served);
  return ok(check, `${enrolled.length} of ${enrolled.length} answered and served a snapshot (slowest ${slowest}ms)`);
}

/**
 * Build skew across the crew (§7.1). Skew **refuses nothing on the wire**, so it must not fail this
 * verb's exit either — it is a `warn` naming both versions and the remedy. A member that answers
 * without the field is pre-{@link VERSION_REPORTED_SINCE} and renders as such: informational, never an
 * error and never a reason to skip the whole check.
 */
function memberVersions(
  deps: DoctorDeps,
  members: readonly TrustedMember[],
  probes: Map<string, PeerOutcome<HelloResult>>,
): Finding {
  const answered = members
    .map((m) => ({ id: m.memberId, outcome: probes.get(m.memberId) }))
    .filter((e): e is { id: string; outcome: PeerOutcome<HelloResult> & { ok: true } } => e.outcome?.ok === true);
  if (answered.length === 0) {
    return skipped(
      "member-versions",
      "no member answered, so no version can be compared",
      "fix the link first (`collie crew status`), then re-run `collie doctor`",
    );
  }
  const ours = collieVersionBare(deps.ctx.root, (p) => deps.files.read(p));
  const unreported = answered.filter((e) => e.outcome.value.version === null).map((e) => e.id);
  const note =
    unreported.length === 0 ? "" : `; pre-${VERSION_REPORTED_SINCE} (not reported): ${unreported.join(", ")}`;
  if (ours === "unknown") {
    // This checkout has neither a build stamp nor a manifest version, so there is no older machine to
    // name — reporting a skew whose other half we cannot state would be noise.
    return skipped(
      "member-versions",
      `this checkout reports no version of its own, so nothing can be compared against it${note}`,
      "`collie build` here to stamp one",
    );
  }
  const behind = answered.filter(
    (e) => e.outcome.value.version !== null && !sameBuild(e.outcome.value.version, ours),
  );
  const skewed = behind.map((e) => `${e.id} runs ${e.outcome.value.version}`);
  if (skewed.length === 0) return ok("member-versions", `every member that reported one runs ${ours}${note}`);
  // The remedy is a command, with the members already in it — a lead levels its peers over ssh
  // (ADR 0016), and the only other way is `collie update` on each of those machines by hand.
  return warn(
    "member-versions",
    `this machine runs ${ours}; ${skewed.join(", ")} — build skew refuses nothing (§7.1), the link keeps` +
      ` working${note}`,
    `\`collie crew update ${behind.map((e) => e.id).join(" ")}\` here, or \`collie update\` on each`,
  );
}

/**
 * The Surface reader version each answering member sent on its `hello` (M56 spec 09), one quiet row.
 * A member that sent none is an older build: the lead refuses a text reply to it, because that build
 * types blind, and this row names it so the refusal has a reason on screen. No row when nobody answered.
 * Never a warning: an older member is a fact about its build, and the keys still work.
 */
function memberSurface(
  members: readonly TrustedMember[],
  probes: Map<string, PeerOutcome<HelloResult>>,
): Finding[] {
  const parts: string[] = [];
  for (const member of members) {
    const outcome = probes.get(member.memberId);
    if (outcome?.ok !== true) continue;
    const version = outcome.value.surfaceVersion;
    parts.push(`${member.memberId} ${version === undefined ? "none (older build)" : `reader ${String(version)}`}`);
  }
  if (parts.length === 0) return [];
  return [ok("member-surface", `Surface reader version: ${parts.join(", ")}`)];
}

// ── Production wiring ────────────────────────────────────────────────────────

/**
 * The real seams, built from the lifecycle set. Deliberately assembled here rather than reusing
 * `crewDeps`: what `doctor` cannot reach, it cannot be made to call by a later edit.
 */
export function doctorDeps(base: {
  ctx: CliContext;
  io: Io;
  exec: Exec;
  files: Files;
  ui?: Ui | null;
  columns?: number;
  host?: Host;
}): DoctorDeps {
  return {
    host: HOST,
    ...base,
    link: realLinkFs,
    store: new TrustStore(base.ctx.stateDir),
    ops: new CrewOpsStore(base.ctx.stateDir),
    fetch: (url, init) => fetch(url, init),
    // The bridge's own reader, seams and all (`bridge/beacon-io.ts`), so `doctor` counts what the
    // running bridge counts. Both of its seams are reads; neither can create the directory.
    beacons: beaconReader(base.ctx.stateDir),
    now: () => Date.now(),
    ownerOnly: realOwnerOnlyDeps,
    folder: process.cwd(),
    harnesses: harnessReader(base.ctx.env),
  };
}
