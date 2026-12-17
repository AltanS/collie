import type { JsonObject, JsonValue } from "../json.ts";
import { memberBellAt, memberClipboard, memberPaneProgress, memberPorts } from "../pane-signals-wire.ts";
import { cleanProgramStatus, type ProgramStatus, type RawProgramStatus } from "../mux/program-status.ts";
import { cleanSessionLabel } from "../operator-space-labels.ts";
import { memberMention } from "../mention.ts";
import { memberRelationClaim, resolveRelations } from "../pane-relation.ts";
import { NARROW_VIEW, type SnapshotView } from "../sessions.ts";
import { STATUS_RANK } from "../types.ts";
import { cleanSuggestions, isSuggestionSource, settleSuggestions } from "../suggestions.ts";
import type { PaneWire, ServerSummary, SessionSummary, SnapshotResponse, Suggestion, TabView, WorkspaceView } from "../types.ts";
import { INSTANCE_TOKEN } from "../walky/address.ts";
import type { PeerState } from "./registry.ts";

// The ONE place the lead re-serialises (CREW_PROTOCOL.md §9.2). Everything else a crew link carries
// is proxied byte-for-byte; this file folds N peers' snapshots plus the lead's own into the single
// body `/api/snapshot` answers.
//
// ── WHY THIS FILE IS PURE ────────────────────────────────────────────────────
// It takes a local body, a list of peer contributions and a clock reading, and returns a body. No
// fetch, no timer, no `Bun.serve`, no registry. That is what lets merge.test.ts exercise the three
// states of §10.2 (reachable / unreachable / incompatible) as data rather than as a network, and it
// is the CLAUDE.md testability rule applied to the most consequential function in the crew.
//
// ── THE THREE INVARIANTS IT EXISTS TO HOLD ───────────────────────────────────
//  1. UNREACHABLE IS A VALUE, NEVER AN ERROR (§10.2). Nothing here throws or omits a member. A peer
//     that is down, slow, skewed or refusing becomes a `reachable:false` row with zeroed-nothing —
//     its sessions and panes are still listed, from the last-good body.
//  2. A PEER'S SESSIONS NEVER VANISH (§10.2). The lead renders the last-good snapshot and marks it
//     stale from `lastSeenAt`; a triage list that flickers is worse than one that is honestly stale.
//     Concretely: {@link mergeSnapshot} reads `contribution.body`, which the sweep only ever
//     REPLACES on success and never clears on failure.
//  3. FRESHNESS IS THE LEAD'S RECEIPT TIME (§10.2). `lastSeenAt` comes from `PeerState`, which
//     `PeerClient` stamps from the lead's own clock on every branch. A peer's clock is never read —
//     nothing in this file touches a timestamp that arrived over the wire, and `parsePeerSnapshot`
//     drops the peer's own `ts` on the floor for exactly that reason.
//
// ── AND THE ONE IT HOLDS FOR SOLO ────────────────────────────────────────────
// A solo instance never calls this function. `servers` is optional-and-absent (§11) and the host tag
// is added HERE, not upstream, so with no crew the body that leaves server.ts is the object literal
// it has always been — same keys, same order, same bytes, same ETag.

/**
 * A peer's snapshot, narrowed to what the lead merges.
 *
 * Deliberately NOT `SnapshotResponse`: a peer's `bridge`, `device`, `notifications`, `update` and
 * `ts` are all statements about a link the phone does not have. Taking only the fields the merge
 * uses means a peer cannot contribute a field the lead did not ask for, which is the same discipline
 * `toPaneWire` applies to a pane leaving the bridge.
 *
 * **`workspaces` and `tabs` are among them since the F14 fix, and nothing new goes on the wire for
 * it.** A peer's `/crew/v1/snapshot` has always answered with its own whole browser body, these two
 * lists included; the lead simply threw them away and rendered its own. §9.2 says every session and
 * every pane is host-tagged, and a space and a tab are the two things left that the phone navigates
 * by, so they are read now and tagged the same way.
 */
export interface PeerSnapshotBody {
  readonly sessions: readonly SessionSummary[];
  readonly agents: readonly PaneWire[];
  readonly shellPanes: readonly PaneWire[];
  readonly workspaces: readonly WorkspaceView[];
  readonly tabs: readonly TabView[];
}

/**
 * Sanity caps on one peer's contribution. A peer is a trusted member, but the lead re-serialises its
 * body into every phone poll, so a peer that has gone haywire must not be able to make the lead's
 * snapshot unbounded. Generous enough that no real herd notices: a machine with 500 panes has
 * problems the crew cannot fix.
 */
export const MAX_PEER_PANES = 500;
export const MAX_PEER_SESSIONS = 50;
/** A space or a tab per pane is the worst honest case, so the pane cap is the right order here. */
export const MAX_PEER_WORKSPACES = 500;
export const MAX_PEER_TABS = 500;

