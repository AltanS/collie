import { appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { Command as Program, CommanderError } from "commander";

import { runBeaconEmit } from "./beacon.ts";
import { cmdBeaconStatusline } from "./statusline.ts";
import { runBeaconHold } from "./hold.ts";
import { CODEX_NOTIFY_HARNESS, runCodexNotify } from "./codex-notify.ts";
import { runCodexHook } from "./codex-hook.ts";
import { asksDeps } from "./hook-asks.ts";
import { beaconDeps, codexHookDeps, HOOK_CONTEXT, holdDeps, statusLineDeps } from "./hook-verbs.ts";
import { cmdBuild } from "./build.ts";
import {
  cmdConfig,
  cmdConfigCheck,
  cmdConfigInit,
  cmdConfigShow,
  configDeps,
  CONFIG_SUBCOMMANDS,
  type ConfigDeps,
} from "./config.ts";
import { collieVersion, folderOnDisk, listInstancesOnDisk, loadContext, markFlagLane, flagTaken, resolveHome, type CliContext, type InstanceFolder } from "./context.ts";
import {
  cmdHooks,
  cmdHooksInstall,
  cmdHooksStatus,
  cmdHooksUninstall,
  type HooksDeps,
  HOOKS_SUBCOMMANDS,
} from "./hooks.ts";
import { lifecycleDeps, updateDeps } from "./deps.ts";
import { cmdDoctor, doctorDeps } from "./doctor.ts";
import { cmdConsole, type ConsoleDeps, CONSOLE_USAGE, realConsoleReader } from "./console.ts";
import { commandsModel, pickList } from "./console-model.ts";
import { cmdDoor, DOOR_USAGE } from "./door.ts";
import { chooseDoctorInstanceHere } from "./doctor-instance.ts";
import { cmdDocs, cmdSkill } from "./docs.ts";
import {
  cmdSkillInstall,
  cmdSkillPrint,
  cmdSkillStatus,
  cmdSkillSync,
  cmdSkillUninstall,
  cmdSkillVerb,
  type SkillDeps,
  skillFollowsSwitch,
} from "./skill-install.ts";
import { asksForHelp, EXIT, type Io, realIo } from "./io.ts";
import {
  cmdExecBridge,
  cmdLogs,
  cmdStart,
  cmdStatus,
  cmdStop,
  cmdUninstall,
  cmdRestart,
  cmdUrl,
  type LifecycleDeps,
} from "./lifecycle.ts";
import { cmdLink, cmdUnlink, type LinkDeps, realLinkFs } from "./link.ts";
import { HARNESS_SUBCOMMANDS, bareLinkRefusal, cmdHarnessLink, cmdHarnessStatus, cmdHarnessSync, cmdHarnessUnlink, harnessUsage, installWordAny, isLinkHarness, type HarnessLinkDeps } from "./harness-link.ts";
import { cmdTrickDev } from "./trick-dev.ts";
import { cmdTrickGuide } from "./trick-guide.ts";
import { cmdTrickPropose } from "./trick-propose.ts";
import { cmdTrickAdd, cmdTrickRemove, cmdTrickUpdate } from "./trick-add.ts";
import { cmdTrick, cmdTrickAuto, cmdTrickCheck, cmdTrickHelper, cmdTrickInit, cmdTrickList, cmdTrickSkill, cmdTrickSwitch, TRICK_SUBCOMMANDS, type TrickDeps } from "./trick.ts";
import { cmdMuxProbe } from "./mux-probe.ts";
import {
  cmdJoin,
  cmdLeave,
  cmdCrew,
  cmdCrewApprovePromote,
  cmdCrewInvite,
  cmdCrewRemove,
  cmdCrewRename,
  cmdCrewRotate,
  cmdCrewSetAddress,
  cmdCrewStatus,
  cmdPromote,
  cmdReconnect,
  crewAudit,
  crewDeps,
  CREW_SUBCOMMANDS,
} from "./crew.ts";
import {
  cmdDevices,
  cmdDevicesClearExpiry,
  cmdDevicesList,
  cmdDevicesRevoke,
  cmdDevicesSetExpiry,
  cmdPair,
  DEVICES_SUBCOMMANDS,
  type PairingDeps,
} from "./pairing.ts";
import {
  cmdPush,
  cmdPushForget,
  cmdPushList,
  cmdPushTest,
  type PushDeps,
  PUSH_SUBCOMMANDS,
} from "./push.ts";
import { cmdPushKeys } from "./push-keys.ts";
import { cmdQr } from "./qr.ts";
import { loadUi, type RenderInputs, renderInputs, takePlainFlag, terminalColumns, type Ui, wantsRich } from "./render.ts";
import { cmdCrewDeputy } from "./crew-deputy.ts";
import { cmdCrewUpdate } from "./crew-update.ts";
import { cmdCrewAdd, crewAddDeps, type CrewAddDeps } from "./remote.ts";
import { gatherCensus } from "./census.ts";
import { cmdServe, cmdServeStatus, cmdServeVerb, cmdUnserve, SERVE_SUBCOMMANDS } from "./serve.ts";
import {
  cmdStt,
  cmdSttOff,
  cmdSttSetup,
  cmdSttStatus,
  cmdSttTest,
  STT_SUBCOMMANDS,
  type SttDeps,
} from "./stt.ts";
import { cmdSttWhistle } from "./stt-whistle.ts";
import { cmdMux, cmdMuxList, MUX_SUBCOMMANDS, type MuxListDeps } from "./mux-list.ts";
import { cmdSessions, SESSIONS_VERB, type SessionsDeps } from "./sessions.ts";
import { cmdDurable, cmdDurableAttach, cmdDurableDetach, cmdDurableList, DURABLE_SUBCOMMANDS, type DurableAttachDeps } from "./durable-attach.ts";
import { contextExec, realExec, realFiles } from "./sys.ts";
import { HOST } from "../bridge/host.ts";
import { cmdSupervise, realSuperviseDeps } from "./task-scheduler.ts";
import { cmdApplyUpdate, cmdUpdate, recordUnloadedRun, type UpdateDeps, wantsRunId } from "./update.ts";
import { unloadedConfigReport } from "../bridge/update-action.ts";
import { pidIsAlive } from "../bridge/update-run.ts";
import { cmdToken, TOKEN_SUBCOMMANDS, TOKEN_USAGE, type TokenDeps } from "./token.ts";
import {
  askPaneKind,
  askPanePlace,
  askSocket,
  cmdWalky,
  cmdWalkyCancel,
  cmdWalkyInbox,
  cmdWalkyOff,
  cmdWalkyOn,
  cmdWalkyReply,
  cmdWalkySend,
  cmdWalkyStatus,
  cmdWalkyWho,
  paneNotProvenShell,
  type PanePlace,
  WALKY_SUBCOMMANDS,
  type WalkyDeps,
} from "./walky.ts";
import { apiHelp, cmdApi } from "./api.ts";
import { cmdMcp, MCP_USAGE } from "./mcp.ts";
import { ASK_HELP, cmdAskCancel, cmdAskStatus, cmdWalkyAsk, cmdWalkyAsks, namesAnAsk } from "./ask.ts";
import { runBeaconAsks } from "./beacon-asks.ts";
import { ASKS_SUBCOMMANDS, ASKS_WHAT, cmdAsks, cmdHillClear, cmdHillOn, cmdHillState, cmdHillSwitch, cmdOldHill, type HillDeps } from "./hill.ts";
import { cmdTrickView, viewTopLines, type ViewDeps } from "./trick-view.ts";
import { cmdTricks, cmdTricksOn, cmdTricksStatus, cmdTricksSwitch, TRICKS_SUBCOMMANDS } from "./tricks-switch.ts";
import { cmdUpdateCheck, updateCheckDeps, wantsCheck } from "./update-check.ts";
import { cmdTheme, cmdThemeCheck, realThemeFiles, THEME_SUBCOMMANDS } from "./theme-check.ts";
import { cmdThemeSkill } from "./theme-skill.ts";

// The `collie` binary's dispatch: argv in, exit code out. This module owns ONLY the dispatch —
// every verb's behaviour lives in its own module under `cli/`, taking the resolved context as an
// argument.
//
// It is reached through a dynamic `import()` from `cli/main.ts`, which is what keeps commander off
// the path a bare checkout takes to `build` — see that file's header. `build` and `_apply-update`
// are therefore dispatched BEFORE this module loads; they stay in {@link COMMANDS} because the
// table is the single declaration of the verb list, and `cli/main.test.ts` pins the two together.
//
// ── COMMANDER PARSES; THE TABLE STILL DECLARES ───────────────────────────────
// `commander` owns argv → verb, the subcommand tree and the usage errors. It does NOT own the verb
// list: {@link COMMANDS} is still the single declaration, in the order the usage line prints, and
// the program is built from it. That keeps two things true that a hand-written `program.command(…)`
// wall would quietly break — the usage line can't drift from the table, and a verb can't be added
// without a summary.
//
// Everything about the grammar is byte-for-byte what the hand-rolled dispatcher did, because the
// spellings are a contract: a README recipe, muscle memory from `collie-ctl.sh <verb>`, and a
// <0.8.0 Herdr install's cached action set (ADR 0006) all land on this table. So commander is
// configured to never exit the process itself (`exitOverride`), never write to the real streams
// (`configureOutput` → the {@link Io} seam), and never print its own help text (`configureHelp`) —
// the exit-code families of `cli/io.ts` and the help layout below are what callers already parse.

export { EXIT, realIo, type Io };

/**
 * One invocation's presentation decision, resolved once in {@link run} and handed to every verb.
 *
 * `rich` is the answer to "did this land on a terminal a TTY view is worth drawing on?" — see
 * `cli/render.ts` for why it is decided here rather than at each point of output.
 */
export interface Session {
  readonly io: Io;
  /**
   * The terminal renderer, or `null`. Lazy and memoised, and called ONLY by the three verbs that
   * have a surface — resolving it is what pulls react, ink and yoga into the process, and a piped
   * or plain `collie url` must not pay for a UI it will never draw.
   */
  ui(): Promise<Ui | null>;
  /**
   * The inputs `rich` was decided from (`renderInputs`): stdout a terminal, CI, `--plain`. Read by
   * `collie console`'s gate, which needs each one on its own. Absent reads as no terminal.
   */
  readonly rendering?: RenderInputs;
}

/**
 * Who owns `--instance` after the verb word (ADR 0194). Before the verb word it is always the lane flag.
 * - `lane`: the row takes the early flag, the lane of the run, up to the first `--`.
 * - `own`: the row reads `--instance` itself: as the lane, by the same rules (`doctor`, `door`, `api`,
 *   `mcp`), or with another meaning it had in 1.31.0 (`crew add`'s member, `config init`'s bare switch,
 *   the short marker of `_exec-bridge` and `_supervise`).
 * - `words`: the words are a person's or an agent's text, a command line, or arguments passed on;
 *   nothing after the verb word is read.
 */
export type InstanceFlagRole = "lane" | "own" | "words";

export interface Command {
  readonly name: string;
  readonly summary: string;
  /** Internal verbs are dispatchable but stay out of the usage line, as in the shell. */
  readonly internal?: boolean;
  /**
   * A verb that owns a subcommand tree declares it here, and commander builds real child commands
   * from it. The parent's own `run` stays the fallback — it is what answers a bare `collie crew`
   * and an unknown subcommand, with the usage block those two have always printed.
   */
  readonly subcommands?: readonly Subcommand[];
  /**
   * Who owns `--instance` after the verb word ({@link InstanceFlagRole}). For a verb with subcommands
   * this is the bare verb's and an unknown sub-verb's; each row carries its own.
   */
  readonly instanceFlag: InstanceFlagRole;
  /** The lines `collie <verb> --help` prints in place of the one-line summary, for a verb with two meanings (`link`). */
  readonly usage?: () => readonly string[];
  run(args: readonly string[], session: Session): number | Promise<number>;
}

export interface Subcommand {
  readonly name: string;
  readonly summary: string;
  /**
   * The lines `collie <verb> <sub> --help` prints in place of the one-line summary, for a sub-verb whose
   * usage carries rules a caller must read first (`hill post`, M96). Absent: the summary, as before.
   */
  readonly usage?: () => readonly string[];
  /** Who owns `--instance` after the verb words ({@link InstanceFlagRole}). */
  readonly instanceFlag: InstanceFlagRole;
  run(args: readonly string[], session: Session): number | Promise<number>;
}

/**
 * A crew verb's dependencies: the lifecycle set's seams, plus the trust store, the transport, the
 * clock and the audit log (`cli/crew.ts`'s `crewDeps`).
 *
 * `restart`, `serve` and `unserve` are passed as the real lifecycle verbs because a membership change
 * is not complete until the running bridge has it: the trust store is read once per process, and mode,
 * push gate and roster are resolved at construction.
 */
async function crewVerbDeps(io: Io, ui: Ui | null = null): Promise<CrewAddDeps> {
  const deps = lifecycleDeps(io);
  // `crewAddDeps` layers the SSH transport, the two prompts and the bundle on top — `crew add` is
  // the one verb that reaches another machine, and every one of those is a seam its tests replace.
  return crewAddDeps(
    crewDeps(
      {
        ctx: deps.ctx,
        io,
        ui,
        exec: deps.exec,
        files: deps.files,
        restart: (into?: Io) => cmdRestart(into === undefined ? deps : { ...deps, io: into }),
        // Threaded exactly like `restart`: `cmdStart` (reached through `restart` on the rich `crew
        // add` path) calls this with the SAME swapped `io` it was given, so a serve republish that
        // happens mid-restart lands on the surface's held-chatter `Io` instead of escaping to the
        // real terminal (the bug this comment used to have no fix for — see cli/lifecycle.ts).
        serve: (into?: Io) => Promise.resolve(cmdServe(into === undefined ? deps : { ...deps, io: into })),
        unserve: () => cmdUnserve(deps),
      },
      await crewAudit(deps.ctx),
    ),
  );
}

/**
 * The pairing verbs' seams: the resolved context (for `stateDir` — the SAME directory the bridge
 * resolves, which is the whole reason an enrolment made here is visible to the running service), the
 * output seam, the filesystem, and the process seam `pair` asks the tailnet for the URL its QR
 * carries. No service manager: the bridge re-reads both files per request, so nothing restarts.
 */
function pairingDeps(io: Io): PairingDeps {
  const ctx = loadContext(io.err);
  return {
    ctx,
    io,
    files: realFiles,
    exec: contextExec(ctx),
    // The bridge's own trail: `devices revoke` records the launcher rows it removes there (ADR 0094).
    appendAudit: (line) => appendFileSync(join(ctx.stateDir, "audit.log"), `${line}\n`, { mode: 0o600 }),
    // `pair` asks the running bridge whether its pane runs an agent, as `trick on` does.
    panePlace: () => askPanePlace(walkyDeps(io)),
  };
}

/**
 * The token verbs' seams (cli/token.ts): the context, the state folder made privately, the audit trail,
 * and the pane check every verb asks: `paneNotProvenShell` over the bridge's placement of this pane.
 */
function tokenDeps(io: Io): TokenDeps {
  const ctx = loadContext(io.err);
  return {
    ctx,
    io,
    // token.ts hands it `ctx.stateDir` only: the state folder, a private root.
    mkdirPrivate: (path) => realFiles.mkdirp(path, 0o700),
    appendAudit: (line) => appendFileSync(join(ctx.stateDir, "audit.log"), `${line}\n`, { mode: 0o600 }),
    paneCheck: async () => {
      let place: PanePlace = { kind: "unknown" };
      const refuse = await paneNotProvenShell(ctx.env, async () => {
        place = await askPanePlace(walkyDeps(io));
        return place.kind;
      });
      return { refuse, place };
    },
  };
}

/**
 * The push verbs' seams: the resolved context and the output seam, nothing else. The subscription
 * store is read and written by `bridge/push.ts` — the CLI holds no second parser for it.
 */
function pushDeps(io: Io): PushDeps {
  return { ctx: loadContext(io.err), io };
}

/**
 * `link` / `unlink`: where the checkout is, the output seam, the filesystem (only to answer "has this
 * been built?"), and the symlink seam. No service manager and no network — publishing a name touches
 * one entry in `~/.local/bin` and nothing else.
 */
function linkDeps(io: Io): LinkDeps {
  return { ctx: loadContext(io.err), io, files: realFiles, fs: realLinkFs };
}

/** `harness link` and kin (M99 spec 09): the context, the filesystem and the harness CLI. Nothing restarts. */
function harnessLinkDeps(io: Io): HarnessLinkDeps {
  const ctx = loadContext(io.err);
  return { ctx, io, files: realFiles, exec: contextExec(ctx) };
}

/**
 * The bare `link` and `unlink`: the name on PATH (ADR 0021), with no argument. An argument is refused with
 * the line that names `collie harness link` (M99 spec 09): an older build read `unlink claude` as the
 * PATH verb and removed the name.
 */
function runLink(args: readonly string[], io: Io, unlink: boolean): number {
  if (args.length > 0) {
    io.err(bareLinkRefusal(unlink ? "unlink" : "link"));
    return EXIT.USAGE;
  }
  return unlink ? cmdUnlink(linkDeps(io)) : cmdLink(linkDeps(io));
}

/** `harness link <harness>` and `harness unlink <harness>`: one harness word, nothing else. */
function runHarnessLink(args: readonly string[], io: Io, unlink: boolean): number {
  const [word, ...rest] = args;
  if (word === undefined || rest.length > 0) {
    io.err(harnessUsage());
    return EXIT.USAGE;
  }
  if (!isLinkHarness(word)) {
    io.err(`error: no ${installWordAny()} for "${word}". ${harnessUsage()}`);
    return EXIT.USAGE;
  }
  return unlink ? cmdHarnessUnlink(harnessLinkDeps(io), word) : cmdHarnessLink(harnessLinkDeps(io), word);
}

/** `harness status` and `harness sync` take no argument. */
function runHarnessBare(args: readonly string[], io: Io, verb: (deps: HarnessLinkDeps) => number): number {
  if (args.length > 0) {
    io.err(harnessUsage());
    return EXIT.USAGE;
  }
  return verb(harnessLinkDeps(io));
}

/**
 * `hooks`: the same three seams as `link` — it edits the agent's `settings.json` and reads the
 * published PATH name to decide what command to write into it (ADR 0021). No service manager, no
 * network, and nothing under the state dir.
 */
function hooksDeps(io: Io): HooksDeps {
  return { ctx: loadContext(io.err), io, files: realFiles, fs: realLinkFs };
}

/** `skill install|uninstall|sync|status|print`: the context, the filesystem and the symlink probe, like `hooks`. */
function skillDeps(io: Io): SkillDeps {
  return { ctx: loadContext(io.err), io, files: realFiles, fs: realLinkFs };
}

/**
 * `stt`: the pairing set (context + filesystem — `stt.json` lives beside the pairing files, under the
 * state dir the bridge resolves), plus `exec` to locate the operator's `codex` binary and the two
 * prompts `setup` asks its questions through.
 *
 * The prompts are Bun's built-ins behind a tty check, exactly as `crew add` guards them: a question
 * nobody can answer must abort legibly rather than read EOF as consent — and on the codex path that
 * question IS the consent (ADR 0029).
 */
/** `walky`: the context and the filesystem (the socket checks), stdin for a body, and the socket itself. */
function walkyDeps(io: Io, ctx: CliContext = loadContext(io.err)): WalkyDeps {
  return {
    ctx,
    files: realFiles,
    uid: process.getuid?.(),
    io,
    platform: HOST.platform,
    readStdin: () => Bun.stdin.text(),
    stdinIsTty: process.stdin.isTTY === true,
    ask: (path, line, ms) => askSocket(path, line, ms),
  };
}

/** `asks` and `walky ask` (M96, ADR 0179): walky's own deps, since asks speak over the walky socket. */
function hillDeps(io: Io): HillDeps {
  // The person's verbs ask what this pane runs, as `collie trick on` does.
  return { ...walkyDeps(io), paneKind: () => askPaneKind(walkyDeps(io)) };
}

/** The sub-verbs of `asks` (ADR 0179): the person's own. An agent asks with `walky ask`. */
const ASKS_TREE: readonly Subcommand[] = [
  {
    name: "clear",
    instanceFlag: "lane",
    summary: "remove every closed ask from Asks (open ones stay): `asks clear`; `--spoken` closes the cards you answered in the session",
    run: (args, s) => cmdHillClear(hillDeps(s.io), args),
  },
  // The crew state (1.29.0): anyone reads it; the person sets it, never from an agent's pane.
  {
    name: "state",
    instanceFlag: "lane",
    summary: "the crew state (here, quiet or away) and since when; `asks state away` sets it, from your own terminal",
    run: (args, s) => cmdHillState(hillDeps(s.io), args),
  },
  // The switch of Asks: a file in this instance's state folder, read again by the running bridge.
  {
    name: "on",
    instanceFlag: "lane",
    summary: "switch Asks on for this Collie (it is off until switched on)",
    run: (args, s) => cmdHillOn({ ...hillDeps(s.io), followSkill: (on) => skillFollowsSwitch(skillDeps(s.io))(on) }, args),
  },
  {
    name: "off",
    instanceFlag: "lane",
    summary: "switch Asks off: agents and tricks cannot ask you, the open asks stay",
    run: (args, s) => cmdHillSwitch({ ...hillDeps(s.io), followSkill: (on) => skillFollowsSwitch(skillDeps(s.io))(on) }, "off", args),
  },
];

/** `trick view`: walky's own deps, since an agent view speaks over the walky socket. */
function viewDeps(io: Io): ViewDeps {
  return walkyDeps(io);
}

/** The sub-verbs of `walky`. */
const WALKY_TREE: readonly Subcommand[] = [
  {
    name: "who",
    instanceFlag: "lane",
    summary: "the agent panes you can message: address, machine, harness, label, state",
    run: (args, s) => cmdWalkyWho(walkyDeps(s.io), args),
  },
  {
    name: "send",
    instanceFlag: "words",
    summary: "message one pane, a machine or everyone: `walky send <address> <text>` (no text: stdin)",
    run: (args, s) => cmdWalkySend(walkyDeps(s.io), args),
  },
  {
    name: "reply",
    instanceFlag: "words",
    summary: "answer a message by its id: `walky reply <id> <text>` (no text: stdin)",
    run: (args, s) => cmdWalkyReply(walkyDeps(s.io), args),
  },
  {
    name: "inbox",
    instanceFlag: "lane",
    summary: "read one message by id, or this pane's unread ones and mark them read (`--keep`, `--all`)",
    run: (args, s) => cmdWalkyInbox(walkyDeps(s.io), args),
  },
  {
    name: "status",
    instanceFlag: "lane",
    summary: "a message's receipt, or an ask's state: `walky status <wt_ or ak_ id>`",
    // The id's prefix says which: an ask (ak_) or a message (wt_). An old dc_ id gets one line (cli/ask.ts).
    run: (args, s) => (namesAnAsk(args) ? cmdAskStatus(hillDeps(s.io), args) : cmdWalkyStatus(walkyDeps(s.io), args)),
  },
  {
    name: "cancel",
    instanceFlag: "words",
    summary: "take back a held message you sent (`wt_`), or an ask (`ak_`, with --answered or --because <reason>)",
    run: (args, s) => (namesAnAsk(args) ? cmdAskCancel(hillDeps(s.io), args) : cmdWalkyCancel(walkyDeps(s.io), args)),
  },
  {
    name: "off",
    instanceFlag: "lane",
    summary: "turn this session's WalkyTalky off: other agents cannot message it, your operator still can",
    run: (args, s) => cmdWalkyOff(walkyDeps(s.io), args),
  },
  {
    name: "on",
    instanceFlag: "lane",
    summary: "turn this session's WalkyTalky on again",
    run: (args, s) => cmdWalkyOn(walkyDeps(s.io), args),
  },
  {
    name: "ask",
    instanceFlag: "words",
    summary: 'send one open question to your operator: `walky ask "<question>" --fact ... --option <id>=<label> --does <id>=<text>`; prints its id and card',
    usage: () => ASK_HELP,
    run: (args, s) => cmdWalkyAsk(hillDeps(s.io), args),
  },
  {
    name: "asks",
    instanceFlag: "lane",
    summary: "the open asks this session sent (your own list; your person's verbs are `collie asks`)",
    run: (args, s) => cmdWalkyAsks(hillDeps(s.io), args),
  },
];

function sttDeps(io: Io): SttDeps {
  const ctx = loadContext(io.err);
  const deps: SttDeps = {
    ctx,
    io,
    files: realFiles,
    exec: contextExec(ctx),
    interactive: process.stdin.isTTY === true,
    prompt: (question) => (process.stdin.isTTY === true ? prompt(question) : null),
  };
  // A progress line only on a terminal: a log would get a carriage return per tick.
  if (process.stdout.isTTY === true) deps.progress = (text) => void process.stdout.write(text);
  return deps;
}

/** `config`'s seams: the context (which already carries the file layer), the io and the filesystem. */
function configVerbDeps(io: Io): ConfigDeps {
  return configDeps(loadContext(io.err), io, realFiles);
}

/** `trick`: the context, the filesystem, and the one read `list` makes of this instance's own bridge. */
function trickVerbDeps(io: Io): TrickDeps {
  return { ctx: loadContext(io.err), io, files: realFiles, fetch: (url, init) => fetch(url, init), now: Date.now, paneKind: () => askPaneKind(walkyDeps(io)), platform: HOST.platform };
}

/**
 * `durable`: the context, the filesystem, the one network read `list` makes of this instance's own
 * bridge, and the restart verb. The restart is built here and called ONLY by `--restart`; it is the
 * same `cmdRestart` the `restart` verb runs, so it restarts the unit that owns this binary's checkout.
 */
function durableVerbDeps(io: Io): DurableAttachDeps {
  const deps = lifecycleDeps(io);
  return {
    ctx: deps.ctx,
    io,
    files: deps.files,
    exec: deps.exec,
    fetch: (url, init) => fetch(url, init),
    restart: () => cmdRestart(deps),
  };
}

/** `sessions`: the context, the filesystem, and the one network read of this instance's own bridge. */
/**
 * `collie console`'s seams (M116 spec 03): the gate's facts read here at the edge, the pane asked as
 * `pair` asks it (the loose rule: only a proven agent pane refuses), and the screen behind the same lazy
 * door as every other terminal view. The instance list is read only after the gate opened.
 */
function consoleDeps(s: Session): ConsoleDeps {
  const quiet: Io = { out: () => {}, err: () => {} };
  return {
    io: s.io,
    facts: {
      stdinIsTty: process.stdin.isTTY === true,
      stdoutIsTty: s.rendering?.isTTY === true,
      stderrIsTty: process.stderr.isTTY === true,
      ci: s.rendering?.ci === true,
      plain: s.rendering?.plain === true,
      term: process.env.TERM,
    },
    pane: async () => (await askPanePlace(walkyDeps(quiet, loadContext(quiet.err)))).kind,
    app: () => {
      // A run that names its instance (the early `--instance`, or `COLLIE_INSTANCE`) opens it; with no
      // name and more than one instance here, the console asks first.
      const named = flagTaken() || (process.env.COLLIE_INSTANCE ?? "").trim() !== "";
      let onDisk: readonly string[] = [];
      if (!named) {
        try {
          onDisk = listInstancesOnDisk(process.env);
        } catch {
          onDisk = [];
        }
      }
      return { pick: pickList({ named, onDisk }), reader: realConsoleReader, commands: commandsModel(COMMANDS, verbUsage) };
    },
    ui: () => s.ui(),
  };
}

function sessionsDeps(io: Io): SessionsDeps {
  const deps = lifecycleDeps(io);
  return { ctx: deps.ctx, io, files: deps.files, fetch: (url, init) => fetch(url, init) };
}

// The hook verbs' deps (`beaconDeps`, `holdDeps`, `asksDeps`, `statusLineDeps`, `codexHookDeps`) live in
// `cli/hook-verbs.ts` and `cli/hook-asks.ts`: `cli/main.ts` runs the hook verbs from there, without this table.
export { codexHookDeps, HOOK_CONTEXT };

/** `mux list`'s seams: the resolved context, the process and filesystem, and the user id the registry folder is checked against. */
function muxListDeps(io: Io): MuxListDeps {
  const ctx = loadContext(io.err);
  return { ctx, io, exec: contextExec(ctx), files: realFiles, uid: process.getuid?.() };
}

/** A verb whose body is a lifecycle function over {@link lifecycleDeps}. */
function lifecycleCommand(
  name: string,
  summary: string,
  body: (deps: LifecycleDeps, args: readonly string[]) => number | Promise<number>,
  opts: { internal?: boolean; rich?: boolean; repairAcl?: boolean; followSlip?: boolean; instanceFlag?: InstanceFlagRole } = {},
): Command {
  return {
    name,
    summary,
    internal: opts.internal === true,
    instanceFlag: opts.instanceFlag ?? "lane",
    // `rich` is what marks a verb as having a terminal surface. Without it the renderer is never
    // even loaded — see `Session.ui`. `repairAcl` is the bridge process's alone (M43 spec 04).
    run: async (args, s) =>
      body(
        lifecycleDeps(s.io, opts.rich === true ? await s.ui() : null, {
          repairAcl: opts.repairAcl === true,
          followSlip: opts.followSlip === true,
        }),
        args,
      ),
  };
}

/**
 * `serve` publishes the front door and `serve status` reads what `tailscale serve` publishes. The
 * bare verb is still the publisher, so it answers `--help` itself: a parent with children runs outside
 * the guard in {@link buildProgram}, and publishing a door to answer a request for usage is the
 * mistake that guard exists to stop (#392).
 */
function serveCommand(): Command {
  const summary = "publish the single managed `tailscale serve` front door; `serve status` shows what tailscale serve publishes";
  const publish: Command["run"] = async (args, s) =>
    helpGuard(s, asksForHelp(args), "serve", summary, false, args, async () => cmdServeVerb(lifecycleDeps(s.io)));
  return {
    name: "serve",
    instanceFlag: "lane",
    summary,
    subcommands: [
      {
        name: SERVE_SUBCOMMANDS[0],
        instanceFlag: "lane",
        summary: "what tailscale serve publishes on this machine (read only; `status --verbose` prints the same)",
        run: (_args, s) => cmdServeStatus(lifecycleDeps(s.io)),
      },
    ],
    run: publish,
  };
}

/** A `crew` sub-verb whose body takes the crew dependency set; `rich` marks a surface in `cli/ui/`. */
function crewSubcommand(
  name: (typeof CREW_SUBCOMMANDS)[number],
  summary: string,
  body: (deps: CrewAddDeps, args: readonly string[]) => number | Promise<number>,
  rich = false,
  instanceFlag: InstanceFlagRole = "lane",
): Subcommand {
  return {
    name,
    summary,
    instanceFlag,
    run: async (args, s) => body(await crewVerbDeps(s.io, rich ? await s.ui() : null), args),
  };
}

/**
 * The `crew` subcommand tree, built ONCE and shared by both spellings of the verb.
 *
 * Order is `CREW_SUBCOMMANDS`' order, which is the order `cli/crew.ts`'s own usage block prints —
 * the two are pinned to each other in `cli/main.test.ts`. Every row resolves its seams through
 * `crewVerbDeps`, so the dispatcher stays a table and `cli/crew.ts` owns the behaviour.
 */
function crewTree(): readonly Subcommand[] {
  return [
    crewSubcommand("invite", "mint a single-use, 10-minute enrollment token (on the lead)", cmdCrewInvite),
    crewSubcommand("join", "join a crew: `crew join <lead-address>` (run on the joining machine)", cmdJoin),
    crewSubcommand("leave", "leave the crew — drops the crew secret and every pin on this machine", (deps) =>
      cmdLeave(deps),
    ),
    // `--instance` after `add` is the member's instance, as in 1.31.0.
    crewSubcommand("add", "install and enroll a peer over SSH: `crew add <ssh-host>` (on the lead)", cmdCrewAdd, true, "own"),
    crewSubcommand(
      "update",
      "level peers to this lead's build over SSH: `crew update <member>… | --all` (on the lead)",
      cmdCrewUpdate,
      true,
    ),
    crewSubcommand("status", "mode, members, reachability, each member's version, mux and panes, secret pickup and why a link is refused (--json)", cmdCrewStatus, true),
    crewSubcommand("rotate", "reissue the crew secret and hand it to every reachable peer", (deps) =>
      cmdCrewRotate(deps),
    ),
    crewSubcommand("rename", "give the crew a new name: `crew rename <name>` (on the lead)", cmdCrewRename),
    crewSubcommand("remove", "unpin and forget a member (on the lead)", cmdCrewRemove),
    crewSubcommand(
      "set-address",
      "correct where this lead dials a member: `crew set-address <member> <host:port>`",
      cmdCrewSetAddress,
    ),
    crewSubcommand(
      "deputy",
      "name the ONE peer that may take over and arm it over ssh: `crew deputy <member> | --revoke`",
      (deps, args) => cmdCrewDeputy(deps, args),
    ),
    crewSubcommand(
      "approve-promote",
      "consent, on the lead, for one member to take over (10 minutes, single-use)",
      cmdCrewApprovePromote,
    ),
  ];
}

/** The one tree. `crew` and its `crew` alias both point at THIS array, so neither can drift. */
const CREW_TREE: readonly Subcommand[] = crewTree();

const CREW_SUMMARY = `crew administration: ${CREW_SUBCOMMANDS.join(", ")}`;

/**
 * Reached only when no subcommand matched — a bare `collie crew` (or `collie pack`), or a misspelt
 * sub-verb. `cmdCrew` owns that message, and has since before commander: it names every sub-verb
 * with its own one-line summary, which is more than an "unknown command" line would say.
 */
const crewRun: Command["run"] = async (args, s) => cmdCrew(await crewVerbDeps(s.io), args);

/**
 * The one line the `crew` spelling prints that `crew` does not (ADR 0038).
 *
 * It is a note to a PERSON, so it goes to stderr and only when stderr is a terminal: a script, a
 * pipe and a Herdr action see nothing at all, and stdout is byte-identical under both spellings,
 * which is what `scripts/collie-cli.test.sh` asserts on `status`.
 */
export const OLD_SPELLING_NOTICE =
  "note: `collie pack` is now `collie crew`. The old spelling keeps working until 2.0.0.";

/**
 * `run`, with the notice in front of it. The ONE place the gate is spelled, so the bare alias and
 * every alias row are told the same thing by the same line of code.
 */
export function withOldSpellingNotice<T extends Command["run"]>(body: T): Command["run"] {
  return (args, s) => {
    if (s.io.errIsTty === true) s.io.err(OLD_SPELLING_NOTICE);
    return body(args, s);
  };
}

/** A `crew` row: the notice, then the crew row's OWN function. `aliasOf` is what pins that. */
export type AliasRow = Subcommand & { readonly aliasOf: Subcommand };

/**
 * Wrap one crew row as its `crew` alias.
 *
 * The wrapper is the only thing the two spellings do not share, and it holds nothing but the
 * notice: `aliasOf` carries the crew row itself, so `cli/crew.test.ts` can pin by identity that no
 * sub-verb reaches one spelling and misses the other.
 */
export function crewAliasRow(sub: Subcommand): AliasRow {
  return {
    name: sub.name,
    summary: sub.summary,
    instanceFlag: sub.instanceFlag,
    aliasOf: sub,
    run: withOldSpellingNotice((args, s) => sub.run(args, s)),
  };
}

// Declaration order is the order of the usage line, and it is the order `scripts/collie-ctl.sh`
// dispatched in before M6/01 turned that script into a bootstrap shim — so muscle memory carried
// over from `collie-ctl.sh <verb>` still finds every verb where it was.
export const COMMANDS: readonly Command[] = [
  // `start` and `status` share one banner (`statusBanner`), so they share its surface too.
  lifecycleCommand("start", "start the bridge service (and publish the front door)", cmdStart, { rich: true }),
  lifecycleCommand("stop", "stop the bridge service", (deps) => cmdStop(deps)),
  lifecycleCommand("restart", "stop then start", cmdRestart),
  lifecycleCommand(
    "uninstall",
    "remove the service, the front door and its ownership record",
    cmdUninstall,
  ),
  {
    name: "update",
    instanceFlag: "lane",
    summary:
      "advance to the newest release of this major (--check is a read-only preflight, and --check --local checks this instance only, skipping crew members; --major crosses one; --rollback flips current back to the previous version; --status shows the run)",
    // `--check` is a different verb wearing `update`'s name: a read-only preflight that answers
    // "could this update succeed right now?" and touches nothing (`cli/update-check.ts`). It is
    // routed HERE, before `cmdUpdate` is ever constructed, so no part of the real update path can
    // run behind it.
    run: (args, s) => {
      if (wantsCheck(args)) {
        let checkDeps: ReturnType<typeof updateCheckDeps>;
        try {
          checkDeps = updateCheckDeps(s.io);
        } catch (error) {
          // The bridge's preflight reads this document: a config that does not load is one red check
          // whose reason is the stop's own sentence, so the phone shows the fix (ADR 0194).
          if (args.includes("--json")) s.io.out(JSON.stringify(unloadedConfigReport(error instanceof Error ? error.message : String(error))));
          throw error;
        }
        return cmdUpdateCheck(checkDeps, args);
      }
      let deps: UpdateDeps;
      try {
        deps = updateDeps(s.io);
      } catch (error) {
        // A runner the phone started stops here when its context does not load (ADR 0194's guard):
        // the refusal goes into the run's record too, so the phone reads it.
        const runId = wantsRunId(args);
        if (runId !== null) {
          const reason = error instanceof Error ? error.message : String(error);
          try {
            recordUnloadedRun({ runId, reason, env: process.env, files: realFiles, now: Date.now(), pid: process.pid, alive: pidIsAlive });
          } catch {
            /* a record nobody could write reads as absent; the refusal below still stands */
          }
        }
        throw error;
      }
      return cmdUpdate(deps, args);
    },
  },
  {
    name: "_apply-update",
    instanceFlag: "words",
    summary: "internal: the second half of `update`, run post-pull",
    internal: true,
    run: (args, s) => cmdApplyUpdate(updateDeps(s.io), args),
  },
  // Declared beside `_apply-update` because it is the same kind of verb: plumbing another Collie
  // spells, never an operator. `crew add` runs it on the member it has just installed, to learn
  // which multiplexer that machine should drive (`cli/mux-probe.ts`).
  {
    name: "_mux-probe",
    instanceFlag: "words",
    summary: "internal: which multiplexers are running here, as one JSON line",
    internal: true,
    run: (_args, s) => {
      const deps = lifecycleDeps(s.io);
      return cmdMuxProbe({ ctx: deps.ctx, io: s.io, exec: deps.exec, files: deps.files });
    },
  },
  // The Whistle host engine's child (ADR 0096): the bridge spells it once per dictation, with a WAV
  // path it wrote. Dispatched from cli/main.ts's bootstrap; declared here so the table stays the one
  // declaration and the usage line keeps it hidden.
  {
    name: "_whistle-transcribe",
    instanceFlag: "words",
    summary: "internal: transcribe one WAV with the Whistle engine, for the bridge",
    internal: true,
    run: async (args, s) => {
      const { cmdWhistleTranscribe } = await import("./whistle-transcribe.ts");
      return cmdWhistleTranscribe(args, { io: s.io, env: process.env });
    },
  },
  lifecycleCommand(
    "_exec-bridge",
    "internal: the process the supervisor watches",
    cmdExecBridge,
    // The bridge itself: the one process that may repair a secret file's access list on Windows, and
    // one that never stops for a full name written into COLLIE_INSTANCE (ADR 0194).
    { internal: true, repairAcl: true, followSlip: true, instanceFlag: "own" },
  ),
  // The Windows launcher (cli/task-scheduler.ts): Task Scheduler runs it, and it runs and relaunches
  // `_exec-bridge`. Not a lifecycle command: everything it needs is on its own command line, so it
  // resolves no context, reads no `.env` and asks Herdr nothing at logon, before Herdr is up.
  {
    name: "_supervise",
    instanceFlag: "own",
    summary: "internal: the Windows launcher Task Scheduler runs",
    internal: true,
    run: (args, s) => cmdSupervise(realSuperviseDeps(s.io, realFiles), args),
  },
  lifecycleCommand(
    "build",
    "typecheck both sides, compile the binary and build the PWA (staged, atomic swap)",
    cmdBuild,
  ),
  // Invoked directly, `serve` also prints where to point a phone (the pre-shim collie-ctl.sh) —
  // `start` does not, because its banner already carries the URL. That extra line is `cmdServeVerb`,
  // which lives beside the publish decision it depends on (a peer prints none — F24).
  serveCommand(),
  lifecycleCommand("unserve", "tear down the front door we published", cmdUnserve),
  {
    name: "status",
    instanceFlag: "lane",
    summary:
      "is it running, and on what URLs; then crew members, paired devices and agent sessions (`--json` for a program, `--verbose` adds the tailscale serve dump)",
    run: async (args, s) => {
      const deps = lifecycleDeps(s.io, await s.ui());
      // The census reads: a `hello` per crew member and this bridge's own snapshot. Built here, where
      // the real transport lives, so `cmdStatus` stays a function over values the tests can pass.
      const census = (input: Parameters<typeof gatherCensus>[1]) =>
        gatherCensus({ ctx: deps.ctx, files: deps.files, fetch: (url, init) => fetch(url, init), now: () => Date.now() }, input);
      return cmdStatus(deps, args, census);
    },
  },
  lifecycleCommand("url", "print the bridge URL", cmdUrl),
  lifecycleCommand("qr", "print the bridge URL as a scannable QR code", (deps) => cmdQr(deps)),
  {
    name: "version",
    instanceFlag: "lane",
    summary: "print the version actually being served",
    run(_args, s) {
      const ctx = loadContext(s.io.err);
      s.io.out(collieVersion(ctx.root));
      return EXIT.OK;
    },
  },
  // `push-keys` and `push-test` keep their hyphenated spellings because the Herdr action set cached
  // at install time names them (ADR 0006) — the shim delegates both here. `push keys` / `push test`
  // below are the same functions under the parent verb.
  {
    name: "push-keys",
    instanceFlag: "lane",
    summary: "generate the VAPID keypair and write it into this install's .env",
    run: (args, s) => cmdPushKeys(pushDeps(s.io), args),
  },
  {
    name: "push-test",
    instanceFlag: "lane",
    summary: "send a one-off Web Push to every subscribed device",
    run: (args, s) => cmdPushTest(pushDeps(s.io), args),
  },
  lifecycleCommand("logs", "tail the service log (default 50 lines)", (deps, args) =>
    cmdLogs(deps, args),
  ),
  // Read-only by contract (cli/doctor.ts), so its deps are the lifecycle seams with every mutating
  // one left out — no service manager, no front door, no store write.
  {
    name: "doctor",
    instanceFlag: "own",
    summary: "check this install for the traps that fail silently (--json, --instance <name>)",
    run: async (args, s) => {
      // The lane flag is read, and the name checked against this machine's instances, BEFORE the
      // context is built: an unknown name exits 2 with the list, and no check runs (M71/04).
      const chosen = chooseDoctorInstanceHere(args, process.env);
      if (!chosen.ok) {
        s.io.err(chosen.message);
        return EXIT.USAGE;
      }
      const deps = lifecycleDeps(s.io, null, { instance: chosen.instance });
      return cmdDoctor(
        doctorDeps({
          ctx: deps.ctx,
          io: s.io,
          exec: deps.exec,
          files: deps.files,
          ui: await s.ui(),
          // Read once, here at the edge: the plain lines wrap at the terminal's width, else at 80.
          columns: terminalColumns(process.stdout.isTTY === true, process.stdout.columns),
        }),
        chosen.rest,
      );
    },
  },
  // ── The console (M116 spec 03) ─────────────────────────────────────────────
  // EXPERIMENTAL and read only: one terminal screen for a person over the reads `status` and `doctor`
  // make. Only this verb opens it, only on a terminal, and never in a pane where an agent works
  // (`cli/console-gate.ts`). Declared beside `doctor`, whose findings it shows.
  {
    name: "console",
    instanceFlag: "lane",
    summary: "experimental, read only: one terminal screen with the service, the doctor's findings and every verb (--instance <name>)",
    usage: () => [...CONSOLE_USAGE],
    run: (args, s) => cmdConsole(consoleDeps(s), args),
  },
  // ── The name on PATH (ADR 0021) ────────────────────────────────────────────
  // The other publish/tear-down pair: `serve` publishes a URL, `link` publishes a NAME. Both only
  // ever tear down what matches their own record — the handler file there, the link's target here
  // (ADR 0001). Declared beside `doctor` rather than beside `serve` because, like it, they are verbs
  // the shell dispatcher never had.
  {
    name: "link",
    instanceFlag: "lane",
    summary: "put `collie` on your PATH: ~/.local/bin/collie → this checkout's binary",
    run: (args, s) => runLink(args, s.io, false),
  },
  {
    name: "unlink",
    instanceFlag: "lane",
    summary: "remove that name again (only when it points at THIS checkout)",
    run: (args, s) => runLink(args, s.io, true),
  },
  // ── Agent beacons (M11) ────────────────────────────────────────────────────
  // Declared beside `link` because they share its subject: `hooks install` writes the published PATH
  // name into the agent's own settings, and that name is a symlink to this checkout (ADR 0021). The
  // emitter is internal — it is spelled by a hook, never typed — and its whole contract is that it
  // prints nothing and exits 0 (cli/beacon.ts).
  {
    name: "hooks",
    instanceFlag: "lane",
    summary: `agent hooks that report a pane's identity: ${HOOKS_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "install",
        instanceFlag: "lane",
        summary:
          "register the beacon hooks: `hooks install claude` (add `--hold-permissions` to hold permissions; it also wraps your statusLine, if you have one," +
          " so the phone shows the context in percent and the 5-hour and 7-day windows, and your command still prints exactly as before; `--no-statusline` keeps it as it is), or `hooks install codex`" +
          " (add `--native` for Codex's own hooks, which name a Codex pane's session on herdr-core)",
        run: (args, s) => cmdHooksInstall(hooksDeps(s.io), args),
      },
      {
        name: "uninstall",
        instanceFlag: "lane",
        summary: "remove only the entries collie owns: `hooks uninstall claude`, or `hooks uninstall codex`",
        run: (args, s) => cmdHooksUninstall(hooksDeps(s.io), args),
      },
      {
        name: "status",
        instanceFlag: "lane",
        summary: "what each settings file carries right now (reads only)",
        run: (args, s) => cmdHooksStatus(hooksDeps(s.io), args),
      },
    ],
    run: (args, s) => cmdHooks(hooksDeps(s.io), args),
  },
  {
    name: "beacon",
    instanceFlag: "words",
    summary: "internal: `beacon emit`, `beacon hold`, `beacon asks`, `beacon statusline` and `beacon codex-hook`, the agent hooks Collie installs",
    internal: true,
    subcommands: [
      {
        name: "emit",
        instanceFlag: "words",
        summary: "internal: write this pane's beacon from the hook payload on stdin",
        // `collie beacon emit codex <payload>` is the Codex notify command (cli/codex-notify.ts).
        run: (args) => (args[0] === CODEX_NOTIFY_HARNESS ? runCodexNotify(beaconDeps, args.slice(1)) : runBeaconEmit(beaconDeps)),
      },
      {
        name: "hold",
        instanceFlag: "words",
        summary: "internal: hold one permission request for a tap on the phone (M56 spec 12)",
        run: () => runBeaconHold(holdDeps),
      },
      {
        name: "asks",
        instanceFlag: "words",
        summary: "internal: at a prompt or a session start, put the agent's open asks next to it as context (.adr/0178)",
        // The hook's own time limit is inside the verb; the exit ends a socket or a stdin read still pending.
        run: async () => {
          await runBeaconAsks(asksDeps);
          process.exit(EXIT.OK);
        },
      },
      {
        name: "statusline",
        instanceFlag: "words",
        summary: "internal: run the operator's own statusLine, and pass its usage numbers to the phone (.adr/0115)",
        run: (args) => cmdBeaconStatusline(statusLineDeps(), args),
      },
      {
        name: "codex-hook",
        instanceFlag: "words",
        summary: "internal: a native Codex hook (`hooks install codex --native`): name this pane's Codex session from the payload on stdin",
        run: () => runCodexHook(codexHookDeps),
      },
    ],
    // A bare `collie beacon`, or a misspelt sub-verb, is still an invocation from a hook — so it gets
    // the same silence and the same exit 0 as every other path through the emitter.
    run: () => EXIT.OK,
  },
  // ── Device pairing ─────────────────────────────────────────────────────────
  // The operator's terminal is the out-of-band channel enrolment bootstraps from — see the header of
  // `cli/pairing.ts`. Both verbs touch only the two files under the state dir, which the bridge
  // re-reads per request, so neither restarts anything.
  {
    name: "pair",
    instanceFlag: "lane",
    summary:
      "mint a one-time code and a QR for a phone to pair with (scan it, or enter the code in Settings); `--expires 30d` limits its lifetime",
    run: (args, s) => cmdPair(pairingDeps(s.io), args),
  },
  {
    name: "devices",
    instanceFlag: "lane",
    summary: `paired devices: ${DEVICES_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "list",
        instanceFlag: "lane",
        summary: "the paired devices, with when each was paired, last seen, and expires",
        run: (_args, s) => cmdDevicesList(pairingDeps(s.io)),
      },
      {
        name: "revoke",
        instanceFlag: "lane",
        summary: "drop one device by label: `devices revoke <label>`",
        run: (args, s) => cmdDevicesRevoke(pairingDeps(s.io), args),
      },
      {
        name: "set-expiry",
        instanceFlag: "lane",
        summary: "give a device a lifetime from now: `devices set-expiry <label> 30d`",
        run: (args, s) => cmdDevicesSetExpiry(pairingDeps(s.io), args),
      },
      {
        name: "clear-expiry",
        instanceFlag: "lane",
        summary: "remove a device's expiry: `devices clear-expiry <label>`",
        run: (args, s) => cmdDevicesClearExpiry(pairingDeps(s.io), args),
      },
    ],
    // Bare or misspelt lands here, and `cmdDevices` owns that message — as `cmdCrew` does.
    run: (args, s) => cmdDevices(pairingDeps(s.io), args),
  },
  // ── Named client tokens (M109 spec 01, cli/token.ts) ───────────────────────
  // Another program's way in: a name, a level and an expiry, in their own file the bridge re-reads per
  // request. Every verb is a person's act and refuses in a pane the bridge does not prove a shell.
  {
    name: "token",
    instanceFlag: "lane",
    summary: `named client tokens for other programs (experimental): ${TOKEN_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      { name: "mint", instanceFlag: "lane", summary: "make a token: `token mint <name> --level see|read|send|control [--expires 30d|never] [--out <file>]`, or `--owner` for your own client; shown once, or written to a new owner-only file", run: (args, s) => cmdToken(tokenDeps(s.io), "mint", args) },
      { name: "list", instanceFlag: "lane", summary: "the client tokens: name, id, level, kind, created, last used, expires; never a secret", run: (args, s) => cmdToken(tokenDeps(s.io), "list", args) },
      { name: "revoke", instanceFlag: "lane", summary: "drop one token: `token revoke <name|id>`", run: (args, s) => cmdToken(tokenDeps(s.io), "revoke", args) },
      { name: "off", instanceFlag: "lane", summary: "refuse every client token, from the next request; paired devices are not touched", run: (args, s) => cmdToken(tokenDeps(s.io), "off", args) },
      { name: "on", instanceFlag: "lane", summary: "let client tokens work again", run: (args, s) => cmdToken(tokenDeps(s.io), "on", args) },
    ],
    run: (_args, s) => {
      for (const line of TOKEN_USAGE) s.io.err(line);
      return EXIT.USAGE;
    },
  },
  // ── Push subscriptions ─────────────────────────────────────────────────────
  // Next to `devices` because it answers the same shape of question — who is registered with this
  // bridge, and how do I drop one. `list` and `forget` need no VAPID: the store is a file.
  {
    name: "push",
    instanceFlag: "lane",
    summary: `subscribed devices: ${PUSH_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "list",
        instanceFlag: "lane",
        summary: "the subscribed devices, with when each subscribed and from what",
        run: (_args, s) => cmdPushList(pushDeps(s.io)),
      },
      {
        name: "forget",
        instanceFlag: "lane",
        summary: "drop rows by endpoint substring: `push forget <substring>|--all`",
        run: (args, s) => cmdPushForget(pushDeps(s.io), args),
      },
      {
        name: "keys",
        instanceFlag: "lane",
        summary: "generate the VAPID keypair into this install's .env (also spelled `push-keys`)",
        run: (args, s) => cmdPushKeys(pushDeps(s.io), args),
      },
      {
        name: "test",
        instanceFlag: "lane",
        summary: "send a one-off Web Push to every subscribed device (also spelled `push-test`)",
        run: (args, s) => cmdPushTest(pushDeps(s.io), args),
      },
    ],
    run: (args, s) => cmdPush(pushDeps(s.io), args),
  },
  // ── Speech-to-text (ADR 0029) ──────────────────────────────────────────────
  // Declared beside `pair` and `push` because it is the third thing the operator's own terminal is
  // the only right place for: `stt setup` writes a provider credential — or records a consent to
  // impersonate — into the state dir, and the bridge picks it up per request with no restart.
  {
    name: "stt",
    instanceFlag: "lane",
    summary: `speech-to-text (off until you run it): ${STT_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "setup",
        instanceFlag: "lane",
        summary: "pick a provider and write it into the state dir (interactive, or all by flag)",
        run: (args, s) => cmdSttSetup(sttDeps(s.io), args),
      },
      {
        name: "whistle",
        instanceFlag: "lane",
        summary: "fetch the Whistle speech model (--host: use it on this host, --from, --remove)",
        run: (args, s) => cmdSttWhistle(sttDeps(s.io), args),
      },
      {
        name: "test",
        instanceFlag: "lane",
        summary: "one real round trip through what is configured",
        run: (_args, s) => cmdSttTest(sttDeps(s.io)),
      },
      {
        name: "status",
        instanceFlag: "lane",
        summary: "the provider, where each setting came from, and whether it is on",
        run: (_args, s) => cmdSttStatus(sttDeps(s.io)),
      },
      {
        name: "off",
        instanceFlag: "lane",
        summary: "remove stt.json — speech-to-text is absent again",
        run: (_args, s) => cmdSttOff(sttDeps(s.io)),
      },
    ],
    // Bare or misspelt lands here, and `cmdStt` owns that message — as `cmdDevices` does.
    run: (args, s) => cmdStt(sttDeps(s.io), args),
  },
  // ── The config file (ADR 0040) ─────────────────────────────────────────────
  // Declared beside `stt` because it is the same shape of verb: a tree the operator's own terminal
  // drives, over a file in their own config dir, with no route and no Herdr plugin action.
  {
    name: "config",
    instanceFlag: "lane",
    summary: `the config file: ${CONFIG_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "show",
        instanceFlag: "lane",
        summary: "every setting, its effective value, and which layer it came from",
        run: (args, s) => cmdConfigShow(configVerbDeps(s.io), args),
      },
      {
        name: "check",
        instanceFlag: "lane",
        summary: "validate the two files that would be read, or one named file",
        run: (args, s) => cmdConfigCheck(configVerbDeps(s.io), args),
      },
      {
        name: "init",
        instanceFlag: "own",
        summary: "write a commented file with every setting and its default (--instance, --print)",
        run: (args, s) => cmdConfigInit(configVerbDeps(s.io), args),
      },
    ],
    // Bare or misspelt lands here, and `cmdConfig` owns that message — as `cmdStt` does.
    run: (args, s) => cmdConfig(configVerbDeps(s.io), args),
  },
  // ── Collie tricks (M94 slice 01) ─────────────────────────────────────────────
  // Declared beside `config` because it is the same shape of verb: a tree the operator's own terminal
  // drives, over folders in their own config dir. `on` and `off` write the switch file the running
  // bridge rereads; nothing is restarted. `check --run` runs the provider once, as the bridge would.
  {
    name: "trick",
    instanceFlag: "lane",
    summary: `Collie tricks, programs whose output the phone draws: ${TRICK_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "list",
        instanceFlag: "lane",
        summary: "every trick folder: its switch, state, last run and last error (--json); --official lists the tricks this Collie can add from the phone",
        run: async (args, s) => await cmdTrickList(trickVerbDeps(s.io), args),
      },
      {
        name: "add",
        instanceFlag: "lane",
        summary: "copy a trick from a git repository into the tricks folder, off: <name> or <https-url>[//<folder>][#<ref>]; with none, list the official tricks",
        run: async (args, s) => await cmdTrickAdd(trickVerbDeps(s.io), args),
      },
      {
        name: "update",
        instanceFlag: "lane",
        summary: "fetch a trick added with add again and replace its code, keeping config.toml: <id> (--ref <ref>, --dry-run)",
        run: async (args, s) => await cmdTrickUpdate(trickVerbDeps(s.io), args),
      },
      {
        name: "remove",
        instanceFlag: "lane",
        summary: "delete a trick that is off, with its state folder: <id>",
        run: async (args, s) => await cmdTrickRemove(trickVerbDeps(s.io), args),
      },
      {
        name: "on",
        instanceFlag: "lane",
        summary: "switch a trick on, approving its code as it is now: <id> (refused inside an agent's pane)",
        run: async (args, s) => await cmdTrickSwitch(trickVerbDeps(s.io), args, true),
      },
      {
        name: "off",
        instanceFlag: "lane",
        summary: "switch a trick off: <id>",
        run: async (args, s) => await cmdTrickSwitch(trickVerbDeps(s.io), args, false),
      },
      {
        name: "auto",
        instanceFlag: "lane",
        summary: "take a trick's new versions without asking while its powers do not change and it does nothing new: <id> on|off",
        run: async (args, s) => await cmdTrickAuto(trickVerbDeps(s.io), args),
      },
      {
        name: "check",
        instanceFlag: "lane",
        summary: "check a trick folder: its manifest, places and command lines (--run runs it once, --json)",
        run: async (args, s) => await cmdTrickCheck(trickVerbDeps(s.io), args),
      },
      {
        name: "dev",
        instanceFlag: "lane",
        summary: "run a trick once with fixture facts and summarise what the phone gets: <folder|id> (--tap <intent>, --json, --watch)",
        run: async (args, s) => await cmdTrickDev(trickVerbDeps(s.io), args),
      },
      {
        name: "init",
        instanceFlag: "lane",
        summary: "make a new trick folder with a TypeScript program and the helper: <id> (--sh for a shell provider; --dir <folder> or an agent's pane makes a draft outside the tricks folder)",
        run: async (args, s) => await cmdTrickInit(trickVerbDeps(s.io), args),
      },
      {
        name: "helper",
        instanceFlag: "lane",
        summary: "rewrite a trick's trick.ts with the helper this Collie carries: <id|folder>",
        run: async (args, s) => await cmdTrickHelper(trickVerbDeps(s.io), args),
      },
      {
        name: "skill",
        instanceFlag: "lane",
        summary: "what a trick that is on asks of an agent: <id>; with no id, how to write a trick",
        run: async (args, s) => await cmdTrickSkill(trickVerbDeps(s.io), args),
      },
      {
        name: "guide",
        instanceFlag: "lane",
        summary: "how to write a trick and hand it to your person, in plain text (--json)",
        run: (args, s) => cmdTrickGuide({ io: s.io }, args),
      },
      {
        name: "propose",
        instanceFlag: "lane",
        summary: "hand a trick folder to your person: a card in the lead's Asks, nothing runs before their yes: <folder> (--json)",
        run: async (args, s) => await cmdTrickPropose(walkyDeps(s.io), args),
      },
      {
        name: "view",
        instanceFlag: "words",
        summary: "an agent view, from the agent's pane: `trick view <trick> <start|show|set|pending|remove|choice|keep|clear|status|help> ...`",
        usage: () => viewTopLines(),
        run: async (args, s) => await cmdTrickView(viewDeps(s.io), args),
      },
    ],
    run: (args, s) => cmdTrick({ io: s.io }, args),
  },
  // The switch for tricks as a whole (bridge/tricks/feature-switch.ts): the plural is the feature, `trick on
  // <id>` the one trick. A file in this instance's state folder, read again by the running bridge; tricks are
  // an experiment and off until switched on.
  {
    name: "tricks",
    instanceFlag: "lane",
    summary: `switch tricks as a whole on or off for this machine (off until switched on): ${TRICKS_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "on",
        instanceFlag: "lane",
        summary: "switch tricks on for this machine; each trick still has its own switch",
        run: (args, s) => cmdTricksOn(trickVerbDeps(s.io), args),
      },
      {
        name: "off",
        instanceFlag: "lane",
        summary: "switch tricks off: no trick runs or draws, and each trick keeps its own switch",
        run: (args, s) => cmdTricksSwitch(trickVerbDeps(s.io), "off", args),
      },
      {
        name: "status",
        instanceFlag: "lane",
        summary: "whether tricks are on for this machine (--json)",
        run: (args, s) => cmdTricksStatus(trickVerbDeps(s.io), args),
      },
    ],
    run: (args, s) => cmdTricks({ io: s.io }, args),
  },
  // ── Durable programs (M55, ADR 0104) ───────────────────────────────────────
  // Declared beside `config` because it is the same shape of verb: a tree the operator's own
  // terminal drives, over a file in their own config dir. `attach` and `detach` write
  // `sources.json` and restart nothing unless `--restart` is given.
  {
    name: "durable",
    instanceFlag: "lane",
    summary: `durable agents this Collie shows as sessions: ${DURABLE_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "attach",
        instanceFlag: "lane",
        summary: "add a durable agent: <name> --socket <path> | --url <url> --token-env <VAR> (--restart)",
        run: (args, s) => cmdDurableAttach(durableVerbDeps(s.io), args),
      },
      {
        name: "detach",
        instanceFlag: "lane",
        summary: "remove a durable agent by name (--restart)",
        run: (args, s) => cmdDurableDetach(durableVerbDeps(s.io), args),
      },
      {
        name: "list",
        instanceFlag: "lane",
        summary: "the attached durable agents and what the running bridge says of each",
        run: (_args, s) => cmdDurableList(durableVerbDeps(s.io)),
      },
    ],
    run: async (args, s) => await cmdDurable(durableVerbDeps(s.io), args),
  },
  // ── Multiplexers (M76 spec 02) ─────────────────────────────────────────────
  // A read: the probes `start` and `doctor` make, and the live bridges' hook target records. Nothing
  // is written, started or restarted. A bare `mux` prints the list.
  {
    name: "mux",
    instanceFlag: "lane",
    summary: `the multiplexers this machine has and who drives them: ${MUX_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "list",
        instanceFlag: "lane",
        summary: "every multiplexer this build knows, which are here, which instance drives each, how to start one (--json)",
        run: (args, s) => cmdMuxList(muxListDeps(s.io), args),
      },
    ],
    run: async (args, s) => await cmdMux(muxListDeps(s.io), args),
  },
  // ── Harness parts (M99 spec 09) ────────────────────────────────────────────
  // The opt-in for the data path: a part of Collie inside the agent program. Declared beside `mux`: both
  // are about the programs Collie drives. Nothing links by itself, and nothing restarts.
  {
    name: "harness",
    instanceFlag: "lane",
    summary: `experimental, opt-in: link Claude Code so Collie can send to it by data: ${HARNESS_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "link",
        instanceFlag: "lane",
        summary: `link a harness: write its ${installWordAny()}, so Collie can send to it by data; an experiment, Claude Code only (available: claude)`,
        run: (args, s) => runHarnessLink(args, s.io, false),
      },
      {
        name: "unlink",
        instanceFlag: "lane",
        summary: `remove a harness's ${installWordAny()}; Collie then uses the screen path for it, as it does with no link`,
        run: (args, s) => runHarnessLink(args, s.io, true),
      },
      {
        name: "status",
        instanceFlag: "lane",
        summary: "say which harnesses are linked",
        run: (args, s) => runHarnessBare(args, s.io, cmdHarnessStatus),
      },
      {
        name: "sync",
        instanceFlag: "lane",
        summary: `rewrite each linked ${installWordAny()} with this build's (\`collie update\` runs it); never a newer one`,
        run: (args, s) => runHarnessBare(args, s.io, cmdHarnessSync),
      },
    ],
    run: (_args, s) => {
      s.io.err(harnessUsage());
      return EXIT.USAGE;
    },
  },
  // ── Agent sessions (M76 spec 03) ───────────────────────────────────────────
  // One read of this bridge's own snapshot, printed as a table. The name is `SESSIONS_VERB`, in one place.
  {
    name: SESSIONS_VERB,
    instanceFlag: "lane",
    summary: "list the agent sessions of the crew: member, mux, seat, harness, state (--state, --member, --all, --json)",
    run: (args, s) => cmdSessions(sessionsDeps(s.io), args),
  },
  // ── Walky talky (M62) ──────────────────────────────────────────────────────
  // Messages between agent sessions, typed by an agent inside its pane or by the operator outside one.
  // The verb talks to the running bridge over its local socket and changes nothing on disk itself.
  // One spelling: `wt` was dropped before release, since Windows Terminal's binary is `wt.exe`.
  {
    name: "walky",
    instanceFlag: "lane",
    summary: `WalkyTalky, messages between agent sessions: ${WALKY_SUBCOMMANDS.join(", ")}`,
    subcommands: WALKY_TREE,
    run: (args, s) => cmdWalky({ io: s.io }, args),
  },
  // ── Asks (M96, ADR 0179) ───────────────────────────────────────────────────
  // The person's verbs for the open asks of their agents and tricks. An agent asks with `walky ask`, over
  // the walky socket. Declared after `walky`, whose socket and markers it uses.
  {
    name: "asks",
    instanceFlag: "lane",
    summary: `${ASKS_WHAT} Verbs: ${ASKS_SUBCOMMANDS.join(", ")}`,
    subcommands: ASKS_TREE,
    run: (args, s) => cmdAsks({ io: s.io }, args),
  },
  // `collie hill` is gone (ADR 0179, no alias): every old verb, `--help` too, fails with one line that
  // names the new verb. Hidden from the usage list.
  {
    name: "hill",
    instanceFlag: "words",
    summary: "gone: every old verb names its new one",
    internal: true,
    // A parent with no children: every argv, `--help` included, reaches `run` past the help guard.
    subcommands: [],
    run: (args, s) => cmdOldHill({ io: s.io }, args),
  },
  // ── The local door (ADR 0181) ──────────────────────────────────────────────
  // EXPERIMENTAL, Linux only, off by default. The switch is a file the running bridge reads again within
  // two seconds; `on` is refused in an agent's pane, as `pair` is.
  {
    name: "door",
    instanceFlag: "own",
    summary: "experimental, Linux only: the local door, a socket through which a program that runs as you reaches this Collie with no pairing: on, off, status (--instance <name>)",
    usage: () => [DOOR_USAGE],
    // `--instance <name>` is read in `cmdDoor`, against this machine's instances, and the lane's own `.env`
    // decides its state folder, as it does for `doctor`. The pane is asked as that lane (its sockets).
    run: async (args, s) =>
      cmdDoor(
        {
          io: s.io,
          load: (instance) => loadContext(s.io.err, instance === undefined ? {} : { instance }),
          known: (asked) => listInstancesOnDisk(process.env, asked),
          ambient: process.env,
          panePlace: (ctx) => askPanePlace(walkyDeps(s.io, ctx)),
        },
        args,
      ),
  },
  {
    name: "_door-probe",
    instanceFlag: "words",
    summary: "internal: the local door's self-check child, for the bridge",
    internal: true,
    run: async (args, s) => {
      const { runDoorProbe } = await import("../bridge/door/probe.ts");
      return runDoorProbe(args[0], s.io.out);
    },
  },
  {
    name: "_install-lock",
    instanceFlag: "words",
    summary: "internal: a crew push's take and release of this install's update lock",
    internal: true,
    run: async (args, s) => {
      const [{ cmdInstallLock }, { pluginRoot }] = await Promise.all([import("./install-lock.ts"), import("../bridge/root.ts")]);
      const home = resolveHome(process.env);
      return cmdInstallLock(args, { files: realFiles, exec: realExec(process.env, home), now: () => Date.now(), home, root: pluginRoot(), host: HOST, out: s.io.out });
    },
  },
  // ── The API over HTTP (M109 spec 02) ───────────────────────────────────────
  // EXPERIMENTAL. One verb, a client of the HTTP port with a client token (`collie token mint`), its help
  // generated from the rights table's client rows. It reads only. The trick socket's operations (ADR 0155)
  // are a trick's own and unchanged. `--instance <name>` is resolved as `collie door` resolves it.
  {
    name: "api",
    instanceFlag: "own",
    summary: "experimental: read sessions, screens, chat, receipts, config, machines and events over HTTP with a client token (COLLIE_API_TOKEN or --token-file; --instance <name>)",
    usage: () => apiHelp(),
    run: (args, s) =>
      cmdApi(
        {
          io: s.io,
          load: (instance) => loadContext(s.io.err, instance === undefined ? {} : { instance }),
          known: (asked) => listInstancesOnDisk(process.env, asked),
          ambient: process.env,
        },
        args,
      ),
  },
  // ── The MCP server (M109 spec 03) ──────────────────────────────────────────
  // EXPERIMENTAL. The stdio face of `POST /api/mcp`: an MCP client starts it, it forwards each line to this
  // machine's Collie with a client token, and stdout carries MCP messages only. It reads only, mints nothing,
  // and runs in an agent's pane by design. `--print-config <client>` prints a client's config block.
  {
    name: "mcp",
    instanceFlag: "own",
    summary: "experimental: the stdio MCP server for an agent's client, three read tools, with a client token (COLLIE_API_TOKEN or --token-file); --print-config claude|codex|opencode|gemini",
    usage: () => [...MCP_USAGE],
    run: (args, s) =>
      cmdMcp(
        {
          io: s.io,
          load: (instance) => loadContext(s.io.err, instance === undefined ? {} : { instance }),
          known: (asked) => listInstancesOnDisk(process.env, asked),
          ambient: process.env,
          lines: () => createInterface({ input: process.stdin, crlfDelay: Infinity }),
        },
        args,
      ),
  },
  // ── Themes (M59 spec 05) ───────────────────────────────────────────────────
  // `theme check` runs the app's own theme parser and contrast report over files on disk, for a
  // theme repository's CI. No context and no state dir: it reads the files it is named and prints.
  {
    name: "theme",
    instanceFlag: "lane",
    summary: `check a theme file before you share it, or print the brief for an agent that writes one: ${THEME_SUBCOMMANDS.join(", ")}`,
    subcommands: [
      {
        name: "check",
        instanceFlag: "lane",
        summary: "validate theme files with the app's parser; refusals, contrast warnings, exit 1 on a refusal (--json, --shipped)",
        run: (args, s) => cmdThemeCheck({ io: s.io, files: realThemeFiles }, args),
      },
      {
        name: "skill",
        instanceFlag: "lane",
        summary: "print the brief for an AI agent that writes a theme (also `collie theme --skill`)",
        run: (_args, s) => cmdThemeSkill(s.io),
      },
    ],
    run: (args, s) => cmdTheme({ io: s.io, files: realThemeFiles }, args),
  },
  // ── The crew (M4/07, renamed in M24) ──────────────────────────────────────
  // The only way a machine enters or leaves a crew. The verb is `crew`; `crew` is an alias onto the
  // same tree, declared below it, and it prints one note on a terminal (ADR 0038).
  // The two ALIASES. `crew join` and `crew leave` are the canonical spellings — every other crew
  // verb is a `crew` sub-verb, and these two were the exception for no reason anyone could state.
  // They stay because 1.0.0 documented them and scripts type them: same function, same seams, same
  // exit codes, one name each. `cli/crew.test.ts` pins that the two spellings are one code path.
  {
    name: "join",
    instanceFlag: "lane",
    summary: "same as `crew join`",
    run: async (args, s) => cmdJoin(await crewVerbDeps(s.io), args),
  },
  {
    name: "leave",
    instanceFlag: "lane",
    summary: "same as `crew leave`",
    run: async (_args, s) => cmdLeave(await crewVerbDeps(s.io)),
  },
  {
    name: "crew",
    instanceFlag: "lane",
    summary: CREW_SUMMARY,
    subcommands: CREW_TREE,
    run: crewRun,
  },
  // The `crew` ALIAS. Every row is `CREW_TREE`'s own row with one line in front of it, the notice
  // and nothing else, so the two spellings cannot drift apart, and `cli/crew.test.ts` pins that by
  // identity for every sub-verb. `internal` keeps the alias out of the usage line while commander
  // still dispatches it: a 1.6.0 script, a README recipe and muscle memory all type `collie pack`,
  // and none of them is asked to change. The notice is TTY-gated, so only the person reading a
  // terminal is told. ADR 0038 removes this entry in 2.0.0.
  {
    name: "pack",
    instanceFlag: "lane",
    summary: "same as `crew`",
    internal: true,
    subcommands: CREW_TREE.map(crewAliasRow),
    run: withOldSpellingNotice(crewRun),
  },
  {
    name: "promote",
    instanceFlag: "lane",
    summary: "make THIS machine the lead (run on the peer taking over; --force if the lead is gone)",
    run: async (args, s) => cmdPromote(await crewVerbDeps(s.io), args),
  },
  {
    name: "reconnect",
    instanceFlag: "lane",
    summary: "a member moved: re-point at its new address without re-enrolling anything",
    run: async (args, s) => cmdReconnect(await crewVerbDeps(s.io), args),
  },
  // The manual, printed out of the binary rather than fetched or read off disk (`cli/docs-embed.ts`
  // says why). Both verbs are read-only and neither draws a terminal view, so `--plain` is moot.
  {
    name: "skill",
    instanceFlag: "lane",
    summary:
      "print the agent-facing brief on Collie (also `collie --skill`), or install the WalkyTalky skill into a harness: install, uninstall, sync, status, print",
    subcommands: [
      {
        name: "install",
        instanceFlag: "lane",
        summary: "write the WalkyTalky skill: `skill install <claude|codex|opencode|pi|gemini|all>`",
        run: (args, s) => cmdSkillInstall(skillDeps(s.io), args),
      },
      {
        name: "uninstall",
        instanceFlag: "lane",
        summary: "remove only the file or block Collie wrote: `skill uninstall <harness|all>`",
        run: (args, s) => cmdSkillUninstall(skillDeps(s.io), args),
      },
      {
        name: "sync",
        instanceFlag: "lane",
        summary:
          "bring every harness on this machine up to this build's skill, as `collie update` does after each update (`--dry-run`, `--json`)",
        run: (args, s) => cmdSkillSync(skillDeps(s.io), args),
      },
      {
        name: "status",
        instanceFlag: "lane",
        summary: "what each target carries now: installed, stale, absent or refused (`--check` answers with the exit code)",
        run: (args, s) => cmdSkillStatus(skillDeps(s.io), args),
      },
      {
        name: "print",
        instanceFlag: "lane",
        summary: "print the text an install writes: `skill print <harness|all|generic>`",
        run: (args, s) => cmdSkillPrint(skillDeps(s.io), args),
      },
    ],
    run(args, s) {
      // A bare `collie skill` (and `collie --skill`) prints the general brief, as it always did. Flags
      // are ignored as before; a word that is no sub-verb gets the usage block.
      const word = args.find((a) => !a.startsWith("-"));
      if (word !== undefined) return cmdSkillVerb(skillDeps(s.io), word, args.slice(args.indexOf(word) + 1));
      const ctx = loadContext(s.io.err);
      return cmdSkill(s.io, collieVersion(ctx.root));
    },
  },
  {
    name: "docs",
    instanceFlag: "lane",
    summary:
      "print an operator page embedded in this binary (no argument lists them, `docs <name>` prints one, `--all` prints every one behind a marker)",
    run: (args, s) => cmdDocs(s.io, args),
  },
  {
    name: "help",
    instanceFlag: "lane",
    summary: "print this help",
    run(_args, s) {
      for (const line of helpText()) s.io.out(line);
      return EXIT.OK;
    },
  },
];

