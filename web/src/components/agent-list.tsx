import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { clockTime } from "@/lib/format";
import { useMuxCapability } from "@/lib/mux-capability";
import { SectionHeader } from "@/components/section-header";
import { ListGroup } from "@/components/ui/list-group";
import { Collapse } from "@/components/ui/collapse";
import { ToggleButton } from "@/components/ui/toggle-button";
import { SessionFilterEmpty, SessionFilterField } from "@/components/session-filter-field";
import {
  groupPanesByWorkspace,
  resolveIsolatedPrefKeys,
  workspaceGroupKey,
  type WorkspaceGroup,
} from "@/lib/pane-groups";
import { StatusCounts, StatusSummaryLine } from "@/components/status-counts";
import { ATTENTION, bucketOf, needsYou, triage, worstTriage } from "@/lib/triage";
import { groupHost, pinnedRows, shownGroups, stripEntries } from "@/lib/dash-view";
import { SpaceLanding } from "@/components/space-landing";
import { peekSpaceLanding } from "@/lib/space-landing";
import type { AgentView, BridgeStatus, ServerSummary, SessionSummary, TabView, WorkspaceView } from "@/lib/types";
import { hostKey, paneRowKey, paneScope } from "@/lib/hosts";
import { useReorderDrag } from "@/hooks/use-reorder-drag";
import { canPlace, canReorder, type SpaceMove } from "@/lib/order-move";
import { usePaneRelations } from "@/hooks/use-pane-relation";
import { machinesHiddenFrom } from "@/lib/hidden-machines";
import { pinMatcher, type Pin } from "@/lib/pins";
import { inRankOrder, type PaneOrder } from "@/lib/pane-order";
import {
  byScore,
  filterOffered,
  matchPanes,
  PANE_FILTER,
  type PaneField,
  type PaneFilterHidden,
  type PaneFilterLevel,
  type PaneFilterOrder,
  type PaneMatch,
} from "@/lib/pane-filter";
import { DASH_FILTER_ENTRY, useDashFilter, type DashFilterControl, type DashFilterEntry } from "@/lib/dash-filter";
import { NeedsYouSwitch } from "@/components/needs-you-switch";
import { PaneOrderSelect, WorkspaceFilter } from "@/components/dash-selects";
import { useFrozenRanks } from "@/hooks/use-frozen-ranks";
import { showsPinHint, usePinHintRetired } from "@/lib/pin-hint";
import { scopeKey, type Scope } from "@/lib/scope";
import { besideOf, type NewTabTarget } from "@/hooks/use-new-tab-or-sheet";
import { tabCreateKey } from "@/hooks/use-spaces";
import { MachineRun, ListColumns, SpaceGrid, WaitingBand, WideSpace } from "@/components/wide-dashboard";
import { machineRuns, SPACE_WIDTH, waitingPanes } from "@/lib/wide-dashboard";
import { AgentCard } from "./agent-card";
import { PlaceTreeRows, type TreeMarks } from "./place-tree";
import { PinHint } from "./pin-hint";
import { WorkspaceNewTab } from "./workspace-new-tab";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useStillList, useStillWhileTouched } from "@/hooks/use-still-list";
import { SUMMARY_LINE_TAP_TARGET } from "@/components/ui/tap-target";
import { useLocale } from "@/hooks/use-locale";
import { useTabNameFirst } from "@/lib/tab-name-first";
import { Icon } from "@/components/icons/icon";
import { PairWithPhone } from "@/components/pair-with-phone";
import { Card } from "@/components/ui/card";

