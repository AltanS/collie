// The mux registry — the SINGLE decision site for "which multiplexer is this collie driving".
//
// Maps a configured mux name to the factory that builds its adapter. Adding a multiplexer is one
// entry in {@link MUX_ADAPTERS} plus its module — never a new branch in a route, a loader or an
// `if (mux === "herdr")` anywhere above this line.
//
// ⚠️ THIS IS NOT THE HARNESS SEAM, AND IT IS NOT THE JOURNAL SEAM. There are three axes in this
// codebase and they must not be conflated or keyed off one another:
//
//   • **harness** (`web/src/lib/harness/registry.ts`) — WHAT RUNS IN A PANE. Block grammars and the
//     send guard for the live mirror: claude, codex, pi, omp.
//   • **journal** (`bridge/journal/registry.ts`) — READING THAT AGENT'S OWN LOG off disk.
//   • **mux** (here) — WHAT OWNS THE PANE. Herdr, tmux, zellij.
//
// A harness is what runs *in* a pane; a mux is what the pane *is*. They cross at exactly one point,
// and it is named rather than assumed: a pane's agent-session reference is a declared mux capability
// (`agentSessionRef`), and the journal axis consumes it. A capability question must never be
// answered by a harness lookup, and a harness question must never be answered by the mux name — do
// that and neither axis is pluggable any more.

import type { BeaconMatcher } from "../beacon/decorate.ts";
import type { HostCandidate, HostProbe } from "./host-candidates.ts";
import { durableMuxFactory } from "./durable/adapter.ts";
import { herdrMuxFactory } from "./herdr/adapter.ts";
import { herdrCoreMuxFactory } from "./herdr-core/adapter.ts";
import { rexMuxFactory } from "./rex/adapter.ts";
import { ternMuxFactory } from "./tern/adapter.ts";
import { tmuxMuxFactory } from "./tmux/adapter.ts";
import { tuiosMuxFactory } from "./tuios/adapter.ts";
import { zellijMuxFactory } from "./zellij/adapter.ts";
import type { MuxAdapter } from "./types.ts";

/**
 * Where a multiplexer lives, in the ADAPTER's own terms.
 *
 * `endpoint` is opaque here on purpose — a socket path for one multiplexer, a server socket name or
 * a session name for another — because the registry that routes to an adapter must not also know
 * how each one addresses itself. It is always LOCAL: a mux adapter never reaches across a machine
 * boundary, and this shape must never grow a host (ADR 0011, ADR 0022).
 */
export interface MuxTarget {
  readonly endpoint: string;
  /** Per-call wall-clock budget. */
  readonly timeoutMs: number;
  /**
   * Adapter-private settings, passed through untouched. The registry never reads a key — an adapter
   * that needs a knob documents it in its own module, and one adapter's key is meaningless to
   * another.
   */
  readonly options: Readonly<Record<string, string>>;
}

/**
 * How an adapter gets built.
 *
 * A factory rather than a constructor so the registry can be a plain list of values — the same
 * property that lets the conformance suite (M10/03) iterate every registered adapter instead of
 * naming them one by one.
 */