export function findCommand(
  name: string,
  commands: readonly Command[] = COMMANDS,
): Command | undefined {
  return commands.find((c) => c.name === name);
}

/** The one-line usage, naming every non-internal verb. */
export function usageLine(commands: readonly Command[] = COMMANDS): string {
  const names = commands.filter((c) => c.internal !== true).map((c) => c.name);
  return `usage: collie {${names.join("|")}}`;
}

/**
 * The help body, as lines. Commander is told to print exactly this instead of its own layout
 * (`configureHelp({ formatHelp })`), so `collie help`, `collie -h` and `collie --help` are one text
 * with one exit code, and the shape a script may already be grepping does not move.
 */
export function helpText(commands: readonly Command[] = COMMANDS): string[] {
  const lines = [usageLine(commands), ""];
  for (const c of commands) {
    if (c.internal === true) continue;
    lines.push(`  ${c.name.padEnd(12)} ${c.summary}`);
  }
  lines.push("");
  lines.push(`  ${"--plain".padEnd(12)} never draw the terminal view — print the lines a pipe would get`);
  return lines;
}

/**
 * The reflexes every operator has, spelled as the verbs they mean.
 *
 * `collie --version` used to print `error: unknown command \`--version\`` and the usage line — a verb
 * table where `version` exists and `--version` is a typo is a distinction only the implementer cares
 * about. `-V` is the long option's conventional short form; `-v` is left alone, because it is the one
 * a future `--verbose` would want and a flag that changed meaning later is worse than one that never
 * existed.
 *
 * `--skill` is the third of them, and it is here for the same reason: an agent reaching for the brief
 * types the flag spelling as often as the verb, and the two must not answer differently.
 *
 * Only the FIRST argument is rewritten. `collie logs --version` is an argument to `logs`, exactly as
 * every other flag reaching a verb is (`buildProgram` turns commander's own help off, and only
 * `-h`/`--help` are caught, by `helpGuard`), and this must not start guessing at it.
 */