/**
 * A peer's `GET /crew/v1/snapshot` body exactly as it arrives off the wire: three lists, none of
 * them checked until {@link parsePeerSnapshot} runs. Named so the parser's input has a contract of
 * its own rather than being `unknown`.
 */
export type PeerSnapshotWire = {
  sessions?: unknown;
  agents?: unknown;
  shellPanes?: unknown;
  workspaces?: unknown;
  tabs?: unknown;
};

/**
 * Coerce a peer's `GET /crew/v1/snapshot` body into {@link PeerSnapshotBody}, or `null` if it is not
 * one at all.
 *
 * **A peer never asserts its own host.** Any `host` field arriving on a session or a pane is
 * stripped here and re-stamped by {@link mergeSnapshot} from the registry key the lead dialled. This
 * is the wire-level half of §4's rule that a member id is minted by the lead and carries no routing
 * information: if a peer could label its panes with another member's id, the phone would address a
 * write to the wrong machine, and the lead would have handed it the address to do so.
 */
export function parsePeerSnapshot(
  value: PeerSnapshotWire | JsonValue | null | undefined,
  linkHost: string | null = null,
): PeerSnapshotBody | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const sessions = Array.isArray(value.sessions) ? value.sessions : null;
  const agents = Array.isArray(value.agents) ? value.agents : null;
  const shellPanes = Array.isArray(value.shellPanes) ? value.shellPanes : null;
  // All three are required. A body missing one is not a partial snapshot to salvage — it is a peer
  // answering something other than a snapshot, and salvaging it would render half a machine.
  if (sessions === null || agents === null || shellPanes === null) return null;
  // The navigator's two lists are ABSENT-MEANS-EMPTY, not required (§7.1's absent-means-closed).
  // A peer that omits them is one whose panes still render — every pane carries its own denormalised
  // `workspaceLabel`/`workspaceNumber`/`tabLabel` — so refusing the whole body over them would trade
  // a missing switcher row for a missing MACHINE, which is invariant 1 exactly backwards.
  const workspaces = Array.isArray(value.workspaces) ? value.workspaces : [];
  const tabs = Array.isArray(value.tabs) ? value.tabs : [];
  // The member's relations are judged again HERE, from its raw claims and by the lead's own resolver
  // (ADR 0204): over this one member first, so the push for its panes (crew/notify.ts) reads the lead's
  // `quietWhenDone`, and over the whole crew again in mergeSnapshot, where a tag may name another machine.
  const [peerAgents, peerShells] = resolveRelations([
    agents.filter(isPaneWire).slice(0, MAX_PEER_PANES).map((p) => untagPane(p, linkHost)),
    shellPanes.filter(isPaneWire).slice(0, MAX_PEER_PANES).map((p) => untagPane(p, linkHost)),
  ]);
  return {
    sessions: sessions.filter(isSessionSummary).slice(0, MAX_PEER_SESSIONS).map(untagSession),
    agents: peerAgents ?? [],
    shellPanes: peerShells ?? [],
    workspaces: workspaces.filter(isWorkspaceView).slice(0, MAX_PEER_WORKSPACES).map(untagWorkspace),
    tabs: tabs.filter(isTabView).slice(0, MAX_PEER_TABS).map(untagTab),
  };
}

/**
 * `servers[].name` for the lead's own entry (§9.2: "operator-chosen label"). A peer is labelled by
 * its `join` member id (`lead.ts`), so the lead's own entry must be a machine label too — never the
 * CREW's name, which is not a member of the roster and would collide visually with every peer's
 * per-machine label (the bug this function fixes).
 *
 * A bare short hostname: everything before the first `.`, so a peer's FQDN doesn't leak the local
 * domain into a label the operator reads as "which machine". An empty `hostname()` (containers, some
 * minimal images) falls back to the member id — still unique, just not as legible.
 */
export function leadLabel(hostname: string, memberId: string): string {
  const short = hostname.split(".")[0];
  return short !== undefined && short !== "" ? short : memberId;
}

/** What the lead knows about one peer at merge time: its health, and its last-good body. */
export interface PeerContribution {
  /** From the registry — the single owner of "what the lead believes about peer X" (M4/03). */
  readonly state: PeerState;
  /** Operator-facing label. Today the member id, which IS the operator's `join` label, slugified. */
  readonly name: string;
  /** The most recent body that parsed, or `null` if none ever has. Never cleared by a failure. */
  readonly body: PeerSnapshotBody | null;
  /**
   * The session the body's untagged panes live in, once the merge narrowed it ({@link narrowedSessionOf}):
   * an unwidened body names no `session` on its panes, so a parent on this member is addressed by this
   * name in another machine's relation (ADR 0204). Absent for a widened body and for a member that
   * publishes no sessions.
   */
  readonly session?: string;
  /**
   * The session the body's `tabs` list belongs to when it is not the member's primary (e.g. replaced
   * by `withSessionTopology`). Absent means the member's primary session.
   */
  readonly tabsSession?: string;
}

