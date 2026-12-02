// React Router data loaders are the data layer — there is intentionally no separate data-fetching
// library. The home/detail routes declare these as `loader`s; polling is just
// `useRevalidator().revalidate()` re-running them (see hooks/use-polling.ts). Each loader keeps the
// last good result in a module cache so a transient fetch failure shows stale-but-present data
// (flagged) instead of flashing empty — i.e. keep-previous-data while a refetch is in flight.
//
// Offline fast path (a PWA should navigate instantly to last-known data): during a KNOWN, escalated
// outage (the shared connection-health store has latched "lost"), a NAVIGATION must not block on a
// fetch that will only time out — it returns cached data immediately (flagged error). A REVALIDATION
// (the poll) must keep really fetching so recovery is discovered and the stale data swapped out. React
// Router never tells a loader which kind of run it is, but the request URL does: a revalidation re-runs
// a loader at the SAME url; a navigation runs it at a DIFFERENT one (see isNavigation below). No timer,
// no flag, no race — and because a navigation aborts any in-flight revalidation, the nav is instant
// even while a poll's doomed fetch is still hanging.

import {
  fetchChat,
  fetchDevices,
  fetchHistory,
  fetchCrew,
  fetchMachines,
  fetchPane,
  fetchPaneWalky,
  fetchPanePins,
  fetchSnapshot,
  isApiErrorStatus,
  isPairingRefusal,
  readFailureKind,
  setPaneSeen,
} from "@/lib/api";
import { mintRequestId } from "@/lib/worktree-name";
import { parseAnsi } from "@/lib/ansi";
import { loadPaneViewPref } from "@/hooks/use-dash-prefs";
import { heldChat, holdChat } from "@/lib/chat-held";
import { EMPTY_CHAT_WINDOW, mergeChat } from "@/lib/chat-window";
import { splitTrickSessions } from "@/lib/tricks/places";
import { syncTricks } from "@/lib/tricks/store";
import { noteUpdateRun } from "./self-update";
import { splitLines } from "@/lib/blocks";
import { type CacheHold, holdCacheReadings } from "@/lib/cache-hold";
import { isLostLatched, type ReadFailureKind, strikeHolds } from "@/lib/connection-health";
import { markLive as markPaneLive, markSavedCopy } from "@/lib/liveness";
import { paneGridOf, settleSessionCapabilities } from "@/lib/mux-capability";
import { ambientSpaces, findPane } from "@/lib/hosts";
import { noteSessionCards } from "@/lib/session-cards";
import { syncHill } from "@/lib/hill/store";
import { syncAgentViews } from "@/lib/agent-view/store";
import {
  loadLastPaneText,
  loadLastSnapshot,
  saveLastPaneText,
  saveLastSnapshot,
} from "@/lib/last-seen";
import { detectNoEchoPrompt } from "@/lib/no-echo";
import { markPollResult } from "@/lib/poll-intent";
import { shareEqual } from "@/lib/share-equal";
import { prefetchPane, takePanePrefetch } from "@/lib/pane-prefetch";
import { clearNotPaired, isNotPaired, markNotPaired, rememberPairingExpiry } from "@/lib/pairing";
import { pairingRefused, wipeDevice } from "@/lib/wipe";
import {
  internScope,
  paneScopeKey,
  type Scope,
  scopeFromUrl,
  scopeKey,
  snapshotKey,
  viewAllFromUrl,
} from "@/lib/scope";
import type {
  AgentView,
  BridgeStatus,
  MuxFault,
  DeviceAuth,
  CrewStatusResponse,
  MachinesResponse,
  PairedDeviceWire,
  PaneHistoryResponse,
  PaneReadResponse,
  PinRow,
  ServerSummary,
  SessionSummary,
  SnapshotResponse,
  TabView,
  TranscriptEntry,
  UpdateInfo,
  WorkspaceView,
} from "@/lib/types";
import type { WalkyRow } from "@/lib/walky";

// A superseded revalidation is aborted via the loader's request.signal; that surfaces as an
// AbortError we must RETHROW so React Router discards the stale run — swallowing it into the
// stale-data/error-banner path would flash a spurious "reconnecting…" on every fast poll.
export function isAbortError<TThrown>(e: TThrown): boolean {
  // `fetch` rejects an aborted request with a DOMException, which is an Error subclass in every
  // engine Collie runs in (and in jsdom) — so an `instanceof Error` test reaches it without having
  // to inspect the shape of an arbitrary thrown value.
  return e instanceof Error && e.name === "AbortError";
}

// The root route's id, paired with rootLoader. Children read its data via
// `useRouteLoaderData(ROOT_ROUTE_ID)`; keeping it a constant means a rename is a single edit, not a
// silent runtime `undefined` from a stale string literal.
export const ROOT_ROUTE_ID = "root";

// The pane route's id, paired with paneLoader. Named for the same reason ROOT_ROUTE_ID is — and used
// by exactly one thing: RootLayout reads this route's data (undefined unless a pane is the active
// route) so the connection bar can date the MIRROR on screen rather than the herd behind it.
export const PANE_ROUTE_ID = "pane";

// The scope a loader run was addressed to — which machine (`?h=`) and which named session (`?s=`),
// read off the request URL. Extracted once per run and threaded into every fetch + cache key, so a
// host OR session switch (a plain URL change picked up by the revalidator) is automatically correct.
// Both absent = the lead's primary session, i.e. today's behaviour on today's URLs.
//
// Free consequence worth naming: because the host rides in the URL, a host switch changes the URL,
// so the nav-vs-revalidate discriminator below already classifies it as a NAVIGATION — the offline
// fast path is correct for it without a special case.
function scopeFromRequest(request?: Request): Scope {
  // Interned, so `data.scope` keeps a STABLE identity across revalidations — it replaces a plain
  // string in React dep arrays and in identity compares, and must not churn on every poll.
  return internScope(scopeFromUrl(request?.url));
}