export function normalizeArgv(argv: readonly string[]): readonly string[] {
  const first = argv[0];
  if (first === "--version" || first === "-V") return ["version", ...argv.slice(1)];
  if (first === "--skill") return ["skill", ...argv.slice(1)];
  return argv;
}

/** Feed a commander write (one string, possibly multi-line, usually newline-terminated) to `Io`. */
function emit(sink: (line: string) => void, chunk: string): void {
  const lines = chunk.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) sink(line);
}

/**
 * `collie <verb> --help` prints that verb's usage and runs nothing.
 *
 * Commander's help is off (every flag grammar lives in the verb), so `--help` and `-h` used to reach
 * the verb body as ordinary arguments, and `collie update --help` began a real update (#392). The
 * check sits here, in front of every verb and sub-verb body, so no verb can forget it and none has
 * to know about it. `helpAsked` is decided in {@link run} from the RAW argv, because commander drops
 * the literal `--` before an action sees its arguments, and only an argument before that `--` is a
 * help request (see `asksForHelp`).
 *
 * No verb in the table forwards its arguments to another program, so none is exempt: `logs` reads
 * its one optional argument as a line count, and the `tailscale` calls under `serve` carry fixed
 * arguments of ours. A verb that ever passes the operator's arguments on to a child program must
 * bypass this guard, because there `--help` belongs to that program.
 */
