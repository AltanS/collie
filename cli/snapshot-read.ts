import { bindIsWildcard } from "../bridge/crew/config.ts";
import { resolveBridgeHost } from "../bridge/config.ts";
import type { CrewFetch } from "../bridge/crew/peer-client.ts";
import { localAuthHeader, readLocalSecret } from "../bridge/local-secret.ts";
import type { CliContext } from "./context.ts";
import type { SnapshotRead } from "./history.ts";
import type { Files } from "./sys.ts";
import type { CrewRuntimeMarker } from "../bridge/crew/staleness.ts";

// One read of THIS bridge's own `/api/snapshot`, for the verbs that run beside the bridge: `collie
// doctor` (its history and restart checks), `collie status` (the sessions block of the census) and,
// `collie sessions`. They all had the same four questions to answer, so they ask one function:
// where did the bridge bind, what credential does a local read carry, how long may it take, and what
// does a silence look like against a refusal.

/** What the read needs from a verb: the context for the bind and the state dir, a file read, a fetch. */
export interface SnapshotReadDeps {
  readonly ctx: Pick<CliContext, "env" | "port" | "stateDir">;
  readonly files: Pick<Files, "read">;
  readonly fetch: CrewFetch;
}

/**
 * What a verb says in place of a read it does not make on a crew member. A member's listener is mutual
 * TLS only and pins its lead, so no plain HTTP read of it succeeds; its sessions are the lead's to show.
 */
export const MEMBER_SESSIONS_SENTENCE = "not read here; this machine is a crew member, and its lead shows its sessions";

/** Long enough for a busy loopback bridge, short enough that a wedged one does not hold a verb. */
export const SNAPSHOT_BUDGET_MS = 3000;

/**
 * The `Authorization` header a read from this host carries: the bridge's local read credential
 * (`<stateDir>/local-secret`, `bridge/local-secret.ts`), and nothing else. With no file on disk (the
 * bridge is down, or older than the credential) the object is empty and the bridge answers as it
 * would any caller with no token. It is never a `Tailscale-User-Login`: that header is an identity
 * claim a caller makes about itself, and this verb is not entitled to make one.
 */
export function localReadHeaders(deps: Pick<SnapshotReadDeps, "ctx" | "files">): Record<string, string> {
  return localAuthHeader(readLocalSecret(deps.ctx.stateDir, (p) => deps.files.read(p)));
}

/**
 * The login a verb shows its own bridge next to the local read credential, or nothing when
 * `COLLIE_TRUSTED_USER` is unset (issue #238, #701). `checkAccess` (bridge/server.ts) runs the
 * Tailscale identity check before the pairing gate, so a read with no login is refused 403 whenever
 * a trusted user is configured without `COLLIE_TRUSTED_USER_OPTIONAL`. The login is an identity, not
 * a secret: the bridge already accepts the header from any caller that reaches its port, so sending
 * it grants nothing new. A loopback exemption is the thing that must NOT be done, because
 * `tailscale serve` dials the bridge from loopback too. With no login configured the header is
 * omitted rather than invented. Every verb that reads its own bridge sends it through this helper.
 */
export function identityHeader(deps: Pick<SnapshotReadDeps, "ctx">): Record<string, string> | undefined {
  const login = deps.ctx.env.COLLIE_TRUSTED_USER ?? "";
  return login === "" ? undefined : { "Tailscale-User-Login": login };
}

/**
 * This bridge's own `/api/snapshot`, as text: its body, its refusal, or silence.
 *
 * The address is the one the bridge BOUND (`resolveBridgeHost`, as `status` probes it), not a
 * hard-wired loopback: a peer sets `COLLIE_HOST` to its tailnet address and never answers on
 * 127.0.0.1, and dialling loopback there would report "the bridge is down" against a bridge that is
 * up. A wildcard bind answers everywhere, so loopback is the right dial for it.
 *
 * A READ, and the only kind of route these verbs ask their own bridge for. `extraHeaders` is for a caller
 * that sends more than {@link identityHeader}. `query` is the
 * query string without its `?` (`collie sessions` asks `sessions=all`).
 */
export async function readOwnSnapshot(
  deps: SnapshotReadDeps,
  options: {
    readonly budgetMs?: number;
    readonly extraHeaders?: Record<string, string>;
    readonly query?: string;
    /** Another read route of the same bridge, with the same local credential. Default `/api/snapshot`. */
    readonly path?: string;
  } = {},
): Promise<SnapshotRead> {
  const host = resolveBridgeHost(deps.ctx.env);
  const dialled = bindIsWildcard(host) ? "127.0.0.1" : host;
  const bracketed = dialled.includes(":") && !dialled.startsWith("[") ? `[${dialled}]` : dialled;
  const query = options.query === undefined || options.query === "" ? "" : `?${options.query}`;
  try {
    const answer = await deps.fetch(`http://${bracketed}:${String(deps.ctx.port)}${options.path ?? "/api/snapshot"}${query}`, {
      signal: AbortSignal.timeout(options.budgetMs ?? SNAPSHOT_BUDGET_MS),
      headers: { ...options.extraHeaders, ...localReadHeaders(deps) },
    });
    if (answer.ok) return { kind: "body", text: await answer.text() };
    return { kind: "refused", status: answer.status };
  } catch {
    return { kind: "silent" };
  }
}