export interface HomeData {
  bridge: BridgeStatus | undefined;
  /** Why the mux is down, when the bridge named it (a refused token). Absent otherwise. */
  muxFault?: MuxFault;
  /** Per-device authorisation; undefined when the feature is off or not yet known. */
  device: DeviceAuth | undefined;
  agents: AgentView[];
  shellPanes: AgentView[];
  workspaces: WorkspaceView[];
  /** Every machine's workspaces from the snapshot (issue #587), so the herd list folds linked worktrees on peers too. */
  herdWorkspaces?: WorkspaceView[];
  tabs: TabView[];
  /**
   * The trick sessions (M94 slice 03): the panes of `kind: "trick"`, out of `agents` and the Tricks Space out of
   * `workspaces` and `tabs`, in the bridge's order. Optional in the TYPE only, so hand-built fixtures stay
   * valid; every loader return sets it, empty on a body with no trick session.
   */
  trickSessions?: AgentView[];
  /**
   * Whether this view has a hill (M96): the snapshot carries `hillRev`. False on a bridge older than the
   * hill and on a crew member's own scope, where the Dashboard's bar draws no Hill item. Optional in the
   * TYPE only, so hand-built fixtures stay valid.
   */
  hill?: boolean;
  /**
   * Whether the Hill is switched off on this bridge: the snapshot carries `hillOff` (and then no
   * `hillRev`, so `hill` is false). The Hill's route and its row in Settings read it. Optional in the
   * TYPE only, so hand-built fixtures stay valid.
   */
  hillOff?: boolean;
  /**
   * Whether tricks are switched off on this bridge: the snapshot carries `tricksOff`. Settings, Tricks
   * draws the switch from it, the Settings index shows its Tricks row only without it, and Settings, Tricks redirects with it. Optional in the TYPE only, so hand-built fixtures stay valid.
   */
  tricksOff?: boolean;
  /**
   * Whether the hill's store has a list to read for Collie's cards about a trick (M96 spec 14): the
   * snapshot carries `hillRev`, or with the Hill off `trickCardsRev`. A trick card's page with neither has
   * nothing to wait for. Optional in the TYPE only, so hand-built fixtures stay valid.
   */
  trickCards?: boolean;
  /**
   * Whether this bridge runs tricks: the snapshot carries `tricksRev`. `false` is a real answer ("this
   * bridge has none"), which the Settings index needs to draw its list without a Tricks row at once,
   * because the tricks store stays empty for ever on a bridge with none and cannot say so itself.
   * Optional in the TYPE only, so hand-built fixtures stay valid; absent there means "not known".
   */
  tricks?: boolean;
  /** The bridge's session registry (primary-first); empty on a single-session / older bridge. */
  sessions: SessionSummary[];
  /**
   * The crew roster (lead first); EMPTY on a solo bridge, which emits no `servers` at all. Kept as
   * an array rather than `ServerSummary[] | undefined` for the same reason `sessions` is: consumers
   * ask "more than one?" (lib/hosts.ts `isMultiHost`), never "was the key present?".
   */
  servers: ServerSummary[];
  /**
   * The snapshot's own timestamp — the LEAD's clock when it assembled this body. Carried because it
   * is the only sound thing to measure `ServerSummary.lastSeenAt` against, which the lead also stamps
   * (lib/host-health.ts; CREW_PROTOCOL.md §10.2). Measuring a peer's freshness with the phone's clock
   * would measure the skew between two machines instead. `0` on the empty stale shape below, where
   * there are no servers to date anyway.
   */
  ts: number;
  /** The scope this snapshot was fetched for (host + session) — so children don't re-derive it. */
  scope: Scope;
  /**
   * True when this body was WIDENED (`?all=1`): its pane lists hold every Herdr session on the
   * addressed machine, and every pane in them carries its own `session`. False is every view that
   * existed before, where the lists hold one session and no pane names it.
   *
   * Deliberately NOT folded into {@link scope}: a scope is an ADDRESS and this is a breadth. See
   * lib/scope.ts `ALL_PARAM` for the whole argument — the short version is that folding it in would
   * carry it onto every pane URL and split every per-pane cache entry in two.
   */
  viewAll: boolean;
  /** Active notification snooze deadline (epoch ms), or null when not snoozed. */
  snoozedUntil: number | null;
  /** Version / upgrade status for the footer update banner; undefined on an older bridge. */
  update: UpdateInfo | undefined;
  /** True when this render is the last-good snapshot after a failed refresh. */
  error: boolean;
  /** True when the failed refresh was rejected with HTTP 401 or 403. */
  authError: boolean;
  /**
   * What THIS run's own herd read said when it failed (lib/api.ts `readFailureKind`). Absent on a
   * live render, and on a stale one that made no read of its own: the latched navigation fast path,
   * or a cold open that drew the saved copy while its read was still in flight. The poll cadence
   * reads it (hooks/use-polling.ts): only a read that got no answer at all is retried early.
   */
  failure?: ReadFailureKind;
  /**
   * When this herd was actually fetched — set ONLY on a stale render, and only when the write-through
   * cache can date it (lib/last-seen.ts). It is what lets the UI say "last seen 14:32" instead of
   * showing an undated old screen; absent means live data, or stale data we cannot date.
   */
  lastSeenAt?: number;
  /**
   * THE SAVED COPY IS ON SCREEN (M46 spec 10): this herd was drawn from what the phone kept, dated
   * by {@link lastSeenAt}, because the bridge did not answer. True on a cold open before any live
   * answer this page session, and on any failed run once the shared connection clock has latched
   * the outage. A blip between two good polls is NOT this: it keeps the in-session herd undimmed
   * and leaves the connection strip its own escalation. The dashboard dims every row and speaks
   * their status in the past tense while it is set; the next live answer clears it.
   *
   * Optional in the TYPE only, so hand-built fixtures stay valid; every loader return sets it.
   */
  stale?: boolean;
}

export interface PaneData {
  paneId: string;
  /** The scope this pane was fetched in (host + session) — threaded into every read and write, so
   * a reply can never land on the right pane name on the wrong machine. */
  scope: Scope;
  text: string;
  /** True when the buffer was cut off at the requested line count — older scrollback still exists. */
  truncated: boolean;
  /** The same rows with soft wraps undone, when the bridge found a URL the pane split — the mirror
   * hands it to the autolinker so a wrapped URL is one whole link instead of a truncated first
   * fragment. Absent on every pane that needs no repair. */
  logicalText?: string;
  /** The scrollback window this result was fetched with — lets the UI tell a grown fetch from a
   * stale in-flight poll (a "Load older" tap raises this; see growRequestedLines). */
  requestedLines: number;
  /**
   * This result answers a person's Load older (`?purpose=older`, {@link askOlderRows}), not the poll.
   * The mirror adopts only such a result into its frozen display after a tap. Absent on a poll.
   */
  olderRead?: true;
  /** Why a Load older came back without older rows, in the multiplexer's words (PaneReadResponse). */
  olderNote?: string;
  /** Herdr's monotonic revision for `text` — the prompt-select race guard checks against it. 0 on
   * the degraded (stale-text) path, where the guard's fresh fetch will reject a mismatch anyway. */
  revision: number;
  error: boolean;
  /** True when the failed refresh was rejected with HTTP 401 or 403. */
  authError: boolean;
  /** When this mirror was actually fetched — set only on a datable stale render, as on HomeData. */
  lastSeenAt?: number;
  /**
   * The pane's text is the saved copy, under the same rule as {@link HomeData.stale}. The pane view
   * draws the saved-copy notice from it, and nothing on a stale pane may act (M46 spec 11): it is
   * handed down to the pane view for exactly that reading.
   */
  stale?: boolean;
  /**
   * The pane's own row from a herd this phone kept, set only when the pane's read failed. The pane
   * page names the pane from it when the herd it was handed does not hold the pane, which happens
   * with the bridge away: a pane URL never carries the breadth (`?all=1`), and a pane opened from
   * another view's rows has its own address, so the root loader re-runs at an address it may hold no
   * herd for. A missing row is then "not known", never "gone" (see {@link savedPaneRow}).
   */
  savedPane?: AgentView;
  /**
   * The pane's walky talky messages, newest first, each with its receipt (M62), or `null` when the
   * list could not be read (an older bridge, a failed read, a saved copy). It is the cross-check
   * behind the Chat card and the mirror row: an envelope header on a screen is only text until its id
   * is found here (lib/walky.ts). `null` claims nothing either way; an empty list claims "none".
   * Optional in the TYPE only, so hand-built fixtures stay valid.
   */
  walky?: WalkyRow[] | null;
  /**
   * How many times this pane's walky list has been read from the bridge in this page's life (M62). The
   * list KEEPS its identity across a quiet poll, so identity cannot say "the list was read again";
   * this number can. The Chat mark "no log record on this machine" waits for it to advance once
   * (components/walky-log.tsx). A failed read does not count: it answered the old list again.
   */
  walkyReads?: number;
}

// ── THE COLD OPEN (M46 spec 10) ───────────────────────────────────────────────
//
// A phone kills the PWA all the time, so a cold open is the normal case. Before this, the first
// loader run waited for its fetch, and over a dead tunnel that is the whole 10s GET timeout spent on
// the boot splash before the saved herd could draw. Now a NAVIGATION on a page that has not had one
// live answer yet gives its fetch {@link COLD_OPEN_WAIT_MS}: if the bridge has not answered by then
// and the phone kept a copy, the copy draws at once, marked stale, and the poll that already runs
// swaps the live answer in when it comes. With no copy kept, the run waits for its fetch as before.
// Only a navigation, and only before the first live answer: a poll that answered early would start
// its next fetch on top of the one still hanging.