async function helpGuard(
  session: Session,
  helpAsked: boolean,
  name: string,
  summary: string,
  internal: boolean,
  args: readonly string[],
  body: Command["run"],
  usage?: () => readonly string[],
): Promise<number> {
  if (!helpAsked) return body(args, session);
  // A `_` verb is only ever spelled by another Collie (`_apply-update` by `update`), never by
  // a person. A `--help` there means a caller built a wrong argv, so it fails loudly: an update whose
  // second half answered usage with exit 0 would report success with nothing swapped.
  if (internal) {
    session.io.err(`error: \`collie ${name}\` is internal and has no usage; nothing was run`);
    return EXIT.USAGE;
  }
  for (const line of verbUsage(name, summary, usage)) session.io.out(line);
  return EXIT.OK;
}

/**
 * What `collie <words> --help` prints for a row: its own usage, or the table's three lines. One function,
 * so the help guard and `collie console`'s Commands view cannot print two different texts.
 */
export function verbUsage(name: string, summary: string, usage?: () => readonly string[]): readonly string[] {
  if (usage !== undefined) return usage();
  return [`usage: collie ${name} [options]`, "", `  ${summary}`];
}

/**
 * Build the commander program for one invocation. The exit code is not commander's to decide, so
 * every action stashes its verb's return value here and {@link run} reads it back out.
 */