/**
 * The running bridge's own answer to "am I still executing the collie on disk?", read off its
 * snapshot: `update.restartNeeded`, the restart command it spells for its install kind, and
 * `update.current`, the version it booted on. `bridge/update.ts` (`UpdateMonitor.status`) decides
 * the verdict from the files on disk and the executable; the app's restart banner, `collie doctor`,
 * `collie status` and the update's "nothing to take" path all read this one answer.
 *
 * `null` when the read carried no such verdict: a refusal, a silence, a crew member's listener, or a
 * body from a bridge old enough not to report one.
 */
export interface RestartVerdict {
  readonly restartNeeded: boolean;
  readonly restartCommand: string | null;
  /** The version the bridge runs (its `/api/health` `version`, else `update.current`), or null. */
  readonly running: string | null;
}

/**
 * The running version a bridge's `/api/health` body names (`version`, `healthBody` in
 * `bridge/server.ts`), or null for a refusal, a silence, or a body with none. Every bridge of every
 * roll back target answers it at no level; the snapshot's local view carries no version.
 */
export function healthVersionOf(read: SnapshotRead | null): string | null {
  if (read === null || read.kind !== "body") return null;
  let parsed: { version?: string };
  try {
    // SAFETY: the `HealthBody` `bridge/server.ts` serialises, of which only `version` is read. The
    // document is foreign, so the round trip below is the string check (`String(v) === v`).
    parsed = JSON.parse(read.text) as { version?: string };
  } catch {
    return null;
  }
  const version = parsed.version;
  if (version === undefined || version === null || String(version) !== version) return null;
  return version.trim() === "" ? null : version.trim();
}

/**
 * What a bridge RUNS, read the ways a CLI reaches its own bridge on every door kind, with no new
 * exposure: its plain `/api/health` (`version`), else the runtime marker it writes into its own state
 * folder at boot (`crew-runtime.json`, `build`), trusted only when `trusted` says the process it names
 * is still that bridge (`markerTrust` in `cli/sibling-bridges.ts`: this install's binary, started no
 * later than the marker). A marker is never removed, so "the pid lives" alone trusts a reused pid
 * (round 7, point 1). The marker is how the update gate already reads a TLS-only crew member, which
 * serves no plain health (round 6, R2). Every crew bridge writes it, 1.31.0 included; a solo bridge
 * writes none and answers plain health. Null: neither says.
 */
export function runningVersionOf(a: {
  readonly health: SnapshotRead | null;
  readonly marker: CrewRuntimeMarker | null;
  readonly trusted: (marker: CrewRuntimeMarker) => boolean;
}): string | null {
  const answered = healthVersionOf(a.health);
  if (answered !== null) return answered;
  if (a.marker === null || a.marker.build === null || !a.trusted(a.marker)) return null;
  return a.marker.build;
}

/**
 * The verdict off the snapshot (`restartNeeded`, `restartCommand`), with what the bridge runs
 * (`running`, {@link runningVersionOf}); `update.current` only when none was given (a body from the
 * phone's wide view carries it). A bridge whose snapshot this run cannot read (a crew member's
 * listener) but whose running version is known gives a verdict with no signal of its own
 * (`restartNeeded: false`): `bridgeRunsBehind` then decides from the version alone.
 */
export function restartVerdictOf(read: SnapshotRead, running: string | null = null): RestartVerdict | null {
  const unsignalled = running === null ? null : { restartNeeded: false, restartCommand: null, running };
  if (read.kind !== "body") return unsignalled;
  let parsed: RestartWire;
  try {
    // SAFETY: the shape `bridge/server.ts` serialises for `/api/snapshot`, of which only the three
    // `update` fields read here are declared, all optional. A body that disagrees yields no verdict.
    parsed = JSON.parse(read.text.trim() === "" ? "{}" : read.text) as RestartWire;
  } catch {
    return unsignalled;
  }
  const restartNeeded = parsed.update?.restartNeeded;
  if (restartNeeded !== true && restartNeeded !== false) return unsignalled;
  const current = parsed.update?.current ?? "";
  return {
    restartNeeded,
    restartCommand: parsed.update?.restartCommand ?? null,
    running: running ?? (current === "" ? null : current),
  };
}

/** The three fields of `UpdateStatus` (bridge/types.ts) {@link restartVerdictOf} reads off the wire. */
interface RestartWire {
  update?: { restartNeeded?: boolean; restartCommand?: string; current?: string } | null;
}