interface AgentListProps {
  agents: AgentView[];
  /**
   * Bare shell panes. They join their own workspace's group, after that tab's agents — a shell is a
   * pane of the tab it sits in, not a species that deserves a pen of its own (lib/pane-groups.ts).
   * Omit and the list is agents alone, exactly as it was.
   */
  shellPanes?: AgentView[];
  bridge?: BridgeStatus | undefined;
  /**
   * Open a row. Takes the PANE, not its id: `w1:p1` names a different terminal on every machine in a
   * crew, and this list is one herd across all of them — an id alone cannot say which row was tapped.
   */
  onOpen: (pane: AgentView, row?: HTMLElement) => void;
  /** A row's glide key, its pane's path (lib/glide.ts, the `pane` pair). Omit and no row glides. */
  glideKeyOf?: (pane: AgentView) => string;
  /** The finger landed on a row (lib/pane-prefetch.ts). */
  onPress?: (pane: AgentView) => void;
  /** Show the "no agents" placeholder when the herd is empty (default true). */
  emptyState?: boolean;
  /**
   * The empty dashboard's way in (M48 spec 01): with it, a connected, empty herd shows a large
   * "Start your first agent" card that calls this, in place of "No agents running.". Absent (a device
   * that may not write, a view with nothing to create) keeps the plain placeholder.
   */
  onFirstStart?: () => void;
  /**
   * The snapshot on screen is stale — the last fetch failed, or this is a cold boot rendering from the
   * write-through cache. An EMPTY herd then means "we don't know", never "nothing is running", so the
   * placeholder must not claim the latter.
   */
  error?: boolean;
  /**
   * The bridge refused this device for want of pairing (lib/pairing.ts latch). Reads need the token
   * (ADR 0086), so a cold open on an unpaired phone has no herd at all, and the placeholder then names
   * pairing rather than a lost connection: the bridge answered, it asked to be paired.
   */
  notPaired?: boolean;
  /** The bridge refused this browser for a reason other than pairing ("Access refused"). */
  refused?: boolean;
  /** When the stale data was fetched, for the "last seen HH:MM" half of the disconnected placeholder. */
  lastSeenAt?: number;
  /**
   * The herd is the SAVED COPY (M46 spec 10, `HomeData.stale`): every row dims and says its status in
   * the past tense, and the summary line dims with them. The rows stay tappable; the pane they open
   * draws its own saved copy.
   */
  stale?: boolean;
  /** The raw tab list, for the multiplexer's own tab order inside a workspace. */
  tabs?: readonly TabView[];
  /** The snapshot's machine list, for the order machines run in: the lead first (lib/pane-groups.ts). */
  servers?: readonly ServerSummary[] | undefined;
  /** The snapshot's workspace list, so linked worktrees fold under their open root workspace (issue #587). */
  workspaces?: readonly WorkspaceView[] | undefined;
  /**
   * The workspace heading's "+" (M40/03, issue 290): a new tab in that workspace, on the heading's
   * own machine and session. Omit and no heading carries one; every strong heading still reserves
   * the "+"'s height, so its presence never moves a row.
   */
  newTab?: HeadingNewTab;
  /**
   * The workspace filter the control on top drives, per device (hooks/use-dash-prefs.ts). `isolated`
   * shows the chosen workspaces only (issue #527); `hidden` drops workspaces from the list while
   * their rows stay in the filter, marked hidden, still carrying their state in words, so a hidden
   * workspace that needs you is never silent. Keys from `workspacePrefKey` (machine, session,
   * workspace name). Omit both and the list shows everything.
   */
  isolated?: readonly string[];
  hidden?: readonly string[];
  /** Choose workspaces in the filter: the keys to show, in the list's order, or none for all of them. */
  onIsolate?: (keys: string[]) => void;
  /** Flip a workspace's hidden state. The filter calls it for each hidden workspace on "Show hidden workspaces". */
  onToggleHidden?: (key: string) => void;
  /**
   * The machines this device leaves off the dashboard, as STORED (lib/hidden-machines.ts, issue
   * #288). The list never hides `addressedHost`, and an id `servers` does not list filters nothing.
   * A hidden machine's workspace groups leave the list on every tab, and its workspaces give way to one
   * "Show <machine>'s panes" option in the select. Pins and isolate still win. On a solo list, nothing. Omit and
   * the list renders as it did.
   */
  hiddenMachines?: readonly string[];
  /** The machine the dashboard addresses, the scope's `?h=`: undefined is the lead. It always shows. */
  addressedHost?: string | undefined;
  /**
   * The address the dashboard shows, machine and session: the empty list's capability answer is asked
   * of it (M55). Omit and the lead's primary session is asked, as before.
   */
  scope?: Scope;
  /**
   * The snapshot's session registry, so a row's own address (`paneScope`) names its session as its composer does,
   * for the pencil of an unsent draft (ui/draft-mark.tsx). Omit and the heading's `newTab.sessions` is read.
   */
  sessions?: readonly SessionSummary[] | undefined;
  /** Pick a hidden machine's "Show <machine>'s panes" option: show that machine again. */
  onShowMachine?: (host: string) => void;
  /**
   * The "needs you" switch (issue 270, ADR 0066; the old Focus tab, now a switch by ADR 0085): a group
   * shows only its panes that need you, and a group with none is dropped. A filter, never a sort. The
   * workspace filter, the summary line and every heading's counts still count ALL panes, so the filter never
   * understates the herd.
   */
  needsYouOnly?: boolean;
  /**
   * Flip the needs-you switch. Given, the switch is drawn at the right end of the summary line;
   * withheld, it is not, and the list keeps whatever `needsYouOnly` says.
   */
  onNeedsYouOnlyChange?: (on: boolean) => void;
  /**
   * The Changes tab: draw its own body in place of the pane groups, from the workspaces the select
   * leaves shown. The summary line and the select row above stay exactly where they were. The Crew tab does
   * not come through here at all: it lists machines, so the dashboard draws it without this list and
   * with none of its pane chrome (ADR 0085).
   */
  renderBody?: (shown: readonly WorkspaceGroup[]) => ReactNode;
  /**
   * This device's pins (lib/pins.ts, ADR 0070). A pinned pane leads every view in a Pinned group
   * under the summary line, in place order, whatever the workspace filter and the needs-you switch say,
   * and leaves its workspace group. Omit, or pass none, and the list renders as it did.
   */
  pins?: readonly Pin[];
  /**
   * Which way the rows run (lib/pane-order.ts, ADR 0071): `place` is the dashboard as it always was,
   * `activity` and `cache` fold the workspace groups into ONE ranked list. The reading is taken once
   * and held (hooks/use-frozen-ranks.ts). Omit and the list runs in place order.
   */
  order?: PaneOrder;
  /**
   * Store a new order. Given, the order select is drawn at the right of the workspace filter on the
   * Dashboard; withheld, it is not, and the list keeps whatever `order` says.
   */
  onOrderChange?: (order: PaneOrder) => void;
  /**
   * A hold on a pane row: open that pane's actions sheet. Omit and the rows have no hold. `movable` is the row's own
   * answer to `canReorder` (lib/order-move.ts), the one the drag read: the sheet offers Move entries only then.
   */
  onHold?: (pane: AgentView, movable: boolean) => void;
  /**
   * A drop that moves a pane among the panes of its tab (ADR 0202): in front of `before`, or to the end. Given only
   * where the device may write and the machine takes `POST /api/order`; the rows take the drag only in place order.
   */
  onMove?: (pane: AgentView, move: SpaceMove) => Promise<boolean | void> | void;
  /**
   * A drop that puts a pane under another one of its space, or a child out to the roots (`parent: null`) (ADR 0205).
   * Given only where the device may write; the rows take the drop only in place order, and each only where its own
   * machine says `paneRelation` 2 or more. Return `false` on refusal so the block slides back.
   */
  onParent?: (pane: AgentView, parent: AgentView | null) => Promise<boolean | void> | void;
  /**
   * The unseen mark is a control (components/seen-mark-target.tsx): a tap on a row's mark marks that session seen,
   * and this runs after the bridge took it. Given only where the device may write; absent, the mark is a picture.
   */
  onSeen?: () => void;
  /**
   * After a pin or unpin moved a row: scroll that row into view and focus it in its new place, once
   * per new object. A row the act took off the list (an idle pane unpinned with the needs-you switch on) hands focus to
   * the summary line instead, never to `body`.
   */
  reveal?: { rowKey: string } | null;
  /**
   * The session filter (M97, README decisions 7, 10, 11, 12): how its field is reached (`button`, a
   * magnifier in the control bar that opens it, or `always`), and the three switches of the playground
   * round (`PANE_FILTER`): how a term matches, whether a query keeps the list's order, whether a field the
   * row does not draw is searched. Props so the round can draw the variants side by side; the app passes none.
   */
  filterEntry?: DashFilterEntry;
  filterLevel?: PaneFilterLevel;
  filterOrder?: PaneFilterOrder;
  filterHidden?: PaneFilterHidden;
  /**
   * Who holds the query and the field's open state. Omit and the list reads the module store of
   * `lib/dash-filter.ts`, one entry per host scope, so a query survives a visit to a session and back and
   * dies with the page. A caller that owns it (the playground round) passes its own.
   */
  filter?: DashFilterControl;
  /**
   * The dashboard on a large screen (ADR 0158): the groups are drawn as a grid of `columns` fixed Space
   * columns under a band of the sessions that need you, and the control block is one row across the grid.
   * Filters, the freeze, the still list, pins and the order behave as on the phone. The route gives it on the
   * Dashboard tab in the `expanded` width class with Large-screen layout not Off, and `columns` comes from the
   * measured width (`spaceColumns`). Absent, the list is the phone's column, byte for byte.
   */
  wide?: { columns: number; tail?: ReactNode };
  /** The large screen's Files view: the space filter is capped at 320px rather than spanning the bar. */
  narrowFilter?: boolean;
}

/** What a workspace heading's "+" needs from the route (AgentListProps.newTab). */
export interface HeadingNewTab {
  /** The ambient scope: the address a pane that names no machine or session falls back to. */
  scope: Scope;
  /** The session registry, so a widened list's pane resolves its own session (lib/hosts.ts). */
  sessions?: readonly SessionSummary[] | undefined;
  /** The tab creates in flight, keyed by `tabCreateKey` (hooks/use-spaces.ts). */
  creating: ReadonlySet<string>;
  /** The heading's tap, after its machine's refusal: `useNewTabOrSheet`'s `request` (M91). */
  onNewTab: (target: NewTabTarget) => void;
}

/** A module-level empty list: a fresh `[]` default per render is a new reference for nothing. */
const NO_PANES: AgentView[] = [];
/** The keys of the panes that needed you in the list as it was held (agents and shells each held on their own). */
function frozenNeedsKeys(...lists: (readonly AgentView[] | null)[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const list of lists) for (const p of list ?? NO_PANES) if (needsYou(p)) keys.add(paneRowKey(p));
  return keys;
}
const NO_TABS: readonly TabView[] = [];
const NO_SERVERS: readonly ServerSummary[] = [];
const NO_WORKSPACES: readonly WorkspaceView[] = [];
const NO_SESSIONS: readonly SessionSummary[] = [];
/** A tab's identity across machines: the tab id alone repeats from one machine to the next. */
const tabRowKey = (tab: TabView): string => `${tab.host ?? ""}\u0000${tab.tabId}`;
const serverRowKey = (server: ServerSummary): string => server.id;
const workspaceRowKey = (w: WorkspaceView): string => `${w.host ?? ""}\u0000${w.workspaceId}`;
const sessionRowKey = (s: SessionSummary): string => `${s.host ?? ""}\u0000${s.name}`;
const NO_KEYS: readonly string[] = [];
const NO_SCOPE: Scope = {};
const NO_PINS: readonly Pin[] = [];
const NO_MACHINES: readonly string[] = [];

/** The Dashboard row draws the name, the branch, the space (a pinned row's line 2) and the tab as text. */
const DASH_DRAWN: ReadonlySet<PaneField> = new Set<PaneField>(["name", "branch", "space", "tab"]);

/** The heading's mark, for the worst URGENT status inside the group; none when quiet. */
function urgentMark(g: WorkspaceGroup): "blocked" | undefined {
  const worst = worstTriage(g.panes);
  if (worst === "needs") return "blocked";
  return undefined;
}

function urgentCount(g: WorkspaceGroup): number {
  return g.panes.filter((p) => ATTENTION.has(bucketOf(p))).length;
}

/**
 * The key a device REMEMBERS a workspace by, for hide and isolate: its machine, session and NAME.
 * The group key carries Herdr's workspace id, which is opaque and can change when Herdr restarts, so
 * a preference keyed on it would quietly stop applying. The name is the project folder and stays.
 */
export function workspacePrefKey(g: WorkspaceGroup): string {
  const cut = g.key.lastIndexOf("\u0000");
  return `${cut === -1 ? "" : g.key.slice(0, cut)}\u0000${g.label}`;
}