function buildProgram(
  session: Session,
  commands: readonly Command[],
  setCode: (code: number) => void,
  helpAsked: boolean,
): Program {
  const program = new Program();
  program
    .name("collie")
    // Nothing in this process may `process.exit()` — the binary's exit code is `run`'s return value,
    // and a library that exits behind our back would take the 3/4/5 crew codes with it.
    .exitOverride()
    .configureOutput({
      writeOut: (chunk) => emit(session.io.out, chunk),
      writeErr: (chunk) => emit(session.io.err, chunk),
      // Commander's own error prose never reaches the user: every usage error this CLI can produce
      // is written by the code that knows what the operator was reaching for.
      outputError: () => {},
    })
    // The root's help is this file's `helpText`; a subcommand keeps commander's own layout, which
    // nothing has ever pinned.
    .configureHelp({ formatHelp: (cmd) => (cmd === program ? `${helpText(commands).join("\n")}\n` : "") })
    // An unrecognised verb is not commander's error to report — it falls through to the root action
    // below, which names it in the words the shell dispatcher used.
    .allowUnknownOption(true)
    .allowExcessArguments(true)
    .argument("[verb...]")
    .action((verb: string[]) => {
      const name = verb[0];
      if (name !== undefined && name !== "") session.io.err(`error: unknown command \`${name}\``);
      session.io.err(usageLine(commands));
      setCode(EXIT.USAGE);
    });

  for (const c of commands) {
    const leaf = program
      .command(c.name, { hidden: c.internal === true })
      .description(c.summary)
      // Every verb still receives its argv verbatim: the flag grammars live in the verbs (and are
      // pinned there, against fake deps), so commander forwards rather than re-parses. Commander's
      // own help is off for the same reason, so `-h` and `--help` are caught by {@link helpGuard}
      // below, before any verb body runs, and not by commander.
      .allowUnknownOption(true)
      .allowExcessArguments(true)
      .helpOption(false)
      .argument("[args...]");
    if (c.subcommands === undefined) {
      leaf.action(async (args: string[]) => setCode(await helpGuard(session, helpAsked, c.name, c.summary, c.name.startsWith("_"), args, c.run, c.usage)));
      continue;
    }
    // A parent with children: commander matches a child by name, and anything else — including
    // nothing at all — reaches the parent's own action. That action is NOT behind the guard: it is
    // already a usage printer (bare, misspelt or `--help`, it prints its subcommand block and exits
    // 2, and `scripts/collie-cli.test.sh` pins that), so it changes nothing and has nothing to stop.
    leaf.action(async (args: string[]) => setCode(await c.run(args, session)));
    for (const sub of c.subcommands) {
      leaf
        .command(sub.name)
        .description(sub.summary)
        .allowUnknownOption(true)
        .allowExcessArguments(true)
        .helpOption(false)
        .argument("[args...]")
        .action(async (args: string[]) =>
          setCode(await helpGuard(session, helpAsked, `${c.name} ${sub.name}`, sub.summary, c.name.startsWith("_"), args, sub.run, sub.usage)),
        );
    }
  }
  return program;
}

