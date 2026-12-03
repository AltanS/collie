import { cmdBuild } from "./build.ts";
import { lifecycleDeps, updateDeps } from "./deps.ts";
import { asksForHelp, EXIT, type Io, realIo } from "./io.ts";
import { takePlainFlag } from "./render.ts";
import { cmdApplyUpdate } from "./update.ts";

// The bootstrap. This module is the binary's entry point AND the entry point every from-source
// invocation goes through, and it exists as its own file for exactly one reason:
//
// ── THE BUILD PATH RUNS ON A BARE CHECKOUT ───────────────────────────────────
// `collie build` is what runs `bun install`. So the code that reaches it cannot itself need
// anything `bun install` would have put there. Two callers depend on that, and both are how Collie
// gets onto a machine in the first place:
//
//   * `scripts/collie-ctl.sh` builds the binary from source when the checkout has none — the shape
//     a fresh `herdr plugin install` leaves: no `bin/collie`, no `node_modules` (M6/01).
//   * `crew add` installs a peer by pushing a commit and running that same from-source build there
//     (`cli/remote.ts`'s install leg), on a checkout `git fetch` has JUST advanced — so its
//     `node_modules`, if it has one at all, predates the commit being built.
//     `cli/update.ts` re-execs `bun cli/main.ts _apply-update` for the same reason, on a checkout
//     whose dependency tree is likewise one commit behind.
//
// So: **nothing in this module's static import closure may resolve to a package.** Builtins
// (`node:*`, `bun:*`) and repo-relative files only, transitively — `cli/main.test.ts` walks the
// graph and fails the build if a bare specifier appears anywhere in it. A dependency that is loaded
// through a *dynamic* `import()` is fine, because it is only resolved if that branch runs: that is
// how `web-push` (bridge/push.ts), `qrcode-terminal` (scripts/qr.ts), ink/react (cli/ui/) and — as
// of this file — commander have always been reached.
//
// The verb table, the parser and everything else live in `cli/program.ts`, one dynamic `import()`
// away. The hook verbs (`beacon emit` and its four siblings) are dispatched here too, ahead of it: a
// harness waits for them on every prompt and every tool call, so they load `cli/hook-verbs.ts` and
// not the 500 modules and the parser of the other verbs. `cli/main.test.ts` pins that file's closure. The two verbs above are dispatched here instead, before it, by plain argv inspection. So is
// a third, `_whistle-transcribe`, for a different reason: the bridge spawns it once per dictation
// (bridge/stt/whistle.ts), and the verb table is weight a speech engine's child has no use for. Its
// module is reached by a dynamic `import()` too, so it adds nothing to this file's import closure. The
// local door's self-check child, `_door-probe`, is dispatched here for the same reason.

/**
 * The verbs that must work with no dependencies installed, dispatched from this module rather than
 * from the table in `cli/program.ts`. They are still declared in that table — it is the single
 * declaration, and the usage line is built from it — but this is the path they actually take.
 */
export const BOOTSTRAP_VERBS = ["build", "_apply-update", "_whistle-transcribe", "_door-probe", "_install-lock"] as const;

/**
 * The verb an argv names, for the pre-dispatch. `--plain` is stripped first, exactly as
 * {@link import("./program.ts").run} strips it, so `collie --plain build` is `build`; the flag is
 * left in the argv handed on to commander, which strips it again.
 */
export function bootstrapVerb(argv: readonly string[]): (typeof BOOTSTRAP_VERBS)[number] | null {
  const { rest } = takePlainFlag(argv);
  const verb = rest[0];
  // `build --help` and `_apply-update --help` are help requests, not runs (#392): they go on to the
  // table, whose guard prints the usage. A bare checkout then gets `loadFailure`'s one-liner instead
  // of a build, which is the safe way for that to fail.
  if (asksForHelp(rest.slice(1))) return null;
  return BOOTSTRAP_VERBS.find((v) => v === verb) ?? null;
}