/**
 * The view the lead's sweep asks EVERY member for: all of its sessions (M22/06).
 *
 * **The sweep widens and the merge narrows**, and the direction is the point. The phone polls
 * `/api/snapshot` every 1500 ms against a 1200 ms per-member budget (§10.1), so a view the lead does
 * not already hold cannot be fetched inside a request — the lead answers from its cache or it blows
 * the budget. Asking wide once per sweep is what puts a member's second session in that cache at all;
 * before this the sweep asked for one session and a pane in a member's second one was invisible to
 * the phone even with `?h=member&s=<other>`.
 *
 * The cost is bounded by the member's own pane count, and it is zero on a member with one session:
 * {@link narrowPeerBody} strips the widened body back to exactly today's shape for every request
 * that did not ask for more. A member too old to know the parameter ignores it and answers with its
 * primary session, which narrows to itself.
 */
export const SWEEP_VIEW: SnapshotView = { session: undefined, widen: true };

/**
 * One request's view of the crew: what the LEAD serves from its own registry, and what each member's
 * cached body is narrowed to.
 *
 * `?h=` says which machine and `?all=1` says how much of that machine, and this is where the two
 * compose (M22/06). Built by {@link snapshotPlan} and by nobody else, so "how much of which machine"
 * is answered once per request rather than once per list.
 */
export interface SnapshotPlan {
  /** The lead's own share of the answer, for `localSnapshot`. */
  readonly local: SnapshotView;
  /** One member's share, by member id. */
  readonly peer: (memberId: string) => SnapshotView;
}

/**
 * Compose the request's host and its view into a plan.
 *
 * `target` is the member id `host=` named, or `null` for the lead — which is the solo case always,
 * and the case every client that has never heard of `?h=` is in. Then:
 *
 *  - **No host.** The lead answers with the view as asked, and every member stays narrow. That is
 *    today's behaviour and today's bytes, `?all=1` included (`solo-baseline.test.ts`).
 *  - **A member.** That member's cached body carries the view, and the lead falls back to its own
 *    primary session — the request is not about the lead, and the session it named lives on the
 *    member, so resolving it against the LEAD's registry is what used to 404.
 *
 * A member id nobody in this crew holds simply matches no contribution: nothing is widened and
 * nothing is dialled. A host is only ever a registry key (§4).
 */
export function snapshotPlan(target: string | null, asked: SnapshotView): SnapshotPlan {
  if (target === null) return { local: asked, peer: () => NARROW_VIEW };
  return { local: NARROW_VIEW, peer: (memberId) => (memberId === target ? asked : NARROW_VIEW) };
}

/** The plan for a request that asks for nothing: the lead's primary session, every member narrow. */
export const NARROW_PLAN: SnapshotPlan = snapshotPlan(null, NARROW_VIEW);

/**
 * Narrow ONE member's cached widened body to the view a request asked for — the merge's half of
 * M22/06, and the only place a peer body is narrowed at all.
 *
 * The lead's cache holds every session a member has ({@link SWEEP_VIEW}). A request that did not ask
 * to widen must not see them, so the pane lists are cut to one session and the `session` tag comes
 * off with them: `bridge/sessions.ts`'s `widenedPanes` states the invariant this obeys — an
 * unwidened body carries NO `session` key at all, or an untagged pane would mean two different things
 * depending on how the body was built. That is what makes a member with one session produce the body
 * it produced before this spec, byte for byte.
 *
 * Which session, when the request named none: the member's own primary, read off the `sessions` list
 * the member already publishes. An UNTAGGED pane is kept either way — that is what a member too old
 * to widen answers with, and dropping it would lose a whole machine over a missing field, which is
 * this file's invariant 1 exactly backwards. A member that published no sessions at all is left
 * alone for the same reason.
 */
export function narrowPeerBody(body: PeerSnapshotBody | null, view: SnapshotView): PeerSnapshotBody | null {
  if (body === null) return body;
  const named = narrowedSessionOf(body.sessions, view);
  if (named === undefined) return body;
  return { ...body, agents: onlyFrom(body.agents, named), shellPanes: onlyFrom(body.shellPanes, named) };
}

/** One session's panes, with the tag removed — see {@link narrowPeerBody}. */
function onlyFrom(panes: readonly PaneWire[], named: string): PaneWire[] {
  const kept: PaneWire[] = [];
  for (const pane of panes) {
    if (pane.session === undefined) {
      kept.push(pane);
      continue;
    }
    if (pane.session !== named) continue;
    const { session: _narrowed, ...rest } = pane;
    kept.push(rest);
  }
  return kept;
}

/**
 * The one session an unwidened view of a machine shows: the session the request named, else the
 * machine's primary from the `sessions` list it publishes: the flagged one, else the first. The fallback
 * is the registry's own order (primary first, then alphabetical, `SessionRegistry.ordered`), so a member
 * whose summaries predate `isPrimary` still narrows to the session a narrow request would have been
 * served. `undefined` for a widened view (its panes carry their own `session`) and for a machine that
 * publishes no sessions.
 */
