import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRevalidator } from "react-router";

import { RouteHeader, SettingsGear } from "@/components/app-header";
import { PaneActionsSheet } from "@/components/pane-actions-sheet";
import { canReorder } from "@/lib/order-move";
import { tabNestKey, treeMoveIds, treeSpaceMoveRows } from "@/lib/pane-tree";
import { sendMove, sendParent } from "@/components/move-rows";
import { useOrder } from "@/hooks/use-order";
import { ReadOnlyBanner } from "@/components/read-only-banner";
import { SpaceStrip } from "@/components/space-strip";
import { SpaceView } from "@/components/space-view";
import { TabStrip } from "@/components/tab-strip";
import { StatusArea } from "@/components/status-area";
import { ToastViewport } from "@/components/ui/toast-viewport";
import { BuildStamp } from "@/components/build-stamp";
import { UpdateBanner } from "@/components/update-banner";
import { besideOf, useNewTabOrSheet } from "@/hooks/use-new-tab-or-sheet";
import { tabCreateKey, useSpaceActions } from "@/hooks/use-spaces";
import { useNav } from "@/hooks/use-nav";
import { usePaneOpen } from "@/hooks/use-pane-open";
import { useScrollMemory } from "@/hooks/use-scroll-memory";
import { prefetchFolders } from "@/lib/folders";
import { homePath, newPath, panePath, spacePath } from "@/lib/nav";
import { queueSidebarReveal } from "@/lib/new-over";
import { useWidthClass } from "@/hooks/use-width-class";
import { pickTabPane } from "@/lib/tab-pane-memory";
import type { WorkspaceView } from "@/lib/types";
import { ambientHost, paneScope } from "@/lib/hosts";
import { scopeKey } from "@/lib/scope";
import { setStatus } from "@/lib/status";
import { isReadOnly, type AgentView } from "@/lib/types";
import { usePairing } from "@/lib/pairing";
import { useRootData } from "@/lib/route-data";

