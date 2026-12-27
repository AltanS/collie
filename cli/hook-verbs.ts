import { agentProcessOf, type BeaconEmitDeps, readProcessArgs, readProcessInfo, runBeaconEmit } from "./beacon.ts";
import { CODEX_NOTIFY_HARNESS, runCodexNotify } from "./codex-notify.ts";
import { type CodexHookDeps, runCodexHook } from "./codex-hook.ts";
import { loadContext } from "./context.ts";
import { type HoldDeps, netConnect, runBeaconHold } from "./hold.ts";
import { EXIT, type Io } from "./io.ts";
import { cmdBeaconStatusline, runShell, type StatusLineDeps } from "./statusline.ts";
import { realFiles } from "./sys.ts";

// The hook verbs, and nothing else. A harness runs `collie beacon emit` on every prompt, tool and turn
// end, and Claude Code waits for it, so what it costs to start is paid by every session, every time.
// `cli/main.ts` dispatches these five before it loads `cli/program.ts` (the command table, the parser
// and the 60 modules of the other verbs), and `cli/main.test.ts` pins the static import closure of this
// file: no parser library, no `ink`, no `react`, nothing under `cli/ui/`, and none of the update, crew,
// doctor, trick or docs modules. A new import here is a cost on every hook call: weigh it first.
//
// What a verb does is unchanged, byte for byte: the deps below moved here from `cli/program.ts`, which
// imports them back, and `cli/contract-frozen.test.ts` holds the output of every hook verb.

/** The hooks and the statusline never stop for a full name written into COLLIE_INSTANCE (ADR 0194). */
export const HOOK_CONTEXT = { followSlip: true } as const;

/**
 * `beacon emit`: the state dir, the filesystem, stdin, and the AGENT's pid.
 *
 * There is no `Io` in this set, and that is the point — a hook's stdout is injected into the
 * conversation, so the verb has no way to print even by accident. The context's own stderr notes are
 * dropped for the same reason. `process.ppid` is the `claude` process where `sh` execs the command
 * (bash, macOS), and a short-lived dash where it does not, so the pid goes through `agentProcessOf`
 * (probed 2026-08-20, amended for issue 689 — see `cli/beacon.ts`).
 */
export function beaconDeps(): BeaconEmitDeps {
  const agent = agentProcessOf(process.ppid, readProcessInfo);
  return {
    ctx: loadContext(() => {}, HOOK_CONTEXT),
    files: realFiles,
    readStdin: () => Bun.stdin.text(),
    agentPid: agent.pid,
    agentComm: agent.comm,
    uid: process.getuid?.(),
  };
}

/**
 * `beacon codex-hook`: the same world as `beacon emit`, but the agent is found after the payload is
 * read, because Codex's own window must be told from its shared daemon by its arguments, and that
 * costs a process read or two (cli/codex-hook.ts).
 */
export function codexHookDeps(): CodexHookDeps {
  return {
    ctx: loadContext(() => {}, HOOK_CONTEXT),
    files: realFiles,
    readStdin: () => Bun.stdin.text(),
    parentPid: process.ppid,
    readProcess: readProcessInfo,
    readArgs: readProcessArgs,
    uid: process.getuid?.(),
  };
}

/** The statusLine wrapper's world. The run and its stopping rules live in cli/statusline.ts. */
export function statusLineDeps(): StatusLineDeps {
  return {
    ctx: loadContext(() => {}, HOOK_CONTEXT),
    files: realFiles,
    readStdin: () => Bun.stdin.text(),
    uid: process.getuid?.(),
    run: runShell,
  };
}

export function holdDeps(): HoldDeps {
  const agent = agentProcessOf(process.ppid, readProcessInfo);
  return {
    ctx: loadContext(() => {}, HOOK_CONTEXT),
    files: realFiles,
    readStdin: () => Bun.stdin.text(),
    agentPid: agent.pid,
    agentComm: agent.comm,
    uid: process.getuid?.(),
    connect: netConnect,
    print: async (text) => {
      await Bun.write(Bun.stdout, `${text}\n`);
    },
  };
}

/** The sub-verbs a hook runs. A bare `beacon`, or a misspelt one, is not among them: the table answers it. */
export const HOOK_SUBVERBS = ["emit", "hold", "asks", "statusline", "codex-hook"] as const;

export type HookSubverb = (typeof HOOK_SUBVERBS)[number];

/**
 * `beacon asks` is the one hook verb with its own file: it reads the open asks through the Send
 * Protocol's wire modules, and `emit`, `hold`, `statusline` and `codex-hook` have no use for them.
 * Imported on use, so those four never load it.
 */
async function runAsks(): Promise<number> {
  const { asksDeps } = await import("./hook-asks.ts");
  const { runBeaconAsks } = await import("./beacon-asks.ts");
  return await runBeaconAsks(asksDeps);
}

/**
 * Run one hook verb. The result is what `run()` in `cli/program.ts` made of the same call: the verb's
 * code, and for a verb that throws (only the statusLine wrapper's deps can: the others catch inside),
 * one `error:` line and exit 1. `beacon asks` ends the process on its own: a socket or a stdin read
 * still pending would keep it alive past its time limit, so `exit` is a seam, for the tests.
 */
export async function runHookVerb(
  sub: HookSubverb,
  args: readonly string[],
  io: Io,
  exit: (code: number) => void = (code) => process.exit(code),
): Promise<number> {
  try {
    switch (sub) {
      case "emit":
        return await (args[0] === CODEX_NOTIFY_HARNESS ? runCodexNotify(beaconDeps, args.slice(1)) : runBeaconEmit(beaconDeps));
      case "hold":
        return await runBeaconHold(holdDeps);
      case "asks":
        await runAsks();
        exit(EXIT.OK);
        return EXIT.OK;
      case "statusline":
        return await cmdBeaconStatusline(statusLineDeps(), args);
      case "codex-hook":
        return await runCodexHook(codexHookDeps);
    }
  } catch (err) {
    io.err(`error: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.FAIL;
  }
}