export function narrowedSessionOf(sessions: readonly { readonly name: string; readonly isPrimary?: boolean }[], view: SnapshotView): string | undefined {
  if (view.widen) return undefined;
  if (view.session !== undefined && view.session !== "") return view.session;
  return (sessions.find((s) => s.isPrimary === true) ?? sessions[0])?.name;
}

export interface MergeContext {
  /**
   * This collie: its member id and label. Always the first entry in `servers` (§9.2). `mux` is the
   * registry name of the multiplexer it drives (the one `hello` states), absent while it names none.
   * `host` is its own host name (M77 spec 01), absent where the OS gives none.
   */
  readonly self: { readonly id: string; readonly name: string; readonly mux?: string; readonly host?: string };
  readonly peers: readonly PeerContribution[];
  /**
   * The session the lead's own untagged panes live in (an unwidened `local` body names none on its panes):
   * the session the request named, else the lead's primary. Read only to address a parent on the lead
   * from a child on a member (ADR 0204). Absent for a widened `local` body.
   */
  readonly selfSession?: string;
  /**
   * The session `local.tabs` belongs to when the request widened the lead while naming a non-primary
   * ambient session (`?s=<other>&all=1`). Absent means `selfSession`, else the lead's primary session.
   */
  readonly selfTabsSession?: string;
  /** The lead's clock, for its own `lastSeenAt`. Peers' timestamps come from their `PeerState`. */
  readonly now: number;
}

/**
 * `ServerSummary` for one peer — §9.2's shape, exactly, and nothing more.
 *
 * `protocol` is derived rather than stored: `incompatible` when the last call said so, `ok` once the
 * peer has answered a call this build could read (which is precisely "there is a last-good body, or
 * it is answering right now"), `unknown` before that has ever happened. Deriving it means there is
 * no second piece of state that can disagree with `health` about the same peer.
 */
export function serverSummaryFor(c: PeerContribution): ServerSummary {
  const incompatible = c.state.health === "incompatible";
  const protocol: ServerSummary["protocol"] = incompatible
    ? "incompatible"
    : c.state.health === "reachable" || c.body !== null
      ? "ok"
      : "unknown";
  const summary: ServerSummary = {
    id: c.state.memberId,
    name: c.name,
    isLead: false,
    reachable: c.state.health === "reachable",
    protocol,
    lastSeenAt: c.state.lastSeenAt ?? 0,
  };
  // The peer's refusal reason, verbatim (§9.2) — never paraphrased, because the operator's next
  // move is to read it and go fix a version somewhere. Assigned, never conditionally spread: a
  // reachable peer's entry carries no `protocolDetail` key at all.
  if (incompatible && c.state.reason !== null) summary.protocolDetail = c.state.reason;
  // §10.2's presentation split, carried the same way and for the same reason: the registry owns the
  // verdict, this copies it, and an absent key is what an older lead sends and an older phone reads.
  if (c.state.linkState !== undefined) summary.linkState = c.state.linkState;
  // M76: the multiplexer name the member's last status answer carried, banked by the registry.
  // Absent when the member never said (an older build), never an empty string.
  if (c.state.mux !== undefined) summary.mux = c.state.mux;
  // M77 spec 01: the host name the member's last status answer carried, banked the same way. Absent
  // when the member never said, which is how a reader knows to treat it as its own machine.
  if (c.state.host !== undefined) summary.host = c.state.host;
  // Issue #785: which non-primary session's `workspaces` and `tabs` this snapshot carries for this member.
  if (c.tabsSession !== undefined) summary.topologySession = c.tabsSession;
  return summary;
}

/**
 * Fold the lead's own snapshot body and every peer's contribution into the merged body the phone
 * polls (§9.2).
 *
 * Only called when a crew exists. `local` is returned structurally unchanged except for the host tag
 * on its sessions, panes, spaces and tabs, and the added `servers` — `bridge`, `device`,
 * `notifications`, `update` and `ts` are the lead's own statements about the lead and are not merged.
 *
 * **The navigator used to stay lead-local, and that was the bug (F14).** The reasoning was that a
 * space id is only unique per machine and that a pane carries enough denormalised labels to render
 * the home list without one — both true, and neither an argument for DROPPING the peer's rows. The
 * observable result was that a crew of two default Herdr installs showed one space and one tab,
 * because both machines call theirs `w1` and `w1:t1`; the member's space had no row of its own and
 * every count on the surviving row was the lead's. Host-tagging makes `(host, id)` the identity and
 * the collision impossible, which is the same move `host` already makes for a pane.
 */