/** The `own` rows that read `--instance` as the lane themselves, by the same full-name rules (ADR 0194). */
const LANE_READERS: ReadonlySet<string> = new Set(["doctor", "door", "api", "mcp"]);

/** Where `--instance` sits in an argv: the value, or the refusal for a missing one. */
type FlagAt = { readonly kind: "none" } | { readonly kind: "flag"; readonly value: string; readonly width: number } | { readonly kind: "empty" };

function flagAt(argv: readonly string[], i: number): FlagAt {
  const arg = argv[i] ?? "";
  if (arg.startsWith("--instance=")) {
    const value = arg.slice("--instance=".length);
    return value === "" || value.startsWith("-") ? { kind: "empty" } : { kind: "flag", value, width: 1 };
  }
  if (arg !== "--instance") return { kind: "none" };
  const value = argv[i + 1];
  return value === undefined || value === "" || value.startsWith("-") ? { kind: "empty" } : { kind: "flag", value, width: 2 };
}

/** The first index at or after `from` that is not a flag: `--instance` skips its value too, `--` stops. */
function skipFlags(argv: readonly string[], from: number): number {
  for (let i = from; i < argv.length; ) {
    const arg = argv[i] ?? "";
    if (arg === "--instance") {
      i += 2;
      continue;
    }
    if (arg === "--" || !arg.startsWith("-")) return i;
    i += 1;
  }
  return argv.length;
}

