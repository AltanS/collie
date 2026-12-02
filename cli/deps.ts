import { HOST } from "../bridge/host.ts";
import { cmdRestart, type LifecycleDeps } from "./lifecycle.ts";
import type { Io } from "./io.ts";
import type { SiblingContext } from "./sibling-bridges.ts";
import { type CliContext, type InstanceFolder, instanceAmbient, loadContext } from "./context.ts";
import type { Ui } from "./render.ts";
import { cmdServe } from "./serve.ts";
import { realLinkFs } from "./link.ts";
import { contextExec, realFiles, realNet, waitReady } from "./sys.ts";
import type { UpdateDeps } from "./update.ts";
import { githubCredential } from "../bridge/update.ts";
import { CrewOpsStore } from "../bridge/crew/ops-store.ts";
import { TrustStore } from "../bridge/crew/trust-store.ts";

// The dependency sets a verb is handed, built from the real seams. They live HERE, and not in the
// dispatcher, because `cli/main.ts` — the bootstrap that must run on a checkout whose `node_modules`
// is missing or stale — needs the two below without pulling in the verb table (and with it
// commander). See the header of `cli/main.ts`.

/**
 * Everything a lifecycle verb needs, resolved once per invocation: the context, the process and
 * filesystem seams, and the clock. Real implementations here; `cli/lifecycle.test.ts` supplies
 * fakes for the same interfaces.
 */
export function lifecycleDeps(
  io: Io,
  ui: Ui | null = null,
  opts: { readonly repairAcl?: boolean; readonly instance?: string; readonly followSlip?: boolean } = {},
): LifecycleDeps {
  // `repairAcl`: only the bridge process may change an access list (M43 spec 04, `cli/context.ts`).
  // `instance`: the lane `collie doctor --instance <name>` chose, and no other verb passes (M71/04).
  // `followSlip`: the bridge start never stops for the one guard's case (ADR 0194, `loadContext`).
  const ctx = loadContext(io.err, { repairAcl: opts.repairAcl === true, instance: opts.instance, followSlip: opts.followSlip === true });
  const deps: LifecycleDeps = {
    ctx,
    io,
    ui,
    exec: contextExec(ctx),
    files: realFiles,
    ready: (port, host) => waitReady(port, host),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    uid: () => process.getuid?.() ?? 0,
    host: HOST,
    // Read-only here: the Windows task is registered on `current` when the install has one.
    link: realLinkFs,
    // The first-run multiplexer question (`cli/mux.ts`), asked through Bun's built-in behind a tty
    // check exactly as `stt setup` and `crew add` guard theirs: a question nobody can answer must
    // refuse legibly rather than read EOF as an answer.
    interactive: process.stdin.isTTY === true,
    prompt: (question) => (process.stdin.isTTY === true ? prompt(question) : null),
    // The front door, over the same resolved context. `start` calls this and tolerates its failure;
    // `collie serve` is the same function plus the `open:` line. `into` mirrors `restart`'s optional
    // `io` (see `LifecycleDeps.serve`) — unused on this plain path, where `start` always passes back
    // the same `io` this object already closes over.
    serve: (into) => Promise.resolve(cmdServe(into === undefined ? deps : { ...deps, io: into })),
    // Read by `start` to say where a multiplexer's machine list and the crew differ (M84/04).
    crew: { store: new TrustStore(ctx.stateDir), ops: new CrewOpsStore(ctx.stateDir) },
    // The running bridge's own restart verdict, off its snapshot, as `collie doctor` and the app's
    // restart banner read it. Imported on first use, for the bootstrap path's sake.
    bridgeVerdict: async () => {
      const { identityHeader, readOwnSnapshot, restartVerdictOf, runningVersionOf } = await import("./snapshot-read.ts");
      const { crewRuntimePath, parseMarker } = await import("../bridge/crew/staleness.ts");
      const reader = { ctx, files: realFiles, fetch: (url: string, init?: RequestInit) => fetch(url, init) };
      const read = await readOwnSnapshot(reader, { extraHeaders: identityHeader({ ctx }) });
      // What it runs: `/api/health` (the local view of the snapshot carries no version), else its
      // runtime marker while it still names its bridge (a crew member's listener serves no plain health;
      // `markerTrust`, round 7 point 1).
      const health = await readOwnSnapshot(reader, { extraHeaders: identityHeader({ ctx }), path: "/api/health" });
      const marker = parseMarker(realFiles.read(crewRuntimePath(ctx.stateDir)));
      const { markerTrust } = await import("./sibling-bridges.ts");
      const { installRootOf } = await import("../bridge/install-lock-file.ts");
      const trusted = markerTrust({ files: realFiles, host: HOST }, installRootOf(ctx.root, HOST));
      return restartVerdictOf(read, runningVersionOf({ health, marker, trusted }));
    },
  };
  return deps;
}

/**
 * One sibling instance as a plain run for it resolves it (`loadContext` over `instanceAmbient` with the
 * folder's lane, as `COLLIE_INSTANCE=<lane> collie <verb>` resolves; not the `--instance` road), quiet:
 * its notes belong to a run of its own. One that does not load is skipped (`null`).
 */
function loadSibling(folder: InstanceFolder): CliContext | null {
  try {
    return loadContext(() => undefined, { ambient: instanceAmbient(process.env, folder.lane) });
  } catch {
    return null;
  }
}

/**
 * `update`'s dependencies: the lifecycle set plus `restart`, injected so the update tests can drive
 * the whole post-pull half without a service manager anywhere near them.
 */
export function updateDeps(io: Io): UpdateDeps {
  const deps = lifecycleDeps(io);
  const net = realNet(githubCredential(deps.ctx.env));
  return {
    ...deps,
    restart: () => cmdRestart(deps),
    // The binary-install path's three extra seams: the symlink writer `current` is flipped with (the
    // same one `collie link` publishes the PATH name through), the two anonymous HTTPS GETs, and the
    // running platform the artifact is chosen by.
    link: realLinkFs,
    net,
    // The other instances of this install, read only, for the lines an update ends on. Imported on
    // first use: the bootstrap path (`cli/main.ts`) must not load the update modules.
    siblings: async (installRoot, a) => {
      const { findSiblingBridges } = await import("./sibling-bridges.ts");
      const { identityHeader, readOwnSnapshot } = await import("./snapshot-read.ts");
      // Its own `/api/health`, read exactly as `bridgeVerdict` reads this instance's: its address, its
      // port, its local read credential (its state folder), the same budget.
      const health = (sibling: SiblingContext) =>
        readOwnSnapshot({ ctx: sibling, files: realFiles, fetch: (url, init) => fetch(url, init) }, { extraHeaders: identityHeader({ ctx: sibling }), path: "/api/health" });
      return findSiblingBridges({ ...deps, load: loadSibling, health }, installRoot, a);
    },
    arch: process.arch,
    // The detached updater's clock, wait and identity (M15/04). Real here; `cli/update.test.ts`
    // drives a 30 s health budget in no time at all by handing over fakes.
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pid: process.pid,
    ppid: process.ppid,
    execPath: process.execPath,
  };
}