export function mergeSnapshot(local: SnapshotResponse, ctx: MergeContext): SnapshotResponse {
  const self = ctx.self.id;
  const peers = ctx.peers.toSorted((a, b) => a.state.memberId.localeCompare(b.state.memberId));

  const leadEntry: ServerSummary = {
    id: self,
    name: ctx.self.name,
    isLead: true,
    // The lead is answering this very request, so it is reachable, current and speaking its own
    // protocol by construction. Listing it (§9.2: "the lead's own entry is present too") is what
    // lets the phone render one uniform host list instead of special-casing "here".
    reachable: true,
    protocol: "ok",
    lastSeenAt: ctx.now,
  };
  // Assigned, never conditionally spread: a lead that names no multiplexer carries no `mux` key.
  if (ctx.self.mux !== undefined && ctx.self.mux !== "") leadEntry.mux = ctx.self.mux;
  if (ctx.self.host !== undefined && ctx.self.host !== "") leadEntry.host = ctx.self.host;
  const localPrimary = primarySessionName(local.sessions);
  if (ctx.selfTabsSession !== undefined && ctx.selfTabsSession !== localPrimary) {
    leadEntry.topologySession = ctx.selfTabsSession;
  }
  const servers: ServerSummary[] = [leadEntry, ...peers.map(serverSummaryFor)];

  const sessions: SessionSummary[] = [
    ...local.sessions.map((s) => ({ ...s, host: self })),
    ...peers.flatMap((p) => (p.body?.sessions ?? []).map((s) => Object.assign({}, s, { host: p.state.memberId }))),
  ];

  // The space and tab navigators, host-tagged and unioned — F14. Herdr numbers spaces and tabs PER
  // MACHINE, so two default installs both call theirs `w1` and `w1:t1`. Before this, the lead's own
  // lists were passed through untouched and the peer's rows never appeared at all: the member's
  // space and tab had no row, every count on the surviving row was the lead's, and a crew of two
  // machines with one pane each rendered as one space claiming one pane. The panes routed correctly
  // the whole time, which is why this reads as a counting and rendering fault rather than a link one.
  //
  // The lead's rows keep their order and come first, matching `servers` and `hostRank`; a peer's
  // follow in member-id order, each machine's own ordering preserved inside its block. No id is
  // rewritten — `(host, workspaceId)` is the identity, exactly as `(host, paneId)` already is for a
  // pane, so a pane still joins its space by the id Herdr gave it on the machine it lives on.
  const workspaces: WorkspaceView[] = [
    ...local.workspaces.map((w) => ({ ...w, host: self })),
    ...peers.flatMap((p) => (p.body?.workspaces ?? []).map((w) => Object.assign({}, w, { host: p.state.memberId }))),
  ];
  const tabs: TabView[] = [
    ...local.tabs.map((t) => ({ ...t, host: self })),
    ...peers.flatMap((p) => (p.body?.tabs ?? []).map((t) => Object.assign({}, t, { host: p.state.memberId }))),
  ];

  // Parents and children over the whole crew (ADR 0204): one resolver, after every row has its host, so a
  // tag on one machine finds its parent on another and every `parent` names a row of this answer.
  // A row of an unwidened body names no session, yet a parent on another machine is addressed by its
  // session too (types.ts `PaneRelationParent`): the session each host's untagged rows live in.
  const homeSession = new Map<string, string>();
  if (ctx.selfSession !== undefined) homeSession.set(self, ctx.selfSession);
  for (const p of peers) if (p.session !== undefined) homeSession.set(p.state.memberId, p.session);
  // Which session each host's `tabs` list came from: `tabs` always belongs to one session per machine,
  // never to every session of a widened body, so another session's panes must not be ordered by it.
  const tabsSession = new Map<string, string>();
  const selfTabs = ctx.selfTabsSession ?? ctx.selfSession ?? primarySessionName(local.sessions);
  if (selfTabs !== undefined) tabsSession.set(self, selfTabs);
  for (const p of peers) {
    const owner = p.tabsSession ?? primarySessionName(p.body?.sessions ?? []);
    if (owner !== undefined) tabsSession.set(p.state.memberId, owner);
  }
  const sortCtx: PlaceSortContext = { tabs, self, sessions, homeSession, tabsSession };
  const [crewAgents, crewShells] = resolveRelations([
    placeSorted([
      ...local.agents.map((p) => tag(p, self)),
      ...peers.flatMap((p) => (p.body?.agents ?? []).map((pane) => tag(pane, p.state.memberId))),
    ], sortCtx),
    placeSorted([
      ...local.shellPanes.map((p) => tag(p, self)),
      ...peers.flatMap((p) => (p.body?.shellPanes ?? []).map((pane) => tag(pane, p.state.memberId))),
    ], sortCtx),
  ], { sessionOf: (row) => homeSession.get(row.host ?? self) });
  return {
    ...local,
    workspaces,
    tabs,
    agents: crewAgents ?? [],
    shellPanes: crewShells ?? [],
    sessions,
    servers,
  };
}