/** How long a cold navigation waits for the bridge before it draws the saved copy instead. */
export const COLD_OPEN_WAIT_MS = 1_500;

let coldOpenWaitMs = COLD_OPEN_WAIT_MS;

/** Whether a live answer (a snapshot or a pane read) has come back on this page. */
let answeredLive = false;

/** Note a live answer. Returns true so it can close a promise chain. */
function markAnsweredLive(): true {
  answeredLive = true;
  return true;
}

const COLD = Symbol("cold-open");

/** The fetch, or {@link COLD} when it has not answered within the cold-open wait. */
function raceColdOpen<T>(work: Promise<T>): Promise<T | typeof COLD> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<typeof COLD>((resolve) => {
    timer = setTimeout(() => resolve(COLD), coldOpenWaitMs);
  });
  return Promise.race([work, wait]).finally(() => clearTimeout(timer));
}

/**
 * Whether a datable cached render IS the saved copy (see {@link HomeData.stale}): before the first
 * live answer of this page, once the outage is latched, or when the read that failed got no answer at
 * all (`outage`, a network failure or the poll deadline; lib/api.ts `readFailureKind`). The last one
 * is the pane's own reading: its read and the herd read fail in the same poll, and whichever lands
 * second must not wait one more poll to say what the first already proved.
 */
function drawnFromSave(lastSeenAt: number | undefined, outage = false): boolean {
  return lastSeenAt !== undefined && (!answeredLive || outage || isLostLatched());
}

/** Test seam: shorten the cold-open wait. */
export function __setColdOpenWait(ms: number): void {
  coldOpenWaitMs = ms;
}

// Keep-previous-data cache is PER-SCOPE: switching host or session must not show the other one's
// herd flagged as stale. Keyed by the NUL-joined (host, session) pair via lib/scope.
const lastSnapshot = new Map<string, SnapshotResponse>();
// When each of those was fetched, so a herd drawn from MEMORY is dated by its own answer (M46 pass 3:
// "as of {time}" on the dashboard, "Showing what was saved at {time}" in the strip).
const lastSnapshotAt = new Map<string, number>();

// A latched navigation skips the network, so retain whether the last real outcome for each scope was
// an auth rejection. Store only rejected scopes; every other real outcome removes the marker.
const authErrorScopes = new Set<string>();

function rememberAuthError(scope: Scope, authError: boolean): void {
  const key = scopeKey(scope);
  if (authError) authErrorScopes.add(key);
  else authErrorScopes.delete(key);
}

function hasAuthError(scope: Scope): boolean {
  return authErrorScopes.has(scopeKey(scope));
}

// A fronting proxy's refusal, which the Sign-in strip answers. The bridge's own pairing refusal is a
// 403 too, but its remedy is the pair screen, not the proxy (ADR 0086): reads need the token, so a cold
// open on an unpaired phone refuses the FIRST snapshot, and that must read as "pair this device".
function isAuthError<TThrown>(error: TThrown): boolean {
  if (isPairingRefusal(error)) return false;
  return isApiErrorStatus(error, 401) || isApiErrorStatus(error, 403);
}

// The URL each loader last RAN for — the nav-vs-revalidate discriminator for the offline fast path (see
// the header comment). Module-scoped so it survives revalidations (the loader re-runs every poll) and
// resets on a full reload — same lifetime as the caches. `lastRootUrl` is enough for the root loader
// because it runs on EVERY navigation (it's the parent of all routes); the pane loader only runs while
// a pane is mounted, so `lastRootUrl` also CLEARS `lastPaneUrl` whenever we're on a non-pane URL — that
// way re-entering the same pane (pane → home → same pane) reads as a fresh navigation, not a poll.
let lastRootUrl: string | undefined;
let lastPaneUrl: string | undefined;

function isPaneUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).pathname.startsWith("/pane/");
  } catch {
    return url.includes("/pane/");
  }
}

// The last reading seen for each pane address, carried from one snapshot to the next by
// {@link holdCacheReadings}. Module state, like the keep-previous-data caches above and for the same
// reason: it is this page's memory of the last good answer, and a reload is entitled to forget it.
let paneCacheHold: CacheHold = new Map();

function toHomeData(
  snap: SnapshotResponse,
  scope: Scope,
  viewAll: boolean,
  error: boolean,
  lastSeenAt?: number,
): HomeData {
  // Where the Collie UPDATE run is, on every snapshot — the self-updater must not reload the bundle
  // out from under a running update, and it must reload once that run is done (M15/05). Stamped here
  // rather than in the card so the hold applies on every route, not only where the card is mounted.
  noteUpdateRun(snap.update?.run?.state);
  // What each session is (M55): filed per (host, session) so a capability anywhere in the app is asked
  // of the session it acts in (lib/session-cards.ts). A snapshot with no card fields files rows that
  // read as today's terminal sessions.
  noteSessionCards(snap.sessions, snap.servers);
  // THE CACHE READING HOLDS ACROSS A POLL THAT ARRIVED WITHOUT ONE (lib/cache-hold.ts). The reading is
  // a measurement, not a field of the pane, and the bridge drops one for a poll on several ordinary
  // paths — a failed `stat`, a harness session id that has not resolved yet, another Herdr session's
  // poll reaping it. Each of those used to unmount the chip for one frame and put it back on the next
  // poll: "cache is blinking". BOTH pane lists are read against the SAME hold and their results are
  // merged into the next one, so a pane that moves between the two lists keeps its reading and a pane
  // in neither list drops it. This runs on the stale path as well, because the same snapshot read
  // twice may not answer twice.
  // THE TRICK SESSIONS (M94 slice 03) leave the herd here, with their Space and tabs, into a list of
  // their own (lib/tricks/places.ts says why). A body with none hands every list back unchanged. A live
  // answer also brings the tricks store to the body's `tricksRev`: no timer of its own, the snapshot's cadence.
  const split = splitTrickSessions({ agents: snap.agents, shellPanes: snap.shellPanes ?? [], workspaces: snap.workspaces ?? [], tabs: snap.tabs ?? [] });
  if (!error) void syncTricks(snap.tricksRev);
  const holdIn = paneCacheHold;
  const agents = holdCacheReadings(holdIn, split.agents);
  const shells = holdCacheReadings(holdIn, split.shellPanes);
  paneCacheHold = new Map([...agents.held, ...shells.held]);
  const home: HomeData = {
    lastSeenAt,
    stale: error && drawnFromSave(lastSeenAt),
    bridge: snap.bridge,
    device: snap.device,
    agents: agents.panes,
    shellPanes: shells.panes,
    // Narrowed to the address the URL is on, for the reason `ambientPanes` narrows the panes drawn
    // beside them: the navigator is a tree of ONE machine, and on a crew the lead's merged body now
    // carries every machine's spaces. A solo body carries no host on any row, so both calls pass
    // everything through by identity and nothing about a solo dashboard changes.
    workspaces: ambientSpaces(split.workspaces, scope, snap.servers),
    herdWorkspaces: split.workspaces,
    tabs: ambientSpaces(split.tabs, scope, snap.servers),
    trickSessions: split.trickSessions,
    hill: snap.hillRev !== undefined,
    hillOff: snap.hillOff === true,
    tricksOff: snap.tricksOff === true,
    trickCards: snap.hillRev !== undefined || snap.trickCardsRev !== undefined,
    tricks: snap.tricksRev !== undefined,
    sessions: snap.sessions ?? [],
    servers: snap.servers ?? [],
    ts: snap.ts ?? 0,
    scope,
    viewAll,
    snoozedUntil: snap.notifications?.snoozedUntil ?? null,
    update: snap.update,
    error,
    authError: error && hasAuthError(scope),
  };
  // Only while the bridge names why its mux is down (a refused token): every other home has no such key.
  if (snap.muxFault !== undefined) home.muxFault = snap.muxFault;
  return home;
}