/** The row of the command table that owns an argv's words, and where its words start. */
export interface RowAt {
  readonly command: Command | undefined;
  readonly sub: Subcommand | undefined;
  /** The index of the first word that belongs to the row (after the sub-verb word, or after the verb word). */
  readonly words: number;
  /** The indexes of the verb word and the sub-verb word: not flags, and never the flag's value. */
  readonly names: readonly number[];
}

/**
 * Find the row that owns `argv`'s words: the verb word and, for a verb with subcommands, the sub-verb
 * word, each found past the flags in front of it (`collie walky --instance collie-x send "text"` is the
 * `walky send` row). An unknown verb is no row; an unknown sub-verb is the verb's own row.
 */
export function locateRow(argv: readonly string[], commands: readonly Command[] = COMMANDS): RowAt {
  const verbAt = skipFlags(argv, 0);
  const command = commands.find((one) => one.name === argv[verbAt]);
  if (command === undefined) return { command, sub: undefined, words: verbAt, names: [] };
  const subAt = skipFlags(argv, verbAt + 1);
  const sub = command.subcommands?.find((one) => one.name === argv[subAt]);
  if (sub === undefined) return { command, sub, words: verbAt + 1, names: [verbAt] };
  return { command, sub, words: subAt + 1, names: [verbAt, subAt] };
}