function primarySessionName(list: readonly SessionSummary[]): string | undefined {
  return (list.find((s) => s.isPrimary === true) ?? list[0])?.name;
}

interface PlaceSortContext {
  readonly tabs: readonly TabView[];
  readonly self: string;
  readonly sessions: readonly SessionSummary[];
  readonly homeSession: ReadonlyMap<string, string>;
  readonly tabsSession: ReadonlyMap<string, string>;
}

/** Locale order first, with raw code-unit order as a strict tie-breaker so distinct strings never compare equal. */
function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a.localeCompare(b) || (a < b ? -1 : 1);
}

/**
 * The crew's one pane order, by PLACE and never by status (ADR 0063): machine, then session (when
 * widened), then space, then tab, then the pane's position in its tab. `bridge/state-engine.ts`'s
 * `byPlace` is the same rule on one machine; this is it across machines, with the host as the outermost
 * key because `workspaceNumber` is meaningless across hosts (every host has a space 1). The lead sorts
 * first among hosts, matching `servers`, so a solo-shaped herd reads unchanged.
 *
 * Status used to lead this comparator, so a peer's pane that blocked jumped above every lead pane
 * and dropped back when it resumed. A crew list re-sorts on every sweep, which made that jump a
 * poll-rate event under the operator's thumb. Urgency is the phone's mark to paint, not an order.
 *
 * The tab key is the tab's index in the merged `tabs` list for panes that belong to the session `tabs`
 * came from; panes of another session (in a widened body, or before a peer's named-session topology
 * arrives) keep their own arrival tab order instead of inheriting the primary session's tab ranks. A
 * pane from an older peer that sends no `tabPosition` sorts after its tab's positioned panes.
 *
 * TOTALLY ORDERED ON PURPOSE. `(host, session, paneId)` is unique across the crew and `paneId` is the
 * last key, so no two rows can compare equal: a tie is impossible rather than hoped away by a stable sort.
 */
function placeSorted(panes: PaneWire[], { tabs, self, sessions, homeSession, tabsSession }: PlaceSortContext): PaneWire[] {
  const sessionRank = new Map(sessions.map((s, i) => [`${s.host ?? self}\u0000${s.name}`, i]));
  const tabRank = new Map(tabs.map((t, i) => [`${t.host ?? self}\u0000${t.tabId}`, i]));
  const firstSeenTab = new Map<string, number>();
  panes.forEach((p, i) => {
    const sess = typeof p.session === "string" ? p.session : "";
    const tab = typeof p.tabId === "string" ? p.tabId : "";
    const key = `${p.host ?? self}\u0000${sess}\u0000${tab}`;
    if (!firstSeenTab.has(key)) firstSeenTab.set(key, i);
  });
  const rankOfSession = (a: PaneWire, b: PaneWire): number => {
    const sa = typeof a.session === "string" ? a.session : "";
    const sb = typeof b.session === "string" ? b.session : "";
    if (sa === sb) return 0;
    const host = a.host ?? self;
    const ra = sessionRank.get(`${host}\u0000${sa}`) ?? Number.MAX_SAFE_INTEGER;
    const rb = sessionRank.get(`${host}\u0000${sb}`) ?? Number.MAX_SAFE_INTEGER;
    return ra - rb || compareIds(sa, sb);
  };
  const usesHostTabs = (p: PaneWire): boolean => {
    const host = p.host ?? self;
    const owner = tabsSession.get(host);
    if (p.session !== undefined) return owner !== undefined && p.session === owner;
    const home = homeSession.get(host);
    return home === undefined || owner === undefined || home === owner;
  };
  const rankOfTab = (p: PaneWire): number => {
    const host = p.host ?? self;
    const tab = typeof p.tabId === "string" ? p.tabId : "";
    if (usesHostTabs(p)) return tabRank.get(`${host}\u0000${tab}`) ?? Number.MAX_SAFE_INTEGER;
    const sess = typeof p.session === "string" ? p.session : "";
    return firstSeenTab.get(`${host}\u0000${sess}\u0000${tab}`) ?? Number.MAX_SAFE_INTEGER;
  };
  return panes.toSorted(
    (a, b) =>
      hostRank(a, b, self) ||
      rankOfSession(a, b) ||
      a.workspaceNumber - b.workspaceNumber ||
      rankOfTab(a) - rankOfTab(b) ||
      (a.tabPosition ?? Number.MAX_SAFE_INTEGER) - (b.tabPosition ?? Number.MAX_SAFE_INTEGER) ||
      compareIds(a.paneId, b.paneId),
  );
}

/** The lead first, then peers by member id. Never zero for two different hosts. */
function hostRank(a: PaneWire, b: PaneWire, self: string): number {
  const ha = a.host ?? self;
  const hb = b.host ?? self;
  if (ha === hb) return 0;
  if (ha === self) return -1;
  if (hb === self) return 1;
  return compareIds(ha, hb);
}