// Last-known home for a scope, flagged stale — the cached snapshot if we have one, else an empty
// error snapshot. Shared by BOTH the failed-refresh catch and the offline navigation fast path, so the
// two return byte-identical shapes (the UI can't tell "fetch just failed" from "navigated while known-
// offline" — both are "stale-but-present, flagged").
//
// Two tiers, in this order: the module cache (this page's own last good fetch), then the write-through
// on-device store (lib/last-seen.ts over lib/store.ts). The second tier is what a COLD boot reads — a
// killed or discarded PWA has an empty module cache and a failing first fetch, and without it the
// operator gets an empty herd instead of the screen they left. A restored snapshot is promoted into the module cache so
// the rest of this page session behaves exactly as if we had fetched it.
async function staleHome(scope: Scope, viewAll: boolean): Promise<HomeData> {
  // A device the bridge refused for want of pairing draws NOTHING it kept (M46 spec 10, the third
  // state): the wipe has already deleted the store, and the module cache is this page's memory of a
  // herd the phone is no longer entitled to. The pair screen is the whole answer.
  const refused = isNotPaired();
  const key = snapshotKey(scope, viewAll);
  // MEMORY FIRST (M46 pass 3). A herd this page already holds stays exactly as it is, dated by its own
  // answer; the store is read only when memory is empty, which is a cold open or a scope not yet seen.
  const inMemory = refused ? undefined : lastSnapshot.get(key);
  if (inMemory) return toHomeData(inMemory, scope, viewAll, true, lastSnapshotAt.get(key));
  const restored = refused ? null : await loadLastSnapshot(scope, viewAll);
  if (restored) {
    lastSnapshot.set(key, restored.value);
    lastSnapshotAt.set(key, restored.at);
    return toHomeData(restored.value, scope, viewAll, true, restored.at);
  }
  // Nothing cached at all — an outage on a tab that never saw a good snapshot. `error: true` is what
  // keeps this apart from a genuinely empty herd downstream: the empty state is only allowed to say
  // "No agents running" when the bridge really answered (components/agent-list.tsx).
  return {
    lastSeenAt: undefined,
    stale: false,
    bridge: undefined,
    device: undefined,
    agents: [],
    shellPanes: [],
    workspaces: [],
    tabs: [],
    trickSessions: [],
    sessions: [],
    servers: [],
    ts: 0,
    scope,
    viewAll,
    snoozedUntil: null,
    update: undefined,
    error: true,
    authError: hasAuthError(scope),
  };
}

export async function rootLoader({ request }: { request?: Request } = {}): Promise<HomeData> {
  const scope = scopeFromRequest(request);
  // The BREADTH, read off the same URL as the address and kept beside it rather than inside it. It
  // is a home-view concept only: no other loader reads it, and nothing downstream may put it in a
  // pane URL (lib/scope.ts ALL_PARAM).
  const viewAll = viewAllFromUrl(request?.url);
  // Nav-vs-revalidate: a revalidation (poll) re-runs at the SAME url; a navigation runs at a different
  // one. Cold start (lastRootUrl undefined) reads as a navigation too, but the latch gate below is
  // never set that early, so the first run always really fetches (BootSplash + escalation, as today).
  const url = request?.url;
  const isNavigation = lastRootUrl !== url;
  lastRootUrl = url;
  // Leaving a pane clears the pane loader's discriminator so a later return to it reads as a fresh nav.
  if (!isPaneUrl(url)) lastPaneUrl = undefined;

  // Fast path: a navigation during a known, escalated outage returns last-known data INSTANTLY rather
  // than hanging on a doomed fetch. Revalidations fall through and really fetch (so recovery lands and
  // markLive clears the latch → the next run fetches live and replaces the stale herd).
  if (isNavigation && isLostLatched()) return staleHome(scope, viewAll);

  try {
    const fetching = fetchSnapshot(scope, request?.signal, viewAll);
    let snap: SnapshotResponse;
    if (isNavigation && !answeredLive) {
      // The cold open (see COLD_OPEN_WAIT_MS). A fetch that answers after the copy drew still marks
      // the page live, so the next poll's failure is an in-session blip and not a saved copy.
      void fetching.then(
        () => markAnsweredLive(),
        () => false,
      );
      const outcome = await raceColdOpen(fetching);
      if (outcome === COLD) {
        const saved = await staleHome(scope, viewAll);
        if (saved.stale === true) return saved;
        snap = await fetching;
      } else snap = outcome;
    } else snap = await fetching;
    answeredLive = true;
    // The hill reads its list when the snapshot's number moved (lib/hill/store.ts). Live snapshots
    // only: a saved copy's number is as old as the copy, and the store keeps what it last read.
    // With the Hill off, the cards of Collie's own about a trick ride on their own number (spec 14).
    if (snap.hillRev === undefined && snap.trickCardsRev !== undefined) syncHill(snap.trickCardsRev, "tricks");
    else syncHill(snap.hillRev);
    // The agent views are read the same way, on their own number (lib/agent-view/store.ts).
    syncAgentViews(snap.trickViewsRev);
    lastSnapshot.set(snapshotKey(scope, viewAll), snap);
    lastSnapshotAt.set(snapshotKey(scope, viewAll), Date.now());
    // Write-through: the same body, dated, in a store that outlives this page (lib/last-seen.ts).
    saveLastSnapshot(scope, snap, undefined, viewAll);
    rememberAuthError(scope, false);
    return toHomeData(snap, scope, viewAll, false);
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded revalidation — let React Router drop it
    rememberAuthError(scope, isAuthError(e));
    // Keep the last good herd on screen, flagged so the ConnectionBanner can say "reconnecting…".
    return { ...(await staleHome(scope, viewAll)), failure: readFailureKind(e) };
  }
}

// Pane ids are unique only within one session on one machine, so every per-pane cache is keyed by
// the whole (host, session, paneId) triple. The key is built by lib/scope, shared with api.ts's
// ETag cache — the two must not hand-roll the same string.
function paneKey(paneId: string, scope?: Scope): string {
  return paneScopeKey(scope, paneId);
}

const lastPaneText = new Map<string, string>();
// When each of those was fetched, so a mirror drawn from MEMORY is dated by its own answer. Evicted
// with the text it dates.
const lastPaneTextAt = new Map<string, number>();
// Cap the per-pane stale-text cache so it can't grow without bound over a long session of opening
// many panes. Evict the oldest (insertion-order) entry beyond the cap — dumb FIFO is plenty for a
// phone that views one pane at a time.
const PANE_TEXT_MAX = 20;

function rememberPaneText(key: string, text: string, at: number = Date.now()): void {
  lastPaneText.set(key, text);
  lastPaneTextAt.set(key, at);
  if (lastPaneText.size > PANE_TEXT_MAX) {
    const oldest = lastPaneText.keys().next().value;
    if (oldest !== undefined) {
      lastPaneText.delete(oldest);
      lastPaneTextAt.delete(oldest);
    }
  }
}

// The detail view pulls a deeper window than the home snapshot's status reads, so you can scroll
// back through a long exchange. The live tail still follows; scrolling up freezes it (see
// AgentChat). Larger = more scrollback but more bytes per poll — 600 holds several exchanges.
const DETAIL_HISTORY_LINES = 600;
// "Load older" raises the requested window by a step per tap, up to a cap.
//
// The cap is 1000 because HERDR clamps `pane.read` there — silently, and without setting `truncated`.
// Live-probed against a pane holding 6895 lines of scrollback: 999→1000, 1000→1001, 2000→1001,
// 6000→1001. Asking for more than 1000 returns the same 1000 lines, so a higher cap only bought taps
// that fetched nothing new. (The bridge's own MAX_READ_LINES=10000 is the outer guard; this is the
// real ceiling.) If Herdr ever lifts its clamp, raise this to match.
const DETAIL_HISTORY_STEP = 600;
export const DETAIL_HISTORY_MAX = 1000;