/** A DOM id for a workspace group, so the summary line can scroll to it. */
function groupDomId(key: string): string {
  return `ws-group-${key.replace(/[^A-Za-z0-9_-]/gu, "_")}`;
}

/** A DOM id for a pane row, so a pin or unpin can find the row again in its new place. */
function rowDomId(rowKey: string): string {
  return `pane-row-${rowKey.replace(/[^A-Za-z0-9_-]/gu, "_")}`;
}

const PINNED_ID = "pinned-group";
const PINNED_HEADING_ID = "pinned-group-heading";
const RANKED_ID = "ranked-group";
const RANKED_HEADING_ID = "ranked-group-heading";
const SUMMARY_ID = "dash-summary-line";

/**
 * Scroll the moved row into view and focus it (ADR 0070): `block: "nearest"`, so a row already in
 * sight does not move the page, and instant under reduced motion. `preventScroll` on the focus keeps
 * the smooth scroll from being cut short by focus's own jump.
 */
function revealElement(el: HTMLElement): void {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  el.scrollIntoView({ block: "nearest", behavior: reduced ? "instant" : "smooth" });
  el.focus({ preventScroll: true });
}

// ── THE DASHBOARD, IN ONE FIXED ORDER (ADR 0063) ─────────────────────────────
// BY WORKSPACE, always. One group per workspace, headed by its name and counted, in machine and
// workspace-number order (lib/pane-groups.ts), with the panes inside in the order the bridge sent.
// Rows under one workspace heading are panes, because that is what a workspace holds. The workspace
// is the level the operator thinks in, so it is the level the heading names; the tab drops onto
// line 2 of the row (`AgentCard` at `scope="place"`), where it tells two rows apart without
// spending a heading, and the group reads as one 44px pitch.
//
// A PANE'S ROW NEVER MOVES WHEN ITS STATE CHANGES. The operator finds a pane by where it sits, not
// by what it is doing right now, and every arrangement that once reordered on a status change — a
// "Needs you" section pulled to the top, the Working and Recent sections, the sort toggle — broke
// exactly that and is gone (ADR 0063).
//
// URGENCY IS A MARK NOW, NEVER A POSITION. A workspace holding a pane that needs you lights its own
// heading (a dot) and its own count (`StatusCounts`); the pane's own row takes a full-colour wash
// (`AgentCard`'s `tint`) rather than moving anywhere; and ONE summary line above every group counts
// what needs you across the whole herd and jumps to the first of it. A row is listed once, in its
// one place, and its marks say the rest.
//
// THE ORDER IS THE OPERATOR'S, AND IT STILL DOES NOT MOVE (ADR 0071). Place is the default and is
// everything above. Activity and Cache, asked for with the order select under the summary line, fold the
// groups into one ranked list; the reading is taken once and held (hooks/use-frozen-ranks.ts), so a
// poll repaints a row where it stands and never moves it.
//
// A PIN IS ONE MORE PLACE, THE ONE THE OPERATOR CHOSE (ADR 0070). A pinned pane leads every tab in a
// Pinned group under the summary line, and leaves its workspace group, so it is still listed once.
// It moves when the operator pins or unpins it, and never because of a state.
/** The list a pane row moves in (ADR 0202): its whole space, on its machine, in its session. */
function orderGroupOf(pane: AgentView): string {
  return `${hostKey(pane)}|${pane.session ?? ""}|${pane.workspaceId}`;
}