/** Stamp the host the lead dialled onto a pane. The pane's own claim, if any, was already dropped. */
function tag(pane: PaneWire, host: string): PaneWire {
  return { ...pane, host };
}

/**
 * A peer's session without its own `host` claim. Its `label` (spaces.toml, display-only) is the
 * member's word and reaches the phone as text, so it is kept only as a string and cleaned and capped
 * again by the lead's own rule; anything else is dropped, as an older member sends none.
 */
function untagSession(s: SessionSummary): SessionSummary {
  const { host: _ignored, label, ...rest } = s;
  const clean = typeof label === "string" ? cleanSessionLabel(label) : "";
  return clean === "" ? rest : { ...rest, label: clean };
}

/**
 * A peer's pane without its own `host` claim. Its walky instance token (`PaneWire.instance`) is the
 * member's word and reaches an address (bridge/walky/crew.ts `crewTargets`), so it is kept only as
 * four characters of [a-z0-9]; anything else is dropped, as an older member sends none. Its pin count
 * (`PaneWire.pins`, M90) is a number the phone draws, so it is kept only as a whole number above zero.
 * Why a blocked pane needs a look (`blockedBy`) decides whether the lead and the phone treat it as a
 * question, so it is kept only as `"error"` on a `blocked` pane; anything else is dropped, and the pane
 * is then a plain `blocked`, what an older member sends.
 */
function untagPane(p: PaneWire, linkHost: string | null): PaneWire {
  // `relation` and `quietWhenDone` are the member's own verdict and are dropped: the lead resolves again from
  // the raw `relationClaim`, read again by the lead's own rule (ADR 0204). `unpaned` is kept only as `true`.
  const { host: _ignored, instance, pins, workspaceNamed, blockedBy, programStatus, suggestions, mention, manualUnseen, relationClaim, relation: _relation, quietWhenDone: _quiet, unpaned, paneProgress, ports, lastBellAt, clipboard, ...unsignalled } = p;
  // The pane signals (ADR 0206) are the member's store's output: read again in the shape the lead's own store
  // makes, and dropped otherwise (bridge/pane-signals-wire.ts). An older member sends none of them.
  const base = withMemberSignals(unsignalled, { paneProgress, ports, lastBellAt, clipboard }, linkHost);
  // SAFETY: the claim arrived as JSON off the member's body (`parsePeerSnapshot`) and is read again field by
  // field, by kind, before any of it is kept.
  const claim = memberRelationClaim(relationClaim as JsonValue | undefined);
  const claimed = claim === undefined ? base : { ...base, relationClaim: claim };
  const rest = unpaned === true ? { ...claimed, unpaned: true as const } : claimed;
  // The program's own words (`programStatus`) are the member's text and reach the phone: cleaned again by
  // the lead's own rule (mux/program-status.ts), and dropped when they are not a record.
  const record = memberProgramStatus(programStatus);
  const said = record === undefined ? rest : { ...rest, programStatus: record };
  // The agent's suggested prompts are program text too (ADR 0200): read again as the lead's own rule
  // reads them (bridge/suggestions.ts), and dropped unless the member's agent has settled.
  const suggested = settleSuggestions({ status: p.status, tags: memberSuggestions(suggestions) });
  const suggestedWorded = suggested.length === 0 ? said : { ...said, suggestions: suggested };
  // A file mention's form lands in the person's draft (ADR 0203): kept only in the profile's own shape.
  const form = memberMention(mention);
  const worded = form === undefined ? suggestedWorded : { ...suggestedWorded, mention: form };
  const errored = p.status === "blocked" && blockedBy === "error" ? { ...worded, blockedBy } : worded;
  const tokened = typeof instance === "string" && INSTANCE_TOKEN.test(instance) ? { ...errored, instance } : errored;
  // M98: the space's "named" fact is kept only as a boolean; anything else reads as absent, which is the default.
  const named = typeof workspaceNamed === "boolean" ? { ...tokened, workspaceNamed } : tokened;
  const manual = manualUnseen === true ? { ...named, manualUnseen: true as const } : named;
  return Number.isSafeInteger(pins) && pins !== undefined && pins > 0 ? { ...manual, pins } : manual;
}

/** The four pane-signal fields as a member sent them, before the lead reads them again. */
interface MemberSignalFields {
  readonly paneProgress: PaneWire["paneProgress"];
  readonly ports: PaneWire["ports"];
  readonly lastBellAt: PaneWire["lastBellAt"];
  readonly clipboard: PaneWire["clipboard"];
}