// Per-pane requested scrollback, raised by "Load older". Module-scoped so it survives revalidations
// (the loader re-runs on every poll) but resets on a full app reload — mirrors lastPaneText. Bounded
// the same way so a long session of opening many panes can't grow it without bound.
const requestedLines = new Map<string, number>();

/** The scrollback window currently requested for a pane (defaults to the base window). */
export function getRequestedLines(paneId: string, scope?: Scope): number {
  return requestedLines.get(paneKey(paneId, scope)) ?? DETAIL_HISTORY_LINES;
}

/** True while more scrollback can still be requested (below the cap). */
export function canGrowRequestedLines(paneId: string, scope?: Scope): boolean {
  return getRequestedLines(paneId, scope) < DETAIL_HISTORY_MAX;
}

/** Raise the requested scrollback by one step (capped) and return the new value. */
export function growRequestedLines(paneId: string, scope?: Scope): number {
  const next = Math.min(getRequestedLines(paneId, scope) + DETAIL_HISTORY_STEP, DETAIL_HISTORY_MAX);
  requestedLines.set(paneKey(paneId, scope), next);
  if (requestedLines.size > PANE_TEXT_MAX) {
    const oldest = requestedLines.keys().next().value;
    if (oldest !== undefined) requestedLines.delete(oldest);
  }
  return next;
}

/** Reset a pane's requested scrollback back to the base window (used by tests). */
export function resetRequestedLines(paneId?: string, scope?: Scope): void {
  if (paneId === undefined) {
    requestedLines.clear();
    olderAsked.clear();
    return;
  }
  requestedLines.delete(paneKey(paneId, scope));
  olderAsked.delete(paneKey(paneId, scope));
}

// Panes whose next read is a person's Load older (`?purpose=older`). Every other read is the mirror's
// poll, which herdr-core answers from the screen alone: a history read there can hold the pane's keys
// for 25 s, so it reads one only when a person asks (M79 spec 01). The mark stays until a read
// answers, so a revalidation that a newer one superseded does not lose the tap.
const olderAsked = new Set<string>();

/** The pane's next read asks for the rows above the screen: a Load older tap. */
export function askOlderRows(paneId: string, scope?: Scope): void {
  olderAsked.add(paneKey(paneId, scope));
  if (olderAsked.size > PANE_TEXT_MAX) {
    const oldest = olderAsked.values().next().value;
    if (oldest !== undefined) olderAsked.delete(oldest);
  }
}

/**
 * The pane's row from a herd this phone kept: memory first, then the on-device store.
 *
 * Read only for the pane page, and never folded into the herd a view draws: the widened and the
 * narrow body stay apart (a narrow view must not draw a widened herd). What this answers is one
 * question about one pane, "what was it?", from any kept herd that can address it:
 *
 * 1. the herd at the pane's own address, whose rows name neither dimension;
 * 2. the widened herd of the pane's machine, and of its own address, whose rows name their session;
 * 3. on a crew, for a pane on a member's primary session, the lead's merged herd, whose rows name
 *    their machine.
 *
 * A row from a herd at another address counts only when it names the dimension that differs, so a
 * `w1:p1` of one session is never taken for the `w1:p1` of another. `findPane` then matches within
 * the pane's address, as the live lookup does.
 */
async function savedPaneRow(paneId: string, scope: Scope, memoryOnly = false): Promise<AgentView | undefined> {
  const homeHost = internScope({ host: scope.host });
  const lead = internScope({});
  const sources: { scope: Scope; all: boolean; needsSession: boolean; needsHost: boolean }[] = [
    { scope, all: false, needsSession: false, needsHost: false },
    { scope: homeHost, all: true, needsSession: scope.session !== undefined, needsHost: false },
  ];
  if (scope.session !== undefined) sources.push({ scope, all: true, needsSession: true, needsHost: false });
  if (scope.host !== undefined) {
    if (scope.session === undefined) sources.push({ scope: lead, all: false, needsSession: false, needsHost: true });
    sources.push({ scope: lead, all: true, needsSession: scope.session !== undefined, needsHost: true });
  }
  const pick = (snap: SnapshotResponse, source: (typeof sources)[number]): AgentView | undefined => {
    const panes = [...snap.agents, ...(snap.shellPanes ?? [])].filter(
      (p) => (!source.needsSession || p.session !== undefined) && (!source.needsHost || p.host !== undefined),
    );
    return findPane(panes, paneId, scope, snap.servers, snap.sessions);
  };
  for (const source of sources) {
    const held = lastSnapshot.get(snapshotKey(source.scope, source.all));
    const row = held === undefined ? undefined : pick(held, source);
    if (row !== undefined) return row;
  }
  if (memoryOnly) return undefined;
  for (const source of sources) {
    const kept = await loadLastSnapshot(source.scope, source.all);
    const row = kept === null ? undefined : pick(kept.value, source);
    if (row !== undefined) return row;
  }
  return undefined;
}

// Last-known pane payload, flagged degraded — stale text (empty if this pane was never fetched),
// truncated cleared, revision 0 (the prompt-select guard rejects a 0-revision mismatch anyway). Shared
// by the failed-refresh catch and the offline navigation fast path, so both return the same shape.
//
// Same two tiers as staleHome: the module cache, then the write-through on-device mirror that
// survives the page being discarded. A restored mirror is promoted into the module cache.
async function stalePane(paneId: string, scope: Scope, lines: number, outage = false): Promise<PaneData> {
  const key = paneKey(paneId, scope);
  // Refused for want of pairing: no kept text, for the reason staleHome gives.
  const refused = isNotPaired();
  // Memory first, as in staleHome: the store is read only when this page holds no text for the pane.
  const held = refused ? undefined : lastPaneText.get(key);
  const restored = refused || held !== undefined ? null : await loadLastPaneText(scope, paneId);
  const text = refused ? "" : (held ?? restored?.value ?? "");
  const at = held !== undefined ? lastPaneTextAt.get(key) : restored?.at;
  if (text && held === undefined && at !== undefined) rememberPaneText(key, text, at);
  const lastSeenAt = text ? at : undefined;
  const stale = drawnFromSave(lastSeenAt, outage);
  // A saved copy on screen is not a live pane: its dialog buttons and Send go off at once
  // (lib/liveness.ts, M46 spec 11), with no debounce.
  if (stale) markSavedCopy(paneId, scope);
  const savedPane = refused ? undefined : await savedPaneRow(paneId, scope);
  return {
    paneId,
    scope,
    text,
    truncated: false,
    requestedLines: lines,
    revision: 0,
    error: true,
    authError: hasAuthError(scope),
    lastSeenAt,
    stale,
    savedPane,
    // The walky list the pane last had (M62), so a failed mirror read does not turn every card and
    // tagged row back into plain text for one poll. The count stays too: nothing was read again. A
    // device refused for want of pairing is shown no kept message, as it is shown no kept text.
    walky: refused ? null : (lastWalky.get(key) ?? null),
    walkyReads: walkyReadCounts.get(key) ?? 0,
  };
}

// How much of the mirror the check below parses. `detectNoEchoPrompt` reads the last two NON-BLANK
// lines, so 40 gives the same answer as 600 for a fraction of the work on every poll: a prompt with
// 38 blank lines under it is not a terminal blocked waiting for a password.
const NO_ECHO_TAIL_LINES = 40;