/** What the early scan found: the args without the flag and its value, or the refusal. */
export type InstanceScan =
  | { readonly ok: true; readonly rest: string[]; readonly value: string | undefined; readonly passOn: boolean }
  | { readonly ok: false; readonly message: string };

/**
 * The early `--instance <full name>` (ADR 0194), read from `argv` by the command table, before any verb
 * runs. In front of the row's words (before the verb word, and between it and the sub-verb word) it is
 * always the lane flag. After them it is read only for a row marked `lane`, up to the first `--`
 * ({@link InstanceFlagRole}): an `own` row reads its words itself, and an `own` row in
 * {@link LANE_READERS} gets a leading flag back after its words (`passOn`); a `words` row and an unknown
 * verb keep their words untouched. A missing value or one that starts with `-` is refused as the empty
 * one; the flag given twice is refused with both values. `--instance=<value>` is taken too.
 */
export function scanInstanceFlag(argv: readonly string[], commands: readonly Command[] = COMMANDS): InstanceScan {
  const at = locateRow(argv, commands);
  const role: InstanceFlagRole = at.sub?.instanceFlag ?? at.command?.instanceFlag ?? "words";
  const passOn = role === "own" && at.command !== undefined && LANE_READERS.has(at.command.name);
  const dd = argv.indexOf("--", at.words);
  const end = role === "lane" ? (dd < 0 ? argv.length : dd) : at.words;
  const values: string[] = [];
  const rest: string[] = [];
  let i = 0;
  for (; i < end; ) {
    const flag: FlagAt = at.names.includes(i) ? { kind: "none" } : flagAt(argv, i);
    if (flag.kind === "empty") return { ok: false, message: NEEDS_A_NAME };
    if (flag.kind === "flag") {
      values.push(flag.value);
      i += flag.width;
      continue;
    }
    rest.push(argv[i] ?? "");
    i += 1;
  }
  rest.push(...argv.slice(i));
  if (passOn) {
    // The verb reads its own flag; a leading one and an own one together are the flag twice.
    const stop = rest.indexOf("--");
    for (let k = 1; k < (stop < 0 ? rest.length : stop); k += 1) {
      const flag = flagAt(rest, k);
      if (flag.kind === "flag") values.push(flag.value);
    }
  }
  const [first, second] = values;
  if (first !== undefined && second !== undefined) {
    return { ok: false, message: `error: --instance is given twice, ${first} and ${second}: give it once.` };
  }
  return { ok: true, rest, value: first, passOn };
}

const NEEDS_A_NAME = "error: --instance needs a name. An instance is named collie, or collie- and a word, for example collie-work.";

/**
 * Applies the early flag: checks the name against this machine's instances, then sets the lane of THE
 * FOLDER of that name, `COLLIE_INSTANCE` and nothing else, in the process environment, so the verb runs
 * as a plain run in that folder runs in 1.31.0. An exported `COLLIE_STATE_DIR` or `COLLIE_PORT` stays
 * and counts as it would there (the folder's `.env` still wins where it sets them). An exported
 * `HERDR_PLUGIN_CONFIG_DIR` that names another folder is refused, with both. A verb that reads the flag
 * itself gets it back after its words. Returns the args, or null after printing the refusal. `run()`
 * puts the environment back afterwards.
 */
function takeInstanceFlag(argv: readonly string[], io: Io): string[] | null {
  const scan = scanInstanceFlag(argv);
  if (!scan.ok) {
    io.err(scan.message);
    return null;
  }
  if (scan.value === undefined) return scan.rest;
  if (scan.passOn) {
    // The verb's own `--instance` is already in `rest`; a leading one goes after the verb words.
    if (scan.rest.some((arg) => arg === "--instance" || arg.startsWith("--instance="))) return scan.rest;
    const dd = scan.rest.indexOf("--");
    const at = dd < 0 ? scan.rest.length : dd;
    return [...scan.rest.slice(0, at), "--instance", scan.value, ...scan.rest.slice(at)];
  }
  const chosen = chooseDoctorInstanceHere(["--instance", scan.value], process.env);
  if (!chosen.ok) {
    io.err(chosen.message);
    return null;
  }
  const name = chosen.instance ?? scan.value;
  let folder: InstanceFolder;
  try {
    folder = folderOnDisk(name, process.env);
  } catch (error) {
    io.err(`error: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
  const injected = process.env.HERDR_PLUGIN_CONFIG_DIR?.trim() ?? "";
  if (injected !== "" && resolve(injected) !== resolve(folder.dir)) {
    io.err(`error: HERDR_PLUGIN_CONFIG_DIR=${injected} names another config folder than --instance ${name} (${folder.dir}). Unset one of them.`);
    return null;
  }
  markFlagLane(name);
  const lane = folder.lane;
  if (lane === null) delete process.env.COLLIE_INSTANCE;
  else process.env.COLLIE_INSTANCE = lane;
  return scan.rest;
}

/**
 * Puts back the one value the early flag changes, `COLLIE_INSTANCE`, as `run()` found it. Only that
 * value: a verb may hand its own process environment on (`_exec-bridge` runs the bridge in this
 * process, after `run()` has returned), and that stays the verb's.
 */
function restoreLane(saved: string | undefined): void {
  if (saved === undefined) delete process.env.COLLIE_INSTANCE;
  else process.env.COLLIE_INSTANCE = saved;
}

export async function run(
  argv: readonly string[],
  io: Io,
  commands: readonly Command[] = COMMANDS,
  isTTY = false,
): Promise<number> {
  const { plain, rest } = takePlainFlag(argv);
  const rendering = renderInputs(process.env, isTTY, plain);
  const rich = wantsRich(rendering);
  let loaded: Ui | null = null;
  const session: Session = {
    io,
    rendering,
    async ui() {
      if (!rich) return null;
      loaded ??= await loadUi();
      return loaded;
    },
  };
  let code: number = EXIT.OK;
  // The flag's lane belongs to this run only: the environment and the mark go back afterwards.
  const saved = process.env.COLLIE_INSTANCE;
  markFlagLane(null);
  const lane = takeInstanceFlag(normalizeArgv(rest), io);
  if (lane === null) return EXIT.USAGE;
  const argvIn = lane;
  // A leading `--` is commander's own "operands follow", so `collie -- update --help` is still a
  // request for the usage of `update`; the scan starts after it.
  const helpAsked = asksForHelp(argvIn[0] === "--" ? argvIn.slice(1) : argvIn);
  const program = buildProgram(
    session,
    commands,
    (c) => {
      code = c;
    },
    helpAsked,
  );
  try {
    await program.parseAsync(argvIn, { from: "user" });
    return code;
  } catch (err) {
    if (err instanceof CommanderError) {
      // Help is output, not a diagnostic: commander has already written it through `writeOut`.
      if (err.code === "commander.helpDisplayed" || err.code === "commander.help") return EXIT.OK;
      io.err(usageLine(commands));
      return EXIT.USAGE;
    }
    io.err(`error: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  } finally {
    if (flagTaken()) restoreLane(saved);
    markFlagLane(null);
  }
}