/** `pane` with each member signal field the lead's reading keeps. */
function withMemberSignals<T extends Omit<PaneWire, keyof MemberSignalFields>>(pane: T, fields: MemberSignalFields, linkHost: string | null): T & Partial<MemberSignalFields> {
  const out: T & { -readonly [K in keyof MemberSignalFields]?: MemberSignalFields[K] } = { ...pane };
  // SAFETY: each value arrived as JSON off the member's body (`parsePeerSnapshot`); the readers check its kind.
  const progress = memberPaneProgress(fields.paneProgress as JsonValue | undefined);
  if (progress !== undefined) out.paneProgress = progress;
  // SAFETY: as above.
  const listed = memberPorts(fields.ports as JsonValue | undefined, linkHost);
  if (listed !== undefined) out.ports = listed;
  // SAFETY: as above.
  const bell = memberBellAt(fields.lastBellAt as JsonValue | undefined);
  if (bell !== undefined) out.lastBellAt = bell;
  // SAFETY: as above.
  const copy = memberClipboard(fields.clipboard as JsonValue | undefined);
  if (copy !== undefined) out.clipboard = copy;
  return out;
}

/**
 * A member's status record, read again field by field. The type says `ProgramStatus`, but the bytes came
 * from another machine, so every field is checked for its kind before the one rule cleans it; anything
 * else reads as absent, which is what an older member sends.
 */
function memberProgramStatus(value: ProgramStatus | undefined): ProgramStatus | undefined {
  if (value === undefined || value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { state, kind, msg, progress, app, title } = value;
  if (typeof state !== "string") return undefined;
  const raw: MutableRawProgramStatus = { state };
  if (typeof kind === "string") raw.kind = kind;
  if (typeof msg === "string") raw.msg = msg;
  if (typeof progress === "number") raw.progress = progress;
  if (typeof app === "string") raw.app = app;
  if (typeof title === "string") raw.title = title;
  return cleanProgramStatus(raw);
}

/**
 * A member's suggested prompts, read again entry by entry. The type says `Suggestion[]`, but the bytes came
 * from another machine, so only an array counts, and an entry needs an object with a known `source` and a
 * string `text` before the one rule cleans it (bridge/suggestions.ts); anything else reads as absent, which
 * is what an older member sends.
 */
function memberSuggestions(value: readonly Suggestion[] | undefined): Suggestion[] {
  if (!Array.isArray(value)) return [];
  const claims: Suggestion[] = [];
  // SAFETY: the type is only the wire's claim; each entry is checked below for an object with a string
  // `text` and a known `source` before it is used, and a null entry is skipped.
  for (const entry of value as readonly (Suggestion | null)[]) {
    if (entry === null || typeof entry !== "object") continue;
    const { text, source } = entry;
    if (typeof text !== "string" || typeof source !== "string" || !isSuggestionSource(source)) continue;
    claims.push({ text, source });
  }
  return cleanSuggestions(claims);
}

/** A member's record while {@link memberProgramStatus} reads it. */
type MutableRawProgramStatus = { -readonly [K in keyof RawProgramStatus]: RawProgramStatus[K] };

function untagWorkspace(w: WorkspaceView): WorkspaceView {
  const { host: _ignored, ...rest } = w;
  return rest;
}

function untagTab(t: TabView): TabView {
  const { host: _ignored, ...rest } = t;
  return rest;
}

/**
 * A space row worth rendering. `workspaceId` is what the phone ADDRESSES by and `number` is what the
 * merged list SORTS by within a host, so a row missing either cannot be shown or navigated to and is
 * dropped rather than defaulted into the switcher — the same rule {@link isPaneWire} applies.
 *
 * `repoRoot`/`isWorktree` are not checked: both are optional by design, and absence is already the
 * closed reading ("no repo here"), so a peer that omits them nests nothing rather than being dropped.
 */
function isWorkspaceView(value: JsonValue | undefined): value is JsonValue & WorkspaceView {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const w: JsonObject = value;
  return typeof w.workspaceId === "string" && w.workspaceId.length > 0 && typeof w.number === "number";
}

/** Same rule for a tab, plus the parent it hangs under — an orphan tab has nothing to render into. */
function isTabView(value: JsonValue | undefined): value is JsonValue & TabView {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const t: JsonObject = value;
  return (
    typeof t.tabId === "string" &&
    t.tabId.length > 0 &&
    typeof t.workspaceId === "string" &&
    t.workspaceId.length > 0 &&
    typeof t.number === "number"
  );
}

function isSessionSummary(value: JsonValue | undefined): value is JsonValue & SessionSummary {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const s: JsonObject = value;
  return typeof s.name === "string" && typeof s.reachable === "boolean";
}

function isPaneWire(value: JsonValue | undefined): value is JsonValue & PaneWire {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const p: JsonObject = value;
  // paneId is what the merge sorts by last and what the phone ADDRESSES by, and status is what every
  // triage mark reads; a row missing either cannot be rendered or driven, so it is dropped rather
  // than defaulted into the list.
  return (
    typeof p.paneId === "string" &&
    p.paneId.length > 0 &&
    typeof p.status === "string" &&
    p.status in STATUS_RANK &&
    typeof p.workspaceNumber === "number" &&
    (p.session === undefined || typeof p.session === "string") &&
    (p.tabId === undefined || typeof p.tabId === "string")
  );
}