/**
 * Whether this mirror is a pane sitting at a password prompt — the ADR 0017 exclusion.
 *
 * Recognition already exists and already changes what Collie SAYS (lib/no-echo.ts); this is the one
 * other thing it changes, and it is a subtraction: a screen the operator is being asked to type a
 * secret into is not written to the browser's store, and whatever was written for that pane earlier is
 * dropped. Note what it is NOT about — the prompt echoes nothing, so there is no secret on the screen
 * to leak. It is about the pane the operator is answering `sudo` in not being kept, and about the next
 * read of that pane never being the one that restores it.
 */
function holdsNoEchoPrompt(text: string): boolean {
  const tail = text.split("\n").slice(-NO_ECHO_TAIL_LINES).join("\n");
  return detectNoEchoPrompt(splitLines(parseAnsi(tail))) !== null;
}

/**
 * Start the read `paneLoader` will need for this pane, from a row's `pointerdown`, so the answer is
 * usually in by the tap's `click` (lib/pane-prefetch.ts). Returns a promise that settles when it is,
 * and never rejects. Nothing starts during a known outage, where the loader answers from its cache
 * without a read. Nothing starts either for a pane with no screen (`paneGrid` false, a durable
 * agent's conversation): the loader makes no mirror read there (`paneLoader`), so a prefetch would be
 * a read that always fails and nobody takes. The pane's Chat is warmed by the loader itself.
 */
export function prefetchPaneData(paneId: string, scope: Scope | undefined): Promise<void> {
  if (isLostLatched()) return Promise.resolve();
  if (!paneGridOf(scope)) return Promise.resolve();
  return prefetchPane(paneId, scope, getRequestedLines(paneId, scope));
}

/** The last list each pane answered, so one failed poll does not turn every card back into plain text. */
const lastWalky = new Map<string, WalkyRow[]>();
/** How many reads of each pane's list the bridge answered, so the screen can tell "read again" from "same list". */
const walkyReadCounts = new Map<string, number>();

/**
 * The pane's walky talky list, or `null` when it could not be read (M62). Never throws: the list is
 * the cross-check for a card and a row style, and a screen that cannot be checked simply draws
 * nothing extra. A failed or superseded poll answers the list the pane last had, so a card does not
 * flicker back to plain text for one bad read; a pane that never had one (an older bridge with no
 * route) stays `null`.
 */
async function readWalky(paneId: string, scope: Scope, signal: AbortSignal | undefined): Promise<WalkyRow[] | null> {
  // A pane on a crew member is read the same way: the lead forwards `?host=` to the member, whose own
  // log answers (CREW_PROTOCOL.md §21). A member that predates walky talky, or one that is down, is a
  // refusal, which lands below as a list that could not be read.
  const key = paneKey(paneId, scope);
  try {
    const fresh = await fetchPaneWalky(paneId, scope, signal);
    // The previous list's own objects wherever nothing changed, so a poll that brought no new message
    // hands the screen the same reference and no card, and no mirror, draws again for it.
    const previous = lastWalky.get(key);
    const rows = previous === undefined ? fresh : shareEqual(previous, fresh);
    lastWalky.set(key, rows);
    walkyReadCounts.set(key, (walkyReadCounts.get(key) ?? 0) + 1);
    return rows;
  } catch {
    return lastWalky.get(key) ?? null;
  }
}

/** The last list of pins each pane answered, so a pane opened again shows its mark before the next read lands (M90). */
const lastPins = new Map<string, PinRow[]>();

/** Forget every list of pins held, for a test: the lists outlive a pane view, so one case's would open the next. */
export function resetPinsForTests(): void {
  lastPins.clear();
}

/** The pins this phone last read for a pane, or `null` when it has not read any. */
export function heldPins(paneId: string, scope: Scope | undefined): PinRow[] | null {
  return lastPins.get(paneKey(paneId, scope)) ?? null;
}

/**
 * The pane's pinned messages, newest first, or `null` when they could not be read now (M90). Never throws: the
 * list is a nicety on a Chat view, and a failed read (an older machine with no route, a pane with no session,
 * a dropped link) leaves the mark as the pane's own `pins` count has it. A good read is kept, so the next
 * visit to the pane starts from it.
 */
export async function readPins(paneId: string, scope: Scope | undefined, signal?: AbortSignal): Promise<PinRow[] | null> {
  try {
    const fresh = await fetchPanePins(scope, paneId, signal);
    const key = paneKey(paneId, scope);
    const previous = lastPins.get(key);
    const rows = previous === undefined ? fresh : shareEqual(previous, fresh);
    lastPins.set(key, rows);
    return rows;
  } catch {
    return null;
  }
}

/**
 * How long a switch waits for the new pane's first page of Chat, at most, counted from the start of the
 * switch. The read starts with the pane's own and the two run side by side, so on a healthy link this adds
 * nothing; past it the pane opens without the page and the Chat body asks for it itself, with its pending
 * bars after their own short delay.
 */
export const CHAT_WARM_WAIT_MS = 600;

/**
 * Read the first page of a pane's Chat while a switch to it is still pending, and keep it (lib/chat-held.ts).
 * The router leaves the old screen up until the loader answers, so the new pane's Chat body is built with
 * its thread in hand and the first frame draws it; a switch has no frame with an empty reading area.
 *
 * Only for a pane the phone knows has a thread (the snapshot said it holds a session), only while Chat is the
 * device's choice, and only when no window is held for it already: a revisit starts from the held one and the
 * Chat body's own read asks what changed since. It reads nothing for a pane the snapshot does not name (a
 * pane just created has no thread yet) and never throws.
 */
/**
 * Opening a pane is looking at it, and a look clears its unseen mark. A read clears only a mark the pane got by
 * itself: one a person set by hand ("Mark as unseen", `manualUnseen`) stays until a write (ADR 0201), so a
 * client that reads its open pane on every poll keeps it. So the open of such a pane marks it seen through
 * the route, once per open. A device that may not write, or a refusal, leaves the mark; nothing waits on it.
 */
async function clearHandMark(paneId: string, scope: Scope): Promise<void> {
  const row = await savedPaneRow(paneId, scope, true);
  if (row?.manualUnseen !== true) return;
  try {
    await setPaneSeen(paneId, true, scope, mintRequestId());
  } catch {
    // An older bridge with no route; its read cleared the mark already.
  }
}

async function warmChat(paneId: string, scope: Scope, signal: AbortSignal | undefined): Promise<void> {
  if (loadPaneViewPref() !== "chat") return;
  const row = await savedPaneRow(paneId, scope, true);
  if (row === undefined || row.kind === "shell" || row.hasSession !== true) return;
  const address = paneKey(paneId, scope);
  if (heldChat(address, row.instance) !== null) return;
  try {
    const answer = await fetchChat(paneId, {}, scope, signal, { seen: false });
    holdChat(address, row.instance, mergeChat(EMPTY_CHAT_WINDOW, answer));
  } catch {
    // The Chat body asks again on its own and says what it finds; a failed warm-up draws nothing.
  }
}

/**
 * A warm-up that is counted as done once it settles or {@link CHAT_WARM_WAIT_MS} after it began, whichever is
 * first. The limit runs from the start, beside the mirror's read, so a slow mirror and a slow page cost the
 * slower of the two, and the page never adds its whole wait on top of the mirror's.
 */
function warmWithinLimit(warming: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CHAT_WARM_WAIT_MS);
  });
  return Promise.race([warming, limit]).finally(() => clearTimeout(timer));
}