export function AgentList({
  agents,
  shellPanes = NO_PANES,
  bridge,
  onOpen,
  glideKeyOf,
  onPress,
  emptyState = true,
  onFirstStart,
  error = false,
  notPaired = false,
  refused = false,
  lastSeenAt,
  stale = false,
  tabs,
  servers,
  workspaces,
  newTab,
  isolated = NO_KEYS,
  hidden = NO_KEYS,
  onIsolate,
  onToggleHidden,
  hiddenMachines = NO_MACHINES,
  addressedHost,
  scope: viewScope,
  sessions: registry,
  onShowMachine,
  needsYouOnly = false,
  onNeedsYouOnlyChange,
  renderBody,
  pins = NO_PINS,
  order = "place",
  onOrderChange,
  onHold,
  onMove,
  onParent,
  onSeen,
  reveal = null,
  filterEntry = DASH_FILTER_ENTRY,
  filterLevel = PANE_FILTER.level,
  filterOrder = PANE_FILTER.order,
  filterHidden = PANE_FILTER.hidden,
  filter: filterOwn,
  wide,
  narrowFilter = false,
}: AgentListProps) {
  useLocale();
  useTabNameFirst();
  // THE FILTER'S QUERY (M97): the module store by default, so it outlives this route (a session opens by
  // remounting it) and is never stored on the device. Read above the early return, like every hook here.
  const stored = useDashFilter(scopeKey(viewScope));
  const filter = filterOwn ?? stored;
  // The `button` entry asks for the keyboard when the person taps the magnifier: the field mounts a
  // moment later (Collapse), so the ask waits in a ref for the input's own ref callback.
  const focusAsked = useRef(false);
  const inputEl = useRef<HTMLInputElement | null>(null);
  const fieldRef = useCallback((el: HTMLInputElement | null) => {
    inputEl.current = el;
    if (el === null || !focusAsked.current) return;
    focusAsked.current = false;
    el.focus({ preventScroll: true });
  }, []);
  // The summary line's jump to an urgent row the query hid: the query is cleared first, and the jump runs
  // in the commit that has the rows back.
  const afterClear = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (filter.query !== "" || afterClear.current === null) return;
    const jump = afterClear.current;
    afterClear.current = null;
    jump();
  });
  // THE FREEZE (ADR 0071 point 3, taken up by the dashboard 2026-10-05). Read once on mount, on an
  // order change, on a tap of the segment already selected, and when the page becomes visible again;
  // never on a poll. Above the early return, because a hook cannot sit behind one. It ranks the whole
  // herd, not what the filters leave, so a filter changing never needs a new reading.
  const { ranks, reread } = useFrozenRanks(order, [...agents, ...shellPanes], { rereadOnVisible: true });
  // THE LIST, HELD STILL UNDER A FINGER (hooks/use-still-list.ts). While a finger is down on this list, and 300ms
  // after, a pane that arrived or left waits to be drawn, so no row slides out from under a thumb. Every pane
  // that is drawn is the LIVE copy, so a status or an attention mark still changes in place; the summary
  // line and the counts below read the live herd and are never held. Untouched, these ARE `agents` and
  // `shellPanes`, the same arrays.
  const listRoot = useRef<HTMLDivElement | null>(null);
  const stillAgents = useStillList(agents, paneRowKey, listRoot);
  const stillShells = useStillList(shellPanes, paneRowKey, listRoot);
  const listAgents = stillAgents.items;
  const listShells = stillShells.items;
  // A row's PLACE is read from the tab, workspace and session it sits in (tabs in the multiplexer's tab order,
  // workspaces by number, widened sessions by registry order), so those lists are held with the panes: a pane
  // held through its tab's or session's removal keeps the place it was drawn at instead of sliding under a thumb.
  const liveSessions = registry ?? newTab?.sessions;
  const heldTabs = useStillWhileTouched(tabs ?? NO_TABS, tabRowKey, listRoot);
  // Freeze `servers` while touched so a mid-hold `topologySession` arrival or expiry cannot flip which session
  // matches `heldTabs` and re-rank rows under a finger (ADR 0147).
  const stillServers = useStillList(servers ?? NO_SERVERS, serverRowKey, listRoot);
  const heldWorkspaces = useStillWhileTouched(workspaces ?? NO_WORKSPACES, workspaceRowKey, listRoot);
  const heldSessions = useStillWhileTouched(liveSessions ?? NO_SESSIONS, sessionRowKey, listRoot);
  // Whether the multiplexer can say which agent a pane holds. Read unconditionally — a hook cannot
  // sit behind the early return below, and the answer is only consulted in the empty branch.
  const agentDetection = useMuxCapability("agentDetection", viewScope);
  // What each row's own machine says of the relation contract (ADR 0205): a row takes a drop onto it, and a child moves by
  // hand, only where it is 2 or more. Above the early return, like every hook here.
  const relationOf = usePaneRelations([...agents, ...shellPanes].map((p) => p.host));
  // Whether this device retired the pin hint (lib/pin-hint.ts). Read here for the same
  // reason: above the early return.
  const pinHintRetired = usePinHintRetired();
  // A pin or unpin just moved a row (ADR 0070). Runs after the commit that moved it, and after the
  // actions sheet's own focus-restore (a passive cleanup runs before any passive setup), so the row
  // in its new place is what ends up focused. The old element is gone with the move, so without this
  // focus would fall to `body`.
  useEffect(() => {
    if (reveal === null) return;
    const target = document.getElementById(rowDomId(reveal.rowKey)) ?? document.getElementById(SUMMARY_ID);
    if (target) revealElement(target);
  }, [reveal]);
  // The large screen's sticky command row hands its height to the scroller as `scroll-padding-top`, so focus and
  // `scrollIntoView` stop below it. Read above the early return, like every hook here.
  const [commandRow, setCommandRow] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const scroller = commandRow?.closest<HTMLElement>('[data-slot="home-scroller"]');
    if (commandRow === null || scroller === null || scroller === undefined) return;
    const write = () => {
      scroller.style.scrollPaddingTop = `${commandRow.offsetHeight}px`;
    };
    write();
    if (globalThis.ResizeObserver === undefined) return;
    const observer = new ResizeObserver(write);
    observer.observe(commandRow);
    return () => {
      observer.disconnect();
      scroller.style.scrollPaddingTop = "";
    };
  }, [commandRow]);
  // A herd with nothing but bare shells in it is still something to show, and "No agents running."
  // is then true rather than empty — so the placeholder waits for BOTH lists to be empty.
  // On a large screen the route centres an empty state in the window (ADR 0158, addendum 2026-11-21), so the
  // phone's tall top air would only push it off the middle.
  const emptyPad = wide === undefined ? "py-24" : "py-6";
  if (agents.length === 0 && shellPanes.length === 0) {
    if (!emptyState) return null;
    // "No agents running." is a claim about the herd, and only the bridge can make it. A stale render
    // (failed fetch, or a cold boot with nothing cached) knows nothing about the herd — saying the
    // herd is empty there is the bug this branch exists to prevent, so the outage is named instead.
    // `bridge` is no help on its own: a cached snapshot still says "connected".
    if (error && notPaired) {
      // The strip above the list is the link to the pair form; this names what to run on the host
      // first. The command stays literal, never translated, as on the pair form itself.
      return (
        <div className={cn("flex flex-col items-center justify-center gap-3 px-4 text-muted-foreground", emptyPad)}>
          <Icon name="pairing" className="size-7" />
          <span className="text-sm font-medium text-foreground">{t("settings.devices.pair.title")}</span>
          <code className="font-mono text-[13px]">collie pair</code>
          {/* Or, with no terminal at hand, a paired phone lets this browser in (ADR 0139). */}
          <PhonePairingCard />
        </div>
      );
    }
    if (error) {
      return (
        <div className={cn("flex flex-col items-center justify-center gap-3 px-4 text-muted-foreground", emptyPad)}>
          <Icon name="offline" className="size-7" />
          <span className="text-sm">
            {lastSeenAt === undefined
              ? t("home.empty.disconnected")
              : t("home.empty.disconnectedAt", { time: clockTime(lastSeenAt) })}
          </span>
          {/* Refused, not offline (the "Access refused" strip above): the phone block is offered here
              too. When the bridge refuses this browser before pairing, the block says pairing cannot
              fix it rather than leaving the operator to guess (ADR 0139). */}
          {refused && <PhonePairingCard />}
        </div>
      );
    }
    if (bridge === "connected" && onFirstStart !== undefined) {
      return (
        <div className={cn("flex flex-col gap-3 px-4 py-6", wide !== undefined && "mx-auto w-96")}>
          <button
            type="button"
            onClick={onFirstStart}
            className="flex w-full flex-col items-start gap-3 rounded-md border border-border bg-card px-4 py-6 text-left shadow-sm transition-colors active:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <span className="flex size-12 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <Icon name="new-agent" className="size-6" aria-hidden />
            </span>
            <span className="text-lg font-semibold text-foreground">{t("newPage.first.title")}</span>
            <span className="text-sm text-muted-foreground">{t("newPage.first.body")}</span>
          </button>
          {!agentDetection.capable && agentDetection.note !== "" && (
            <p className="text-xs leading-snug text-muted-foreground">
              {agentDetection.note} {t("home.empty.panesHint")}
            </p>
          )}
        </div>
      );
    }
    return (
      <div className={cn("flex flex-col items-center justify-center gap-3 px-4 text-muted-foreground", emptyPad)}>
        <Icon name="empty-state" className="size-7" />
        <span className="text-sm">
          {bridge === "connected" ? t("home.empty.noAgents") : t("home.empty.waiting")}
        </span>
        {/* PRESENTATION, not a gate (M10/06). Without `agentDetection` every pane arrives as a
            shell with an unknown status, so this list is empty on a machine that may be running
            plenty — and "No agents running." is then a claim the bridge cannot actually make. The
            adapter's own sentence says why, and the second line says where the panes went, so the
            dashboard reads as one coherent screen instead of an empty one. Renders nothing on a
            multiplexer that reports agents, i.e. nothing on Herdr. */}
        {bridge === "connected" && !agentDetection.capable && agentDetection.note !== "" && (
          <p className="max-w-xs text-center text-xs leading-snug">
            {agentDetection.note} {t("home.empty.panesHint")}
          </p>
        )}
      </div>
    );
  }

  // ONE PASS, NOTHING MOVES (2026-09-16, after four arrangements on the phone and a counsel).
  // Every pane stays in its workspace, in the multiplexer's own order: workspaces by number, tabs in the
  // multiplexer's tab order (a moved tab keeps its number), panes by their position in the tab. A status
  // change never moves a row or a group, because the operator finds a pane by where it sits, and the urgent sections that used to pull a pane to the top broke exactly
  // that. Urgency is a MARK now, never a position: a full-row wash, a lit heading, a lit chip, and
  // the one summary line. Push and the badge carry the alarm; this screen answers "where".
  // HOLD, THEN DRAG a row across its whole space (ADR 0202), in place order only: a row's list is its space on
  // its machine and in its session, so a drop never crosses a space (`data-order-group`). Within one group a pane id is
  // unique, so the row's key is the pane id and `data-order-tab` carries its tab for pane vs tab moves.
  // `onMove` is given only where the machine takes the route and this device may write (routes/home.tsx, `canReorder`).
  const movable = onMove !== undefined && order === "place";
  const paneOfKey = (key: string, group: string | undefined) => [...agents, ...shellPanes].find((p) => p.paneId === key && orderGroupOf(p) === group);
  // A drop that changes the tree (ADR 0205) is a second thing a hold-and-drag does, so the drag is on for it too.
  const parentable = onParent !== undefined && order === "place";
  const reorder = useReorderDrag({
    axis: "y",
    enabled: movable || parentable,
    scroller: () => (document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null),
    onSpaceMove: (key, move, group) => {
      const pane = paneOfKey(key, group);
      return pane === undefined ? undefined : onMove?.(pane, move);
    },
    onParent: (key, parent, group) => {
      const pane = paneOfKey(key, group);
      const target = parent === null ? null : paneOfKey(parent, group);
      return pane === undefined || target === undefined ? false : onParent?.(pane, target);
    },
    // A row that can move opens its menu from the list's hold (hooks/use-row-hold.ts): at the lift of a still hold.
    onMenu: (key, group) => {
      const pane = paneOfKey(key, group);
      if (pane !== undefined) onHold?.(pane, true);
    },
  });
  const all = triage(agents);
  const attention = all.filter((s) => ATTENTION.has(s.key) && s.agents.length > 0);
  const groupScope = {
    order: "fixed" as const,
    tabs: tabs === undefined ? undefined : heldTabs,
    servers: servers === undefined ? undefined : (stillServers.frozen ?? servers),
    workspaces: workspaces === undefined ? undefined : heldWorkspaces,
    scope: viewScope,
    sessions: liveSessions === undefined ? undefined : heldSessions,
  };
  const groups = groupPanesByWorkspace(listAgents, listShells, groupScope);
  if (groups.length === 0) return null;
  // A stale key (a workspace since closed) filters nothing: an isolation nobody can see is dropped,
  // and when every key is stale the list shows everything. An isolated orphan worktree whose root
  // workspace has since opened promotes to that root workspace (issue #587).
  const isolatedSet = new Set(resolveIsolatedPrefKeys(isolated, groupScope));
  const isolatedGroups = groups.filter((g) => isolatedSet.has(workspacePrefKey(g)));
  const hiddenSet = new Set(hidden);
  // THE MACHINE FILTER (issue #288), one clause beside hide: a group on a hidden machine leaves
  // `shown`, so the Dashboard, Crew and Changes follow at once. Isolate still wins, because the isolated
  // group was found among ALL groups above; the Pinned group below is drawn from all groups too
  // (ADR 0070). The addressed machine is never in this set, so the filter cannot empty the list, and
  // on a solo list the set is empty and the clause never matches (lib/hidden-machines.ts).
  const machineHidden = machinesHiddenFrom(hiddenMachines, servers, addressedHost);
  const shown =
    isolatedGroups.length > 0
      ? isolatedGroups
      : groups.filter((g) => !hiddenSet.has(workspacePrefKey(g)) && !machineHidden.has(groupHost(g)));
  const isolatedKeys = new Set(isolatedGroups.map((g) => g.key));
  const strip = stripEntries(groups, machineHidden, isolatedKeys);
  const allClear = attention.length === 0;
  // THE PINNED GROUP (ADR 0070). Drawn from EVERY workspace, before isolate and hide apply, and never
  // through the needs-you switch: a pin means "always show me this one", and the summary line above
  // still says what needs you. Place order, so no state moves a pinned row.
  const isPinned = pinMatcher(pins);
  const ranked = order !== "place";
  // A pinned pane ranks inside Pinned and leads the list (ADR 0071 point 7). Place order passes an
  // empty reading, which is the identity.
  const pinned = inRankOrder(pinnedRows(groups, isPinned), ranks);
  // The first urgent pane in DISPLAY order: in Pinned when a pinned pane needs you, else in the first
  // workspace holding an urgent pane, which then is not pinned and so is still in its group.
  const pinnedUrgent = pinned.some((p) => ATTENTION.has(bucketOf(p)));
  const firstUrgent = groups.find((g) => urgentCount(g) > 0);
  // What the body draws. Needs you narrows the rows, a pinned pane leaves its group, and a group left
  // empty is dropped; the group itself rides along whole, so its heading keeps counting every pane
  // (lib/dash-view.ts).
  // While the list is held, WHO NEEDS YOU is what the finger found: a pane whose status just changed keeps its
  // row (showing the live status) and a pane that just began to need you waits, so the switch never takes a row
  // out from under the thumb. Untouched, it is the live `needsYou`.
  const frozenNeeds = needsYouOnly && (stillAgents.frozen !== null || stillShells.frozen !== null) ? frozenNeedsKeys(stillAgents.frozen, stillShells.frozen) : null;
  const drawn = shownGroups(shown, needsYouOnly, isPinned, frozenNeeds === null ? undefined : (p) => frozenNeeds.has(paneRowKey(p)));
  // THE RANKED LIST (ADR 0071, rule 2 of "The dashboard takes the setting"): Activity and Cache fold
  // the workspace groups into one list. The filters above (needs you, isolate, hide, hidden machines,
  // pins) have already run, so they decide WHICH rows and never their order; shells are in these
  // groups already and are ranked with everything else, as in the switcher.
  const rankedRows = ranked && !renderBody ? inRankOrder(drawn.flatMap((d) => d.rows), ranks) : NO_PANES;
  const firstUrgentRow = rankedRows.find((p) => ATTENTION.has(bucketOf(p)));

  // ── THE FILTER (M97) ──────────────────────────────────────────────────────────────────────────────
  // It narrows what the controls above already narrowed: the workspace select, hidden machines and the
  // needs-you switch have run, so `baseRows` is the list the eye would see with no query (the Pinned rows
  // plus the rows of the groups left), and the query keeps the rows that match. Pinned and the workspace
  // groups keep their order and lose the rows that do not match; a group left empty goes with its heading,
  // which still counts every pane of its workspace. In a ranked order the one list is filtered in place;
  // `best` instead draws one flat list, best match first. With no query (`hits` null) every list below is
  // the very array it was before, so the list renders exactly as it did.
  // Not on the Changes tab: its body lists workspaces, not session rows, and the controls stay as invisible
  // slots there so a change of tab moves nothing (DESIGN.md §2).
  const herdTotal = agents.length + shellPanes.length;
  const allRows = [...agents, ...shellPanes];
  const offered = filterOffered(herdTotal);
  const filterActive = offered && renderBody === undefined;
  const baseRows = [...pinned, ...(ranked ? rankedRows : drawn.flatMap((d) => d.rows))];
  const hits = matchPanes(baseRows, filterActive ? filter.query : "", {
    level: filterLevel,
    drawn: DASH_DRAWN,
    hidden: filterHidden,
    ctx: { servers },
  });
  const keep = (p: AgentView) => hits === null || hits.has(paneRowKey(p));
  const pinnedShown = hits === null ? pinned : pinned.filter(keep);
  const rankedShown = hits === null ? rankedRows : rankedRows.filter(keep);
  const drawnShown =
    hits === null ? drawn : drawn.map((d) => ({ ...d, rows: d.rows.filter(keep) })).filter((d) => d.rows.length > 0);
  const bestRows = hits !== null && filterOrder === "best" ? byScore(baseRows, hits) : null;
  const shownRows = bestRows ?? [...pinnedShown, ...(ranked ? rankedShown : drawnShown.flatMap((d) => d.rows))];
  const hitOf = (p: AgentView): PaneMatch | undefined => hits?.get(paneRowKey(p));
  // Enter, or the Go key: open the first row shown, through the row's own navigation (its element is the
  // glide's origin). Only with a query, so a Go on an empty field never opens a pane by accident.
  const goFirst = () => {
    const first = hits === null ? undefined : shownRows[0];
    if (first === undefined) return;
    onOpen(first, document.getElementById(rowDomId(paneRowKey(first))) ?? undefined);
  };
  // The magnifier: closed, it opens the field and asks for the keyboard (a tap asked for it); open, it
  // closes it. A query keeps filtering with the field closed, and the pressed look says so.
  const toggleField = () => {
    if (filter.open) {
      filter.setOpen(false);
      return;
    }
    focusAsked.current = true;
    filter.setOpen(true);
    inputEl.current?.focus({ preventScroll: true });
  };
  const jumpTo = (g: WorkspaceGroup) => {
    // The target may be filtered out: add it to the chosen workspaces (or choose it alone when the
    // list shows everything), which is also the scroll.
    if (!drawn.some((d) => d.group === g)) {
      onIsolate?.(groups.filter((x) => x === g || isolatedGroups.includes(x)).map(workspacePrefKey));
      return;
    }
    document.getElementById(groupDomId(g.key))?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const jumpToRow = (pane: AgentView) => {
    const el = document.getElementById(rowDomId(paneRowKey(pane)));
    if (el) revealElement(el);
  };
  const jumpToPinned = () =>
    document.getElementById(PINNED_ID)?.scrollIntoView({ behavior: "smooth", block: "start" });
  // THE PIN HINT (M38/02): one quiet line in the Pinned group's place that says a hold pins a pane.
  // The Dashboard with the switch off only: the other lists are narrower, and a list without a hold has nothing to teach.
  // It needs no pin stored, a device that never retired it, and enough rows on show to pin one above
  // the others; the count is the rows drawn after isolate and hide, the list the eye sees.
  const pinHintHere = !needsYouOnly && renderBody === undefined && onHold !== undefined && hits === null;
  const drawnRowCount = drawn.reduce((n, d) => n + d.rows.length, 0);
  const pinHintOpen = showsPinHint(pinHintRetired, pins.length, drawnRowCount);
  const firstShownRow = ranked ? rankedRows[0] : drawn[0]?.rows[0];
  const focusFirstRow = () => {
    if (firstShownRow === undefined) return;
    document.getElementById(rowDomId(paneRowKey(firstShownRow)))?.focus({ preventScroll: true });
  };
  const jumpPlain = renderBody
    ? undefined
    : pinnedUrgent
      ? jumpToPinned
      : ranked && firstUrgentRow !== undefined
        ? () => jumpToRow(firstUrgentRow)
        : firstUrgent
          ? () => jumpTo(firstUrgent)
          : undefined;
  // Under a query the line still counts the whole herd. Its jump goes to the first urgent row the list
  // shows; when the query hides every urgent row it clears the query and jumps once the rows are back.
  const firstUrgentShown = hits === null ? undefined : shownRows.find((p) => ATTENTION.has(bucketOf(p)));
  const onJump =
    hits === null || jumpPlain === undefined
      ? jumpPlain
      : firstUrgentShown !== undefined
        ? () => jumpToRow(firstUrgentShown)
        : () => {
            afterClear.current = jumpPlain;
            filter.setQuery("");
          };

  // A workspace heading's "+", addressed to the heading's OWN machine and session, never the ambient
  // ones: this list holds every machine in a crew, and a crew's machines number their spaces from
  // `w1` each, so the ambient scope would open a peer's tab in the lead's `w1`. Every pane of a group
  // shares one machine and session, so its first pane resolves `at`, while the group key names the
  // root workspace itself (which may hold only a linked worktree's panes, issue #587). A group is
  // never empty; the guard is for the type.
  const headingNewTab = (g: WorkspaceGroup) => {
    const first = g.panes[0];
    if (newTab === undefined || first === undefined) return null;
    const workspaceId = g.key.slice(g.key.lastIndexOf("\u0000") + 1);
    const at = paneScope(newTab.scope, first, servers, newTab.sessions);
    return (
      <WorkspaceNewTab
        workspaceId={workspaceId}
        label={g.label}
        at={at}
        host={first.host}
        // The workspace's OWN pane: a group may list only a linked worktree's panes (issue #587), and a
        // tab opened beside one of those would land in the worktree's space.
        beside={besideOf(g.panes, workspaceId, first.host)}
        busy={newTab.creating.has(tabCreateKey(workspaceId, at))}
        onNewTab={newTab.onNewTab}
      />
    );
  };

  // The FULL row identity, not the pane id — see `paneRowKey`. A pane id is unique only within one
  // session on one machine, so a merged or widened list holds several rows that answer to `w1:p1`;
  // keyed by the id alone React recycles one row's element for another's between polls, and the
  // card you are looking at acquires a different row's `onClick`. On this list, that is a tap
  // landing in another terminal.
  //
  // A pinned row is the same 44px row at `scope="herd"`: it sits outside its workspace heading, so
  // line 2 names the place (`space › tab`). Same tap, same scope (`onOpen` resolves it from the pane),
  // same hold.
  // `band` is the large screen's card in the band above the grid (ADR 0158): the same row's session, so it
  // carries no DOM id (the row in its Space has it) and draws the card density, with the question.
  // Whether a row may be put under another one, or out of its parent, by hand: its machine, this device and the multiplexer's own
  // record all agree (lib/order-move.ts `canPlace`). The list says "this device may write" by giving `onParent`.
  const placeable = (a: AgentView) =>
    canPlace({ route: relationOf(a.host), writable: onParent !== undefined, placeOrder: order === "place", source: a.relation?.source, unpaned: a.unpaned === true });
  const row = (a: AgentView, scope: "place" | "herd" = "place", band = false, tree?: TreeMarks) => {
    // THE ROW CAN MOVE (lib/order-move.ts `canReorder`): its order key and its menu's Move entries both follow this. A
    // child drawn under its parent moves with it, so the drag's gaps count the roots only (ADR 0204); a search leaves
    // rows the person cannot see between the ones drawn; a pinned row or the band's card is not in its tab's list.
    // A PERSON'S CHOICE (ADR 0205, lib/order-move.ts `canPlace`): on a machine that takes it, every row of the list is a place a
    // drop can mean, and a child drawn under a parent that a person or a tag put it under is a row that can move: it
    // drags as a block of its own and puts itself under another row, or out to the roots.
    const placeRow = parentable && scope === "place" && !band && hits === null && (relationOf(a.host) ?? 0) >= 2;
    const canMoveChild = placeRow && tree?.nested === true && placeable(a);
    const canMove =
      scope === "place" &&
      !band &&
      canReorder({
        // The route and the right to write were read where `onMove` was given (routes/home.tsx).
        route: onMove === undefined ? undefined : 1,
        writable: onMove !== undefined,
        placeOrder: order === "place",
        filtered: hits !== null,
        nested: tree?.nested === true,
      });
    return (
    <AgentCard
      key={paneRowKey(a)}
      {...(canMove || canMoveChild ? { order: { key: a.paneId, group: orderGroupOf(a), tab: a.tabId } } : {})}
      {...(placeRow ? { drop: { id: a.paneId, group: orderGroupOf(a), under: tree?.nested === true ? tree.under : undefined } } : {})}
      id={band ? undefined : rowDomId(paneRowKey(a))}
      agent={a}
      onClick={(el) => onOpen(a, el)}
      glideKey={glideKeyOf?.(a)}
      onPress={onPress && (() => onPress(a))}
      onHold={onHold && (() => onHold(a, false))}
      scope={scope}
      statusStyle="dot"
      density={band ? "card" : "row"}
      unseen={bucketOf(a) === "ready"}
      tint
      stale={stale}
      match={hitOf(a)}
      tree={tree}
      draftScope={paneScope(viewScope ?? newTab?.scope ?? NO_SCOPE, a, servers, registry ?? newTab?.sessions)}
      seenMark={onSeen === undefined ? undefined : { scope: paneScope(viewScope ?? newTab?.scope ?? NO_SCOPE, a, servers, registry ?? newTab?.sessions), onSeen }}
    />
    );
  };
  // A space's rows in the place order, each child under its parent (ADR 0204). Under a query every row is drawn
  // bare, so a match is never folded away; a parent in another space gets a "Started by" line that opens it.
  const placeRows = (g: WorkspaceGroup, rows: readonly AgentView[]) => (
    <PlaceTreeRows
      rows={rows}
      all={allRows}
      nest={hits === null}
      ownBlock={(a) => parentable && hits === null && (relationOf(a.host) ?? 0) >= 2 && placeable(a)}
      onOpenParent={(parent) => onOpen(parent, document.getElementById(rowDomId(paneRowKey(parent))) ?? undefined)}
      render={(a, tree) => row(a, workspaceGroupKey(a) === g.key ? "place" : "herd", false, tree)}
    />
  );

  const summary = (
    <StatusSummaryLine
      id={SUMMARY_ID}
      panes={agents}
      allClear={allClear}
      onJump={onJump}
      // Focus (the keyboard's) lands here when an unpin takes a row off the list, so the line must be able to hold
      // it. Only once pins are in play: with none, the line renders exactly as it did.
      focusable={pins.length > 0 || reveal !== null}
      className={cn(
        // The row around the line (`min-h-11`, below) exists exactly when a switch or an order select does,
        // and it is the 44px the reach fills; the line alone has no room for it.
        (onNeedsYouOnlyChange || onOrderChange) && cn("min-w-0 flex-1", SUMMARY_LINE_TAP_TARGET),
        "transition-opacity",
        stale && "opacity-50",
      )}
    />
  );

  // THE SWITCH ENDS THE SUMMARY LINE'S ROW (ADR 0085). The same markup is drawn invisibly on a tab
  // that has none, so the row's width never depends on the tab. It is drawn only when the route gave
  // it a way to flip.
  const switchSlot = onNeedsYouOnlyChange && (
    <NeedsYouSwitch on={needsYouOnly} onChange={onNeedsYouOnlyChange} />
  );

  // The order select is drawn only when the route can store the answer; a change of order asks for
  // a new reading (the freeze, ADR 0071), and a re-read of the order already chosen is no longer a
  // gesture: a select reports a change, never a tap on the value it already shows.
  const orderSlot = onOrderChange && (
    <PaneOrderSelect
      order={order}
      className="shrink-0"
      onChange={(next) => {
        reread();
        onOrderChange(next);
      }}
    />
  );

  // The workspace filter, the magnifier and the field under the bar: one definition for the phone's two rows
  // and the large screen's one.
  const filterSelect = (className: string) => (
    <WorkspaceFilter
      className={className}
      entries={strip}
      isolatedKeys={isolatedKeys}
      isHidden={(g) => hiddenSet.has(workspacePrefKey(g))}
      servers={servers}
      onIsolate={(chosen) => onIsolate?.(chosen.map(workspacePrefKey))}
      onShowHidden={onToggleHidden && ((hiddenGroups) => hiddenGroups.forEach((g) => onToggleHidden(workspacePrefKey(g))))}
      onShowMachine={onShowMachine}
    />
  );
  const magnifier = offered && filterEntry === "button" && (
    <ToggleButton
      pressed={filter.query !== ""}
      onPressedChange={toggleField}
      label={t("sessionFilter.toggle")}
      icon={<Icon name="search" className="size-4 shrink-0" />}
    />
  );
  const fieldSlot = offered && (
    <FieldSlot open={filterEntry === "always" || filter.open} animated={filterEntry === "button"} hidden={renderBody !== undefined}>
      <SessionFilterField
        query={filter.query}
        onQuery={filter.setQuery}
        shown={shownRows.length}
        total={baseRows.length}
        onGo={goFirst}
        inputRef={fieldRef}
        onEscapeEmpty={filterEntry === "button" ? () => filter.setOpen(false) : undefined}
      />
    </FieldSlot>
  );

  // THE DASHBOARD ON A LARGE SCREEN (ADR 0158). The same filters, freeze and rows as the phone's list, laid
  // out as a band of what needs you over a grid of fixed Space columns, and the control block as one row.
  if (wide !== undefined) {
    const { columns } = wide;
    // THE BAND is a copy, drawn from the Spaces the filters left, in the list's order. A session in it keeps its
    // row in its Space. While the list is held under a finger, who needs you is what the finger found, so a
    // session that just began to wait does not open the band and push the grid from under the thumb. With the
    // needs-you switch on the grid already says it, so the band closes.
    const heldNeeds = stillAgents.frozen !== null || stillShells.frozen !== null ? frozenNeedsKeys(stillAgents.frozen, stillShells.frozen) : null;
    const waiting = needsYouOnly
      ? NO_PANES
      : waitingPanes(shown, heldNeeds === null ? needsYou : (p) => heldNeeds.has(paneRowKey(p))).filter(keep);
    const bandOpen = waiting.length > 0;
    const place = !ranked && bestRows === null && !renderBody;
    // THE LANDING (open_space, lib/space-landing.ts): the Dashboard opened at one space. What this list narrows
    // by (the workspace choice, hide, the machine, the needs-you switch, the filter text) is read as it stands,
    // and the component clears the one that hides the space. The sort is never touched.
    const askedKey = peekSpaceLanding();
    const asked = askedKey === null ? undefined : groups.find((g) => g.key === askedKey);
    const askedColumn = asked === undefined || !place ? undefined : drawnShown.find((d) => d.group === asked);
    const askedRows = asked === undefined ? NO_PANES : shownRows.filter((p) => workspaceGroupKey(p) === asked.key);
    const askedFirst = askedColumn?.rows[0] ?? askedRows[0];
    const landing =
      askedKey === null ? null : (
        <SpaceLanding
          facts={{
            exists: asked !== undefined,
            choiceExcludes: asked !== undefined && isolatedGroups.length > 0 && !isolatedGroups.includes(asked),
            hiddenSpace: asked !== undefined && isolatedGroups.length === 0 && hiddenSet.has(workspacePrefKey(asked)),
            hiddenMachine: asked !== undefined && isolatedGroups.length === 0 && machineHidden.has(groupHost(asked)),
            needsYouHides: asked !== undefined && needsYouOnly && asked.panes.some((p) => !isPinned(p)) && !drawn.some((d) => d.group === asked),
            queryHides: asked !== undefined && hits !== null && askedRows.length === 0 && baseRows.some((p) => workspaceGroupKey(p) === asked.key),
            drawn: askedFirst !== undefined,
          }}
          clear={{
            workspaceChoice: () => {
              if (asked !== undefined) onIsolate?.(groups.filter((x) => x === asked || isolatedGroups.includes(x)).map(workspacePrefKey));
            },
            hiddenSpace: () => {
              if (asked !== undefined) onToggleHidden?.(workspacePrefKey(asked));
            },
            hiddenMachine: () => {
              if (asked !== undefined) onShowMachine?.(groupHost(asked));
            },
            needsYouOnly: () => onNeedsYouOnlyChange?.(false),
            query: () => filter.setQuery(""),
          }}
          columnId={askedColumn === undefined || asked === undefined ? null : groupDomId(asked.key)}
          rowId={askedFirst === undefined ? null : rowDomId(paneRowKey(askedFirst))}
        />
      );
    return (
      <div ref={listRoot} data-slot="wide-dashboard" className="flex flex-col pb-4">
        {landing}
        {/* THE COMMAND ROW STAYS (ADR 0158, addendum 2026-11-21): the summary, the filter, the order, the switch, the
            magnifier and New, sticky under the header on the page plane, so New and the filter are always in reach.
            It wears the page's own ground (the theme's grain, fixed to the window like the page's, which never scrolls),
            so it is no band of its own. It reaches over the gutters so a focus ring at a card's edge passes under it, and it tells the scroller
            its height (`scroll-padding-top`), so a row brought into view by focus or a jump stops below it. */}
        <div ref={setCommandRow} data-slot="wide-command-row" className="sticky top-0 z-10 -mx-6 flex flex-col gap-1 bg-background px-6 pb-3 pt-1 [background-attachment:fixed] [background-image:var(--ground-image)] [background-size:var(--ground-size)]">
          <div className="flex min-h-11 items-center gap-3">
            {summary}
            {filterSelect("w-72 shrink-0")}
            {orderSlot}
            <div className="-mr-2 flex shrink-0 items-center">
              {switchSlot}
              {magnifier}
            </div>
            {wide.tail}
          </div>
          {fieldSlot}
        </div>
        <div aria-hidden className="h-2 shrink-0" />

        <Collapse open={bandOpen}>
          {bandOpen ? (
            <WaitingBand count={waiting.length} columns={columns}>
              {waiting.map((a) => row(a, "herd", true))}
            </WaitingBand>
          ) : null}
        </Collapse>

        <div className="flex flex-col gap-5">
          {bestRows === null && pinnedShown.length > 0 && (
            <section id={PINNED_ID} aria-labelledby={PINNED_HEADING_ID} className="flex scroll-mt-4 flex-col gap-2">
              <SectionHeader id={PINNED_HEADING_ID} label={t("home.pinned.title")} />
              <ListColumns rows={pinnedShown} columns={columns} renderRow={(a) => row(a, "herd")} />
            </section>
          )}

          {pinHintHere && <PinHint open={pinHintOpen} onFocusLeaves={focusFirstRow} width={SPACE_WIDTH} />}

          {bestRows === null && ranked && rankedShown.length > 0 && (
            <section id={RANKED_ID} aria-labelledby={RANKED_HEADING_ID} className="flex scroll-mt-4 flex-col gap-2">
              <SectionHeader
                id={RANKED_HEADING_ID}
                label={t(order === "cache" ? "paneOrder.coldest" : "paneOrder.recent")}
                count={rankedShown.length}
                tone="strong"
                className="min-h-7"
              />
              <ListColumns rows={rankedShown} columns={columns} renderRow={(a) => row(a, "herd")} />
            </section>
          )}

          {place && drawnShown.length > 0 && (
            <SpaceGrid columns={columns}>
              {machineRuns(drawnShown).map((run) => (
                <MachineRun key={run.host} host={run.host} spaces={run.items.length} columns={columns}>
                  {run.items.map(({ group: g, rows }) => (
                    <div key={g.key} {...reorder} className="contents">
                      <WideSpace group={g} id={groupDomId(g.key)} trailing={headingNewTab(g)}>
                        {placeRows(g, rows)}
                      </WideSpace>
                    </div>
                  ))}
                </MachineRun>
              ))}
            </SpaceGrid>
          )}

          {bestRows !== null && bestRows.length > 0 && (
            <div data-slot="dash-best">
              <ListColumns rows={bestRows} columns={columns} renderRow={(a) => row(a, "herd")} />
            </div>
          )}

          {hits !== null && shownRows.length === 0 && <SessionFilterEmpty query={filter.query.trim()} onClear={() => filter.setQuery("")} />}
        </div>
      </div>
    );
  }

  return (
    <div ref={listRoot} className="flex flex-col gap-5 px-4 pb-4 pt-1">
      {/* THE TOP OF THE DASHBOARD, one control block (2026-10-07, Altan's pick of "One control bar"):
          ONE line of state words with the needs-you switch at its right end, then ONE row of two
          selects, the workspace filter on the left and the pane order on the right. It replaced a chip
          strip, a counts line with no words and three glyph toggles, which spread the same four
          controls over three rows. Header unchanged above it, the list below.
          Every row of the block is 44px and the block draws the same on every pane tab: a tab with
          its own body (Changes) keeps the switch and the order select as invisible slots, so a switch
          between tabs moves neither the line nor the row nor anything below it (DESIGN.md §2,
          `e2e/dashboard-footer.spec.ts`). The workspace filter stays live on Changes, where it
          narrows the workspaces that body lists.
          The workspace filter is the old strip's filter, whole: its sheet's rows run in the list's own
          order, each with its state in words, the chosen workspaces show (issue #527), a hidden
          workspace or machine has its way back as a row (components/dash-selects.tsx). */}
      <div className="flex flex-col gap-1">
        {/* The twenty-times-a-day glance, in ONE slot of one height: every state counted, with its
            word where the line has room for it, once for the whole dashboard (the headings below
            repeat the numbers, not the words). The all-clear check leads when nothing needs you. A
            tap goes to the first workspace holding something urgent. The switch sits 8px into the
            gutter so its glyph, not its 44px box, lines up with the page edge. */}
        {switchSlot || orderSlot ? (
          <div className="flex min-h-11 items-center justify-between gap-2">
            {summary}
            {switchSlot && (
              <div className={cn("-mr-2 shrink-0", renderBody !== undefined && "invisible")} aria-hidden={renderBody !== undefined ? true : undefined}>
                {switchSlot}
              </div>
            )}
          </div>
        ) : (
          summary
        )}
        <div className="flex items-center gap-2">
          {filterSelect(cn("min-w-0 flex-1", narrowFilter && "max-w-80"))}
          {orderSlot && (
            <div className={cn("shrink-0", renderBody !== undefined && "invisible")} aria-hidden={renderBody !== undefined ? true : undefined}>
              {orderSlot}
            </div>
          )}
          {/* THE MAGNIFIER (M97, the `button` entry): the filter's way in, at the bar's right end and 8px
              into the gutter like the needs-you switch above it, so the two glyphs stand in one column.
              Drawn only above five session rows, so a short list's bar is exactly what it was. It reads
              pressed while a query is set, so a filtered list is never a mystery with the field closed. */}
          {magnifier && (
            <div className={cn("-mr-2 shrink-0", renderBody !== undefined && "invisible")} aria-hidden={renderBody !== undefined ? true : undefined}>
              {magnifier}
            </div>
          )}
        </div>
        {/* THE FIELD, under the bar: opened by the magnifier through Collapse (a state arriving), or always
            standing (`always`, no autofocus). On the Changes tab it stays in place, invisible. The
            opened field closes on an Escape on an empty field; the first Escape only clears. */}
        {fieldSlot}
      </div>

      {/* PINNED, the first group on every pane tab (ADR 0070; the Crew tab lists machines and draws none): under the summary line, so the strip and the
          line keep their place on every tab. The heading is the section voice the switcher's Shells
          and Launch wear, muted, with no dot and no count: a pinned pane is counted by its own
          workspace's heading, and no two headings count one pane. The muted voice also keeps it
          apart from a workspace that happens to be called "Pinned". No per-row glyph: the group is
          the mark. Nothing pinned, nothing drawn. On Changes these are panes, and a tap opens the
          pane; the workspace rows below keep their change rows. */}
      {bestRows === null && pinnedShown.length > 0 && (
        <section
          id={PINNED_ID}
          aria-labelledby={PINNED_HEADING_ID}
          className="flex scroll-mt-4 flex-col gap-2"
        >
          <SectionHeader id={PINNED_HEADING_ID} label={t("home.pinned.title")} />
          <ListGroup>{pinnedShown.map((a) => row(a, "herd"))}</ListGroup>
        </section>
      )}

      {/* THE PIN HINT (M38/02), in the place the Pinned group takes: directly under the summary line
          while nothing is pinned. It sits AFTER the Pinned section, so on the first pin the group lands
          in its final place at once and the line slides shut below it, rather than the group sliding
          up as the line leaves above it. Mounted on the Dashboard with the switch off only, so a tab
          or switch change drops it with the rest of the body instead of playing its exit. */}
      {pinHintHere && <PinHint open={pinHintOpen} onFocusLeaves={focusFirstRow} />}

      {renderBody?.(shown)}

      {/* By workspace. The heading IS the landmark: full ink, its own case, and it lights up with a
          mark and a count when a pane inside needs you. Flat rows in ONE bordered group. Under Needs
          you with nothing urgent, no group is left, and the summary line's all-clear above is the
          whole answer (with the Pinned group under it, when pins exist): no empty list, no second
          message.
          The heading ends in a "+" that opens a new tab in that workspace (M40/03). `min-h-7` is the
          "+"'s 28px, reserved on EVERY strong heading, drawn or not, so no heading's height depends
          on a machine's capability or on a state (DESIGN.md §2). A workspace with no heading here (all
          its panes pinned, hidden or filtered out, or nothing of it urgent with the needs-you switch on) has no "+";
          the space view keeps its own. */}
      {/* IN ACTIVITY OR CACHE ORDER the workspace groups give way to ONE list under one heading that
          names the order in words, as the switcher's does (ADR 0071). No workspace heading and so no
          per-heading "+": a rank crosses every workspace, and a heading cannot answer a question
          asked across all of them. The workspace filter above keeps its choices. Each row is a `herd` row, whose
          line 2 names its place (`space › tab`), so a row still says which workspace it is in. */}
      {!renderBody && bestRows === null && ranked && rankedShown.length > 0 && (
        <section id={RANKED_ID} aria-labelledby={RANKED_HEADING_ID} className="flex scroll-mt-4 flex-col gap-2">
          <SectionHeader
            id={RANKED_HEADING_ID}
            label={t(order === "cache" ? "paneOrder.coldest" : "paneOrder.recent")}
            count={rankedShown.length}
            tone="strong"
            className="min-h-7"
          />
          <ListGroup>{rankedShown.map((a) => row(a, "herd"))}</ListGroup>
        </section>
      )}

      {!renderBody && bestRows === null && !ranked && drawnShown.map(({ group: g, rows }) => (
        <section key={g.key} id={groupDomId(g.key)} className="flex scroll-mt-4 flex-col gap-2">
          <SectionHeader
            label={g.heading ?? g.label}
            fade={g.key}
            tone="strong"
            mark={urgentMark(g)}
            className="min-h-7"
            trailing={
              <>
                <StatusCounts panes={g.panes} className="shrink-0 text-[11px] text-muted-foreground" />
                {headingNewTab(g)}
              </>
            }
          />
          <ListGroup {...reorder}>{placeRows(g, rows)}</ListGroup>
        </section>
      ))}

      {/* BEST MATCH FIRST (the playground round's alternative order): one flat list with no heading, the
          count line above already saying how many it holds. */}
      {!renderBody && bestRows !== null && bestRows.length > 0 && (
        <div data-slot="dash-best" className="flex flex-col gap-2">
          <ListGroup>{bestRows.map((a) => row(a, "herd"))}</ListGroup>
        </div>
      )}

      {/* Nothing matches: one line and the way out, in the list's place. */}
      {hits !== null && shownRows.length === 0 && (
        <SessionFilterEmpty query={filter.query.trim()} onClear={() => filter.setQuery("")} />
      )}
    </div>
  );
}

/**
 * The filter field's place under the control bar. `animated` (the magnifier's entry) opens and closes it
 * through `Collapse`, the sanctioned way for an in-flow surface to arrive; otherwise it stands. `hidden`
 * keeps the room and draws nothing (the Changes tab, which has no session rows to filter), so a change of
 * tab moves nothing.
 */
function FieldSlot({
  open,
  animated,
  hidden,
  children,
}: {
  open: boolean;
  animated: boolean;
  hidden: boolean;
  children: ReactNode;
}) {
  const body = (
    <div className={cn(hidden && "invisible")} aria-hidden={hidden ? true : undefined}>
      {children}
    </div>
  );
  return animated ? <Collapse open={open}>{body}</Collapse> : body;
}

/** The phone pairing block as the empty Dashboard shows it: a card in the column, left-aligned text. */
function PhonePairingCard() {
  return (
    <Card className="mt-6 w-full max-w-sm gap-0 p-4 text-left text-foreground">
      <PairWithPhone />
    </Card>
  );
}