// Space detail route: one space's tabs + panes, with the space/tab strips for in-space navigation.
// Shares the root snapshot (no own loader), reading :spaceId from the URL — a deep-linkable,
// back-button-friendly drill-in. The SpaceStrip's "All" chip returns to the dashboard.
export function SpaceRoute() {
  const data = useRootData();
  const { spaceId = "" } = useParams();
  const nav = useNav();
  const revalidator = useRevalidator();
  const actions = useSpaceActions();
  const { creatingTab, creatingSpace } = actions;
  // The tab row's "+" offers the machine's agents in a sheet, or makes the shell it always made (M91).
  const plus = useNewTabOrSheet(actions, data.scope);
  // The New page's Favourites and Recent, read once ahead of the tap so the page opens at its final
  // height (lib/folders.ts). Once per mount, for the machine this view shows.
  const folderHost = data.scope?.host;
  const folderSession = data.scope?.session;
  useEffect(() => {
    prefetchFolders({ host: folderHost, session: folderSession });
  }, [folderHost, folderSession]);
  // Either write gate refusing locks the tab strip's rename/close the same way (see ReadOnlyBanner).
  const { refused: notPaired } = usePairing();
  const readOnly = isReadOnly(data.device) || notPaired;
  // Moving a pane in its tab (ADR 0202): where the front machine takes `POST /api/order` and this device may write.
  const orderRoute = useOrder(undefined);
  const canMoveRows = canReorder({ route: orderRoute, writable: !readOnly && data.stale !== true });
  const [held, setHeld] = useState<AgentView | null>(null);
  // Whether the held row can move (lib/order-move.ts `canReorder`), as the list that drew it answered: its Move
  // entries follow the same answer its drag did.
  const [heldMovable, setHeldMovable] = useState(false);
  const holdRow = useCallback((pane: AgentView, movable: boolean) => {
    setHeld(pane);
    setHeldMovable(movable);
  }, []);
  const herd = useMemo(() => [...data.agents, ...data.shellPanes], [data.agents, data.shellPanes]);

  // Tab selection is ephemeral view state (no deep-link need). Reset it when the space changes:
  // navigating /space/a → /space/b does NOT remount this route (same element, new param), so without
  // this the prior space's tab id would leak across. Adjusting during render keeps it in sync with
  // no effect / no extra paint.
  const [tab, setTab] = useState<string | null>(null);
  const [tabSpace, setTabSpace] = useState(spaceId);
  if (tabSpace !== spaceId) {
    setTabSpace(spaceId);
    setTab(null);
    setHeld(null);
  }

  const selectedWs = data.workspaces.find((w) => w.workspaceId === spaceId);

  // ADR 0067: the dashboard is up, another space is sideways, a pane is down.
  const toDashboard = () => nav.up(homePath(data.scope));
  const switchSpace = (id: string) => nav.side(spacePath(id, data.scope));
  const switchTab = (id: string | null) => setTab(id);
  // The machine THIS space is addressed on, not necessarily the one leading the crew. The loader's
  // `ambientSpaces` narrows `data.workspaces`/`data.tabs` to the host `?h=` names before this route
  // ever sees them (or the lead, absent one; untagged rows, i.e. every solo snapshot, pass
  // regardless) — so `selectedWs`, found in that already-narrowed list, is always the addressed
  // host's own space, and pane grouping (keyed on `(host, workspaceId)`) must use the SAME host, not
  // re-derive one from the workspace row. Keying on the lead instead matched nothing and drew every
  // tab as "(empty tab)" (#209). Undefined when solo, which is `undefined` both ways.
  const navHost = ambientHost(data.servers, data.scope.host);
  // A pane is down, and its tap glides the row into the pane header when the pane's read is in time
  // (use-pane-open.ts); the header's back arrow glides it back into this list.
  const paneOpen = usePaneOpen(data.scope, data.servers, data.sessions);

  // Same fix as home.tsx's dashboard scroller, same cause: ScreenTransition remounts this route on
  // every space<->pane move, so the scroller below is a fresh DOM node each time. Keyed on scope +
  // spaceId — a workspace id is host-scoped, so two crew members (or two herdr sessions) can each
  // have their own "space a" with independent positions. See lib/scroll-memory.ts.
  const scrollRef = useScrollMemory<HTMLDivElement>(`space:${scopeKey(data.scope)}:${spaceId}`);

  // Recover from a deleted space: once a healthy snapshot no longer has it, bounce to the dashboard
  // instead of leaving you on an empty shell. Guarded on a connected, non-stale snapshot so a
  // transient poll failure or a reconnect (or an idle-lock remount where the space died while locked)
  // doesn't evict a still-valid one. Mirrors DetailRoute's closed-pane recovery.
  // Tell "closed under you" apart from "deep-link that never resolved": track whether we ever saw
  // this space (ref write during render is idempotent — same pattern as the tab reset above). "Space
  // closed" would misdescribe /space/<bad-id>, which was never open.
  const gone = !selectedWs;
  const everExisted = useRef(false);
  if (selectedWs) everExisted.current = true;
  // Up, once per space: an up can be a step back, and a second one would climb past the dashboard.
  const exited = useRef<string | null>(null);
  useEffect(() => {
    if (gone && data.bridge === "connected" && !data.error && exited.current !== spaceId) {
      exited.current = spaceId;
      setStatus(everExisted.current ? "Space closed" : "Space not found", "info");
      nav.up(homePath(data.scope));
    }
  }, [gone, data.bridge, data.error, data.scope, nav, spaceId]);

  // ON A LARGE SCREEN THE SPACE HAS NO PAGE OF ITS OWN (ADR 0173): the Dashboard shows every
  // Space as a column and the pane view shows a Space's tabs and panes. So `/space/:id` opens the pane view of the
  // Space's open tab, at the pane that tab last showed, with the sidebar on that row (lib/new-over.ts); a Space
  // with no pane has no column there either, and opens the Dashboard at its top. The phone, the tablet and Large-screen layout Off keep this page. The move
  // is sideways (`side`), so Back goes where the space address would have gone back to.
  const wide = useWidthClass() === "expanded";
  const landing = wide && selectedWs !== undefined ? landingPane(selectedWs, [...data.agents, ...data.shellPanes], navHost) : undefined;
  const redirect = !wide || selectedWs === undefined ? null : landing === undefined ? homePath(data.scope) : panePath(landing.paneId, data.scope);
  const landingId = landing?.paneId;
  useEffect(() => {
    if (redirect === null) return;
    if (landingId !== undefined) queueSidebarReveal(landingId);
    nav.side(redirect);
  }, [redirect, landingId, nav]);
  // A Space that is not (or no longer) in the snapshot draws nothing either: the effect above takes it to the Dashboard.
  if (wide) return null;

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-screen-sm flex-1 flex-col">
      {/* The space header: same shell as the dashboard, minus the session switcher (you switch
          sessions from home). Wordmark + shared pill + Settings gear. Launchers live on the
          dashboard's own strip and in the pane switcher sheet, not here. */}
      <RouteHeader
        onHome={toDashboard}
        wordmark
        width="column"
        rightTrail={<SettingsGear scope={data.scope} />}
      />

      {/* Content region below the header: the viewport-clipped scroller, the same shell the
          dashboard uses — the two are one list screen at two depths. `relative` for the reason
          home.tsx gives: an `sr-only` descendant must resolve against this scroller. */}
      <div ref={scrollRef} className="relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto">
        {/* Below the header, so it is content, not viewport chrome: an inset box on this route's
            gutter, like the dashboard's. See read-only-banner.tsx. */}
        <ReadOnlyBanner device={data.device} />

        {selectedWs && (
          <>
            <SpaceStrip
              workspaces={data.workspaces}
              agents={data.agents}
              host={navHost}
              selected={spaceId}
              onSelect={(id) => (id === null ? toDashboard() : switchSpace(id))}
              onNewSpace={() => nav.down(newPath({ machine: data.scope.host, session: data.scope.session }))}
              creatingSpace={creatingSpace}
              onBack={toDashboard}
              scope={data.scope}
              readOnly={isReadOnly(data.device) || notPaired}
              savedCopy={data.stale === true}
              onRenamed={() => revalidator.revalidate()}
            />
            <TabStrip
              workspaceId={selectedWs.workspaceId}
              host={navHost}
              tabs={data.tabs}
              agents={data.agents}
              selected={tab}
              onSelect={switchTab}
              onNewTab={(workspaceId) =>
                plus.request({
                  workspaceId,
                  label: selectedWs.label,
                  beside: besideOf([...data.agents, ...data.shellPanes], workspaceId, navHost),
                })
              }
              onNewStarters={() => nav.down(newPath({ machine: data.scope.host, session: data.scope.session }))}
              creatingTab={creatingTab.has(tabCreateKey(selectedWs.workspaceId, data.scope))}
              scope={data.scope}
              readOnly={isReadOnly(data.device) || notPaired}
              savedCopy={data.stale === true}
              onRenamed={() => revalidator.revalidate()}
              // Closing the tab you're filtered to would strand you on an empty view — fall back to
              // "All" (setTab(null)) in that case; either way revalidate so it drops out of the strip.
              onClosed={(tabId) => {
                if (tab === tabId) setTab(null);
                revalidator.revalidate();
              }}
            />
            <main className="flex-1">
              <SpaceView
                workspace={selectedWs}
                tabs={data.tabs}
                agents={data.agents}
                shellPanes={data.shellPanes}
                selectedTab={tab}
                onOpen={paneOpen.open}
                glideKeyOf={paneOpen.glideKeyOf}
                onPress={paneOpen.press}
                onHold={holdRow}
              {...(!readOnly && data.stale !== true ? { onSeen: () => void revalidator.revalidate() } : {})}
                {...(canMoveRows ? { onMove: (pane: AgentView, move) => sendMove(move, paneScope(data.scope, pane, data.servers, data.sessions), () => revalidator.revalidate()) } : {})}
                {...(!readOnly && data.stale !== true ? { onParent: (pane: AgentView, parent: AgentView | null) => sendParent(pane.paneId, parent?.paneId ?? null, paneScope(data.scope, pane, data.servers, data.sessions), () => revalidator.revalidate()) } : {})}
                host={navHost}
                scope={data.scope}
                servers={data.servers}
                sessions={data.sessions}
              />
            </main>
            {plus.sheet}
          </>
        )}

        {/* An available update / needed restart, then the build stamp (which bundle you're
            running, with a stale-cache nudge). */}
        <UpdateBanner className="px-4 pt-3" />
        <BuildStamp className="px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)_+_0.5rem)]" />
      </div>

      {/* Status overlay, anchored to the bottom of the viewport. Stays outside the scroller. Same
          call as the dashboard's, and for the same reason: no composer down there to collide with.
          ToastViewport owns the position — see the note on home.tsx's copy. */}
      <ToastViewport>
        <StatusArea />
      </ToastViewport>

      <PaneActionsSheet
        open={held !== null}
        onClose={() => setHeld(null)}
        pane={held}
        scope={held === null ? data.scope : paneScope(data.scope, held, data.servers, data.sessions)}
        readOnly={readOnly}
        savedCopy={data.stale === true}
        onRenamed={() => revalidator.revalidate()}
        onClosed={() => revalidator.revalidate()}
        herd={herd}
        onSeenChange={() => revalidator.revalidate()}
        // Put under another session, or out of its parent (ADR 0205): a space's list is always in place order.
        parent={{ tabs: data.tabs }}
        // Move up and down (ADR 0202): across the whole space when showing all tabs, or within the selected tab.
        // A space's view nests by tab, so only roots take part, and a child drawn under its parent has none (ADR 0204).
        {...(held !== null && heldMovable
          ? tab === null
            ? { move: { rows: treeSpaceMoveRows(herd, held, tabNestKey, data.tabs), axis: "y" as const } }
            : { move: { ids: treeMoveIds(herd, held, tabNestKey), axis: "y" as const } }
          : {})}
      />
    </div>
  );
}

/** The pane `/space/:id` opens on a large screen: the open tab's last pane (lib/tab-pane-memory.ts), else the Space's first. */
export function landingPane(space: WorkspaceView, panes: readonly AgentView[], host: string | undefined): AgentView | undefined {
  const here = panes.filter((p) => p.workspaceId === space.workspaceId && (p.host ?? undefined) === host);
  const tabId = space.activeTabId;
  const inTab = here.filter((p) => p.tabId === tabId);
  return pickTabPane(inTab.length > 0 ? inTab : here, { host, tabId });
}