export async function paneLoader({
  params,
  request,
}: {
  params: { paneId?: string };
  request?: Request;
}): Promise<PaneData> {
  const { paneId } = params;
  // The route is `/pane/:paneId`, so a missing param means a misconfigured route, not a user state
  // — fail loudly to the error boundary rather than fetching `/api/pane/` and rendering an empty pane.
  if (!paneId) throw new Error("paneLoader: missing :paneId route param");
  const scope = scopeFromRequest(request);
  const key = paneKey(paneId, scope);
  const lines = getRequestedLines(paneId, scope);
  // Nav-vs-revalidate, as in rootLoader. `lastPaneUrl` also flips to undefined whenever rootLoader sees
  // a non-pane URL, so opening a pane (even one just left) reads as a navigation, and polling within it
  // (same URL) reads as a revalidation.
  const url = request?.url;
  const isNavigation = lastPaneUrl !== url;
  lastPaneUrl = url;

  // Fast path: navigating to a pane during a known, escalated outage shows its last-known mirror (or an
  // empty degraded pane if never visited) INSTANTLY — never a 10s hang on a fetch that can't land.
  if (isNavigation && isLostLatched()) return stalePane(paneId, scope, lines);
  if (isNavigation) void clearHandMark(paneId, scope);

  // A PANE WITH NO SCREEN HAS NO MIRROR TO READ (ADR 0099 point 9). Its machine answers a mirror read
  // with a refusal, which this loader would turn into a degraded pane on every poll: the connection
  // bar flickering, the composer locked for want of text, the saved-copy rules reading an empty
  // screen as an outage. So no read is made. What the pane IS comes from the snapshot, and its
  // conversation from the Chat read, so this answers an empty, healthy mirror. The pane counts as live
  // while the bridge is not known to be lost (lib/liveness.ts), which is what its Chat reads and its
  // controls ask. Decided by the machine's own declaration, so a bridge that has not said no is read.
  // A cold open in a named session can run before the root loader filed that session's card.
  if (isNavigation) await settleSessionCapabilities(scope);
  // The pane's first page of Chat, read beside the mirror (see warmChat).
  const chatWarm = isNavigation ? warmWithinLimit(warmChat(paneId, scope, request?.signal)) : undefined;
  if (!paneGridOf(scope)) {
    markPaneLive(paneId, Date.now(), scope);
    markPollResult(false);
    const walky = await readWalky(paneId, scope, request?.signal);
    await chatWarm;
    return {
      paneId,
      scope,
      text: "",
      truncated: false,
      requestedLines: lines,
      revision: 0,
      error: false,
      authError: false,
      stale: false,
      walky,
      walkyReads: walkyReadCounts.get(key) ?? 0,
    };
  }

  // The walky list is asked beside the mirror, not after it: the two reads share the poll's deadline.
  const walkyRead = readWalky(paneId, scope, request?.signal);
  try {
    // On a 304 fetchPane returns the cached body, so `read.text` is populated either way; the
    // `?? lastPaneText` is just belt-and-suspenders. Both paths are a success (not the error
    // branch) so the connection bar doesn't flicker on an unchanged poll.
    // A navigation takes the read the row's `pointerdown` already started, when one is fresh
    // (lib/pane-prefetch.ts). That read left the pane's unseen mark alone, so the seen read follows
    // it, once it is in: by then the ETag cache holds its body and the bridge answers a 304. Nothing
    // waits on it. A poll never takes a prefetched read.
    const older = olderAsked.has(key);
    const prefetched = isNavigation && !older ? takePanePrefetch(paneId, scope, lines) : undefined;
    if (prefetched) {
      const markSeen = () => fetchPane(paneId, lines, scope).catch(() => {});
      void prefetched.then(markSeen, markSeen);
    }
    const reading = prefetched ?? fetchPane(paneId, lines, scope, request?.signal, { older });
    let read: PaneReadResponse;
    if (isNavigation && !answeredLive) {
      // The cold open, as in rootLoader: a pane opened straight from a killed PWA draws its saved
      // text at once when the bridge is slow to answer.
      void reading.then(
        () => markAnsweredLive(),
        () => false,
      );
      const outcome = await raceColdOpen(reading);
      if (outcome === COLD) {
        const saved = await stalePane(paneId, scope, lines);
        if (saved.stale === true) return saved;
        read = await reading;
      } else read = outcome;
    } else read = await reading;
    answeredLive = true;
    const text = read.text || lastPaneText.get(key) || "";
    // THE "IS THE SCREEN STILL MOVING" SIGNAL, taken at the one place that can honestly answer it.
    //
    // A 304 is the bridge saying the mirror is byte-identical, which is exactly "unchanged". The
    // text compare behind it is not redundant: a bridge that serves no ETag would otherwise report
    // every poll as a change and the burst would never end. Read BEFORE the write-through below,
    // since `rememberPaneText` is what makes this text the previous one.
    //
    // The cadence consumes it (hooks/use-polling.ts): a mirror that keeps moving is one the operator
    // is watching move.
    markPollResult(read.notModified !== true && text !== lastPaneText.get(key));
    await chatWarm;
    rememberPaneText(key, text);
    // Write-through, EXCEPT while the pane is asking for a secret — see holdsNoEchoPrompt (ADR 0017).
    // The drop is the wipe's session-text subset for this one pane (lib/wipe.ts, M46 spec 02): its
    // stored mirror and its draft, never the token.
    if (holdsNoEchoPrompt(text)) void wipeDevice("password", { scope, paneId });
    else saveLastPaneText(scope, paneId, text);
    rememberAuthError(scope, false);
    const data: PaneData = {
      paneId,
      scope,
      text,
      truncated: read.truncated,
      logicalText: read.logicalText,
      requestedLines: lines,
      revision: read.revision,
      error: false,
      authError: false,
      stale: false,
      walky: await walkyRead,
      walkyReads: walkyReadCounts.get(key) ?? 0,
    };
    if (older) {
      olderAsked.delete(key);
      data.olderRead = true;
      if (read.olderNote !== undefined) data.olderNote = read.olderNote;
    }
    return data;
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded revalidation — let React Router drop it
    rememberAuthError(scope, isAuthError(e));
    // Genuine network / server failure: show stale text flagged as degraded. A read that got no
    // answer at all is the saved copy at once (see drawnFromSave), unless the herd read's one strike
    // covers it: the herd read of the same poll did not latch either, and the retry decides.
    const outage = readFailureKind(e) === "network" && !strikeHolds();
    return stalePane(paneId, scope, lines, outage);
  }
}

// ── Paired devices (the Settings registry) ────────────────────────────────────
//
// The settings route's loader. Unlike the snapshot this is NOT a live signal anything else depends
// on — it exists so the pairing card renders from route data (and so a revoke/pair is just
// `revalidator.revalidate()`, like every other mutation in the app). It rides the poll while
// Settings is open, which is what keeps a device revoked from another phone disappearing from the
// list here.

export interface DevicesData {
  /** Whether writes require a bearer token — i.e. whether anything at all is paired. */
  enforced: boolean;
  /** The label THIS device's token authenticated as, or null (unpaired, or its token was revoked). */
  current: string | null;
  devices: PairedDeviceWire[];
  /** True when the fetch failed — the lists below are then empty rather than authoritative. */
  error: boolean;
  /**
   * True when that failure was a 401 or 403 that is not the bridge's own pairing refusal: the read
   * was refused, so nothing here is known, and the card says so instead of "could not load". Only
   * ever set together with `error`.
   */
  denied?: boolean;
}

/**
 * What a route renders when the loader did not run or threw. Exported because two callers need the
 * same fallback: the Settings System page's `useLoaderData()` default, and its tests.
 */
// `error: true`, because this shape means "nobody asked the bridge" (#512): as a clean answer it
// would render an empty registry as the fact that nothing is paired.
export const EMPTY_DEVICES: DevicesData = { enforced: false, current: null, devices: [], error: true };