/** The hook verbs: `collie beacon <sub-verb>`. The same names as `HOOK_SUBVERBS` in `cli/hook-verbs.ts`, which this module must not import (`cli/main.test.ts` holds the two equal). */
export const HOOK_SUBVERB_NAMES = ["emit", "hold", "asks", "statusline", "codex-hook"] as const;

/**
 * The hook verb an argv names, or null. Only the exact call a harness makes is taken here:
 * `beacon <sub-verb> [args]`, with `--plain` stripped as {@link bootstrapVerb} strips it. Everything
 * else goes on to the table, which answers it as it always did: a bare `beacon` or a misspelt
 * sub-verb (silent, exit 0), a help request (the guard's usage), a `--` (commander drops that literal
 * before a verb sees its arguments) and a leading `--instance` (the table's own early flag).
 */
export function hookVerb(argv: readonly string[]): (typeof HOOK_SUBVERB_NAMES)[number] | null {
  const { rest } = takePlainFlag(argv);
  if (rest[0] !== "beacon" || rest.includes("--") || asksForHelp(rest.slice(1))) return null;
  return HOOK_SUBVERB_NAMES.find((v) => v === rest[1]) ?? null;
}

/** The one-liner a missing dependency tree gets, instead of a module-resolution stack trace. */
export function loadFailure<TThrown>(err: TThrown): string {
  const message = err instanceof Error ? err.message : String(err);
  return /Cannot find (package|module)/i.test(message)
    ? "error: dependencies are not installed — run `collie build` (or bun install) first"
    : `error: ${message}`;
}

/** `_install-lock` with the real seams, imported on use: the bootstrap closure stays as it is. */
async function runInstallLockVerb(args: readonly string[], io: Io): Promise<number> {
  const [{ cmdInstallLock }, { realExec, realFiles }, { pluginRoot }, { HOST }, { resolveHome }] = await Promise.all([
    import("./install-lock.ts"),
    import("./sys.ts"),
    import("../bridge/root.ts"),
    import("../bridge/host.ts"),
    import("./context.ts"),
  ]);
  const home = resolveHome(process.env);
  return cmdInstallLock(args, { files: realFiles, exec: realExec(process.env, home), now: () => Date.now(), home, root: pluginRoot(), host: HOST, out: io.out });
}

export async function main(argv: readonly string[], io: Io, isTTY = false): Promise<number> {
  switch (bootstrapVerb(argv)) {
    case "build":
      return cmdBuild(lifecycleDeps(io));
    case "_apply-update":
      // Its OWN argv, minus the verb. Since M15/04 `_apply-update` is two verbs under one name —
      // with `--to` it is the detached runner that flips, restarts and verifies — and a bootstrap
      // dispatch that dropped the flags would silently run the other one.
      return await cmdApplyUpdate(updateDeps(io), argv.slice(1));
    case "_whistle-transcribe": {
      const { cmdWhistleTranscribe } = await import("./whistle-transcribe.ts");
      return await cmdWhistleTranscribe(takePlainFlag(argv).rest.slice(1), { io, env: process.env });
    }
    case "_door-probe": {
      // The local door's self-check child (bridge/door/probe.ts): one health request, one line out.
      const { runDoorProbe } = await import("../bridge/door/probe.ts");
      return await runDoorProbe(takePlainFlag(argv).rest[1], io.out);
    }
    case "_install-lock":
      // A crew push's take and release of the member's install lock (`cli/install-lock.ts`).
      return await runInstallLockVerb(takePlainFlag(argv).rest.slice(1), io);
  }
  const hook = hookVerb(argv);
  if (hook !== null) {
    let verbs: typeof import("./hook-verbs.ts");
    try {
      verbs = await import("./hook-verbs.ts");
    } catch (err) {
      io.err(loadFailure(err));
      return EXIT.FAIL;
    }
    return await verbs.runHookVerb(hook, takePlainFlag(argv).rest.slice(2), io);
  }
  let program: typeof import("./program.ts");
  try {
    program = await import("./program.ts");
  } catch (err) {
    io.err(loadFailure(err));
    return EXIT.FAIL;
  }
  return await program.run(argv, io, program.COMMANDS, isTTY);
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2), realIo, process.stdout.isTTY === true);
}