export interface MuxAdapterFactory {
  /** The configured name this factory answers to. It IS the registry key — see {@link buildMuxRegistry}. */
  readonly mux: string;
  create(target: MuxTarget): MuxAdapter;
  /**
   * How a beacon's environment markers name one of this adapter's panes (M11/03), or absent when no
   * marker can name one.
   *
   * Two readers use it. The decorator lifts agent identity with it, and only on an adapter that is
   * blind: an adapter that reports the agent and its session from its own wire (Herdr) has a stronger
   * source of truth, and the decorator refuses to wrap it. The hook edges (M56 spec 11) place an edge
   * on a pane with it, on every adapter that has one, Herdr included.
   *
   * It takes the TARGET rather than the built adapter, so it stays symmetric with {@link create} and
   * needs no way to reach inside one. The matcher builds its own transport from the same target,
   * which is safe because every transport in this tree is stateless configuration (a binary path, a
   * socket name) and because the one piece of state a matcher resolves — which session/server it is
   * bound to — is resolved by the same deterministic rule the adapter uses.
   */
  beaconMatcher?(target: MuxTarget): BeaconMatcher;
  /**
   * How long the adapter's `foregroundProcesses` may trail the process that took a pane, in ms, when it
   * answers from its last snapshot rather than a live read. The hook edges (bridge/surface/edges.ts) hold
   * an edge whose pid that read does not name yet for this long, instead of dropping it. Absent: the read
   * is live (Herdr's `pane.process_info`), and such an edge is dropped at once.
   */
  readonly foregroundLagMs?: number;
  /**
   * The adapter's `foregroundProcesses` is a LIVE read of the whole foreground group (Herdr's
   * `pane.process_info`), never a snapshot. Opt in: only an adapter that proves this sets it. It lets a
   * shell in the foreground lift the blind road's refusal of a dead agent's box (bridge/surface/protocol.ts,
   * {@link readsForegroundLive}). Absent: not live, whatever `foregroundLagMs` says.
   */
  readonly foregroundLive?: true;
  /**
   * How this adapter names the multiplexer an endpoint addresses, in ITS own words — a tmux server,
   * a zellij session, a Herdr socket. One short phrase, for {@link describeMux}.
   *
   * It takes the endpoint alone rather than a target, because a description is not a connection:
   * nothing here may spawn, dial or probe. Absent means the endpoint speaks for itself.
   */
  describeTarget?(endpoint: string): string;
  /**
   * The ssh targets this multiplexer already knows about, offered to the operator as candidates for
   * `collie crew add` (ADR 0036 (c)) — or absent when this multiplexer links no machines.
   *
   * **ABSENT IS A REAL ANSWER and it is the tmux and zellij case**: neither one has a machine list
   * at all, so neither one offers candidates, and there is nothing for them to implement. The field's presence is precisely "this multiplexer
   * keeps a list of machines".
   *
   * On the FACTORY and not on the built adapter, because the answer is not a pane question. A
   * {@link MuxAdapter} never sees a host, in any parameter or any return shape (ADR 0022, ADR 0036),
   * and a host list on that interface would put the host axis inside the one seam that must never
   * grow one. It takes a {@link HostProbe} rather than a {@link MuxTarget} for the same reason: this
   * reads the multiplexer's CLIENT-side configuration, which is not addressed by an endpoint.
   *
   * Read-only and total. Collie never writes a multiplexer's own endpoint state, and a provider whose
   * tool is missing or broken returns no candidates rather than throwing — see {@link HostProbe}.
   */
  hostCandidates?(probe: HostProbe): readonly HostCandidate[];
}

/**
 * The multiplexers this build can drive.
 *
 * Herdr is the reference adapter (M10/02); tmux (M10/04) and zellij (M10/05) append one entry each.
 * Deliberately a list of factories and not a map — the map is derived below, so a key can never
 * drift from the factory it points at.
 */
export const MUX_ADAPTERS: readonly MuxAdapterFactory[] = [herdrMuxFactory, ternMuxFactory, tmuxMuxFactory, zellijMuxFactory, tuiosMuxFactory, durableMuxFactory, herdrCoreMuxFactory, rexMuxFactory];

/** One provider's answer, tagged with the multiplexer it came from — the row's source. */
export interface MuxHostCandidates {
  readonly mux: string;
  readonly candidates: readonly HostCandidate[];
}

/**
 * Every registered multiplexer's candidate ssh targets, in registry order.
 *
 * Asked of every factory rather than of the CONFIGURED one, on purpose: the question is "what does
 * this machine already know about other machines", which does not change with the multiplexer Collie
 * happens to be driving. A factory with no {@link MuxAdapterFactory.hostCandidates} is skipped
 * without being called, and a provider whose tool is absent answers with an empty list — so the
 * common case costs nothing and no name is branched on above this line.
 */
export function muxHostCandidates(probe: HostProbe): readonly MuxHostCandidates[] {
  const answers: MuxHostCandidates[] = [];
  for (const factory of MUX_ADAPTERS) {
    if (factory.hostCandidates === undefined) continue;
    const candidates = factory.hostCandidates(probe);
    if (candidates.length > 0) answers.push({ mux: factory.mux, candidates });
  }
  return answers;
}

/**
 * The name a bridge falls back to when its environment carries no `COLLIE_MUX` at all.
 *
 * IT IS NO LONGER THE FIRST-RUN ANSWER, and must not be used as one again (M14/03). Answering
 * "herdr" for an operator who never chose was correct while Herdr was the only adapter and is a
 * silent wrong answer now that there are three: a tmux user's first `collie start` came up mirroring
 * a socket they did not have, and nothing in the logs named the reason. `collie start` now decides
 * out loud and writes the answer down (`cli/mux.ts`), so a supervised bridge reaches this line only
 * when something launched it around that decision — where the last-resort value still has to be one
 * of the registered names.
 */