export async function devicesLoader({ request }: { request?: Request } = {}): Promise<DevicesData> {
  try {
    const res = await fetchDevices(request?.signal);
    // This read is the ONLY thing that can positively clear (or set) the refusal latch without a
    // write: it is the one endpoint that reports back who our token authenticated as. Enforcement
    // off means there is nothing to be unpaired from.
    // An expired token ends the pairing here as a 403 would, so it goes through the wipe. A token
    // that authenticates as nobody only latches: the wipe waits for the bridge's exact 403 body.
    if (!res.enforced || res.current !== null) clearNotPaired();
    else if (res.currentExpired === true) pairingRefused("expired");
    else markNotPaired();
    // This pairing's own expiry caps what the store keeps under it (lib/store.ts). Only an answer
    // that names this device says anything about its lifetime.
    if (res.current !== null) {
      rememberPairingExpiry(res.devices.find((device) => device.current)?.expiresAt ?? null);
    }
    return { enforced: res.enforced, current: res.current, devices: res.devices, error: false };
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded revalidation — let React Router drop it
    // Reads need the token (ADR 0086), so an unpaired device is refused this very read. That is an
    // answer, not a failure: pairing is on and this device is not in it, and the card then offers the
    // pair form. The latch was already set where the refusal was read (lib/api.ts).
    if (isPairingRefusal(e)) return { enforced: true, current: null, devices: [], error: false };
    // Any other refusal (a fronting proxy's 401/403) is a read that was refused: the card says that
    // this browser is not allowed to read, and does not guess what is or is not paired.
    if (isAuthError(e)) return { enforced: false, current: null, devices: [], error: true, denied: true };
    // Any other failed read says nothing about pairing, so the latch is left exactly as it was.
    return { enforced: false, current: null, devices: [], error: true };
  }
}

// ── The crew census (the /crew overview) ─────────────────────────────────────
//
// The crew route's own loader, shaped exactly like `devicesLoader`: it rides the poll loop while the
// page is open (so a member going quiet shows up here without a reload), and a failure DEGRADES —
// it never throws, because a page that answers "how is my crew doing?" with an error boundary has
// answered the question badly.
//
// The 404 is not a failure and must not be rendered as one. Only a lead serves `/api/crew`; a solo
// collie and a peer refuse, and that refusal is the truthful answer "there is no crew here". So it
// is folded to `status: null, error: false`, and the route says so in one honest card. Every OTHER
// refusal — a real outage, a 500 — keeps `status: null` but sets `error`, because "I could not ask"
// and "there is nothing to ask about" are different sentences and the operator's next move differs.

export interface CrewData {
  /** The census, or `null` when this collie leads no crew (404) or the fetch failed. */
  status: CrewStatusResponse | null;
  /** True only for a fetch that FAILED — a 404 is an answer, not an error. */
  error: boolean;
}

export async function crewLoader({ request }: { request?: Request } = {}): Promise<CrewData> {
  try {
    return { status: await fetchCrew(request?.signal), error: false };
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded revalidation — let React Router drop it
    // Solo or peer: there is no crew to report, and that is a complete answer.
    if (isApiErrorStatus(e, 404)) return { status: null, error: false };
    return { status: null, error: true };
  }
}

// ── The machines census (the /machines pages) ────────────────────────────────
//
// `crewLoader`'s shape for the same reasons: it rides the poll loop (a firing alert and a quiet
// machine should show without a reload), and a failure degrades instead of throwing. A 404 is an
// answer, not a failure: only a lead or a solo collie serves `/api/machines`, so a peer opened
// directly says "there is nothing to show here" in one card.
//
// `/machines/:id` reads this same loader for its row. Its history is NOT loaded here: 1440 points
// every poll tick would be the waste History opts out of, so the detail page fetches it on open
// and then once a minute while visible (routes/machine.tsx).

export interface MachinesData {
  /** The census, or `null` when this collie serves none (404) or the fetch failed. */
  census: MachinesResponse | null;
  /** True only for a fetch that FAILED. A 404 is an answer, not an error. */
  error: boolean;
}

/** How many complete minutes the list's small charts show: the Crew tab's half hour. */
export const MACHINE_SPARK_MINUTES = 30;

/**
 * The last census read, so the next one can keep the identity of every row that did not change
 * (`shareEqual`). A poll tick that brings the same numbers then re-renders no card and no chart.
 */
let lastCensus: MachinesResponse | null = null;

/** `fresh`, with every row equal to the last census's row swapped for that row's own object. */
export function keepCensusIdentity(fresh: MachinesResponse): MachinesResponse {
  const kept = lastCensus === null ? fresh : shareEqual(lastCensus, fresh);
  lastCensus = kept;
  return kept;
}

/** One machine's page: the census without the small charts, which the page does not draw. */
export async function machinesLoader({ request }: { request?: Request } = {}): Promise<MachinesData> {
  return machinesRead(request?.signal, undefined);
}

/** The Machines list: the census with each card's last half hour of CPU and memory. */
export async function machinesListLoader({ request }: { request?: Request } = {}): Promise<MachinesData> {
  return machinesRead(request?.signal, MACHINE_SPARK_MINUTES);
}

async function machinesRead(signal: AbortSignal | undefined, spark: number | undefined): Promise<MachinesData> {
  try {
    const census = await fetchMachines(signal, spark === undefined ? {} : { spark });
    return { census: keepCensusIdentity(census), error: false };
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded revalidation, let React Router drop it
    if (isApiErrorStatus(e, 404)) return { census: null, error: false };
    return { census: null, error: true };
  }
}

// ── Pane history (the agent's own transcript) ─────────────────────────────────
//
// A Claude pane runs on the terminal's ALTERNATE SCREEN, which keeps no scrollback ring — Herdr can
// only ever hand us the visible viewport, so "load older" against the mirror is physically
// impossible. The real history lives in the agent's own session log, and this loader fetches its
// newest page. Unlike the pane loader this one is NOT on the poll loop: the history route sets
// `shouldRevalidate: () => false` (see router.tsx), because re-pulling a 900-turn transcript every
// 1.5s would be pure waste and would fight the component's own "load older" paging.

/**
 * Turns requested when the history view opens.
 *
 * "Show entire history" is taken literally: the point of this view is that the terminal mirror
 * CAN'T show you the past, so opening it and still being 40 turns from the start would miss the
 * point. This is high enough to swallow whole conversations (the longest measured live: 1415 turns);
 * `hasMore` + "Load older" remain for anything beyond it, so a pathological log still degrades to
 * paging rather than a stall.
 */
export const HISTORY_PAGE_SIZE = 5000;

export interface HistoryData {
  paneId: string;
  scope: Scope;
  /** Oldest-first. Empty when unavailable or on a failed fetch. */
  entries: TranscriptEntry[];
  /** Older turns exist before `entries[0]` — the view pages back with `before`. */
  hasMore: boolean;
  total: number;
  /** The log was byte-capped, so even the oldest page isn't the true start. */
  fileTruncated: boolean;
  /** Why there's nothing to show; undefined when history IS available. */
  unavailable?: "disabled" | "no-session" | "no-log" | "error";
}

export async function historyLoader({
  params,
  request,
}: {
  params: { paneId?: string };
  request?: Request;
}): Promise<HistoryData> {
  const { paneId } = params;
  if (!paneId) throw new Error("historyLoader: missing :paneId route param");
  const scope = scopeFromRequest(request);
  const base = { paneId, scope, entries: [], hasMore: false, total: 0, fileTruncated: false };

  try {
    const res: PaneHistoryResponse = await fetchHistory(
      paneId,
      { limit: HISTORY_PAGE_SIZE },
      scope,
      request?.signal,
    );
    if (!res.available) return { ...base, unavailable: res.reason };
    return {
      paneId,
      scope,
      entries: res.entries,
      hasMore: res.hasMore,
      total: res.total,
      fileTruncated: res.fileTruncated,
    };
  } catch (e) {
    if (isAbortError(e)) throw e; // superseded — let React Router drop it
    return { ...base, unavailable: "error" };
  }
}