export const DEFAULT_MUX = "herdr";

/**
 * The env var carrying one adapter's endpoint: `COLLIE_MUX_ENDPOINT_TMUX`, `…_ZELLIJ`, …
 *
 * Per-adapter rather than one shared key, because {@link MuxTarget.endpoint} means something
 * different to each of them — a socket PATH to Herdr, a server socket NAME to tmux — and one key
 * holding two meanings is a key an operator cannot move between muxes without re-reading its docs.
 * Defined here so `bridge/config.ts` and `scripts/mux-probe.ts` derive the same name from the same
 * rule instead of spelling it twice.
 */
export function muxEndpointVar(mux: string): string {
  return `COLLIE_MUX_ENDPOINT_${mux.toUpperCase().replaceAll(/[^A-Z0-9]/gu, "_")}`;
}

/**
 * Build the registry.
 *
 * The map is built FROM each factory's own `mux` field, exactly as the journal and harness
 * registries build theirs, so the key and the thing it resolves to cannot disagree.
 */
export function buildMuxRegistry(
  factories: readonly MuxAdapterFactory[] = MUX_ADAPTERS,
): Record<string, MuxAdapterFactory> {
  return Object.fromEntries(factories.map((factory) => [factory.mux, factory]));
}

/**
 * Whether the multiplexer `mux` reads a pane's foreground live: only a factory that opts in with
 * `foregroundLive: true` (Herdr). Only a live read may prove a shell for the blind road's Enter
 * (bridge/surface/protocol.ts); a factory added later is not live until it says so. A name nothing is
 * registered under reads as not live. Whether the multiplexer has a read at all is the adapter's.
 */
export function readsForegroundLive(registry: Record<string, MuxAdapterFactory>, mux: string | undefined): boolean {
  return factoryFor(registry, mux)?.foregroundLive === true;
}

/**
 * The factory for `mux`, or undefined when nothing is registered under that name.
 *
 * `Object.hasOwn` rather than a truthy lookup, for the reason the journal registry gives: the name
 * arrives from configuration, and an inherited Object.prototype key ("toString", "constructor",
 * "__proto__", …) must not resolve to something that is not a factory.
 */
export function factoryFor(
  registry: Record<string, MuxAdapterFactory>,
  mux: string | undefined,
): MuxAdapterFactory | undefined {
  return mux !== undefined && Object.hasOwn(registry, mux) ? registry[mux] : undefined;
}

/** The multiplexers this build can drive, sorted — for the config surface, the CLI and tests. */
export function muxNames(registry: Record<string, MuxAdapterFactory>): string[] {
  return Object.keys(registry).toSorted();
}

/**
 * Which multiplexer this collie drives and where it looks for it, as one phrase.
 *
 * The bridge prints it once at startup, so `collie logs` answers "what is it driving?" without a
 * second probe — the log used to name a multiplexer only when it could not reach one. Pure: each
 * adapter's own {@link MuxAdapterFactory.describeTarget} words its endpoint, and an unregistered
 * name is described rather than refused, because `createMux` is the site that refuses it.
 */
export function describeMux(
  registry: Record<string, MuxAdapterFactory>,
  mux: string | undefined,
  endpoint: string,
): string {
  const name = mux === undefined || mux === "" ? DEFAULT_MUX : mux;
  const factory = factoryFor(registry, name);
  const where = factory?.describeTarget?.(endpoint) ?? (endpoint.trim() || "its default");
  return `${name} · ${where}`;
}

/**
 * Build the adapter for a configured name, defaulting to {@link DEFAULT_MUX}.
 *
 * Throws on an unknown name, and that is the right shape here rather than the registry's usual
 * "undefined means absent": this runs once at startup off the operator's own configuration, so the
 * only useful outcome of a typo is refusing to start with the valid names in the message. Every
 * other lookup in this file stays total.
 */
export function createMux(
  registry: Record<string, MuxAdapterFactory>,
  mux: string | undefined,
  target: MuxTarget,
): MuxAdapter {
  const name = mux === undefined || mux === "" ? DEFAULT_MUX : mux;
  const factory = factoryFor(registry, name);
  if (factory === undefined) {
    throw new Error(`unknown multiplexer "${name}" — this build drives: ${muxNames(registry).join(", ") || "none"}`);
  }
  return factory.create(target);
}
