import { groupPanesByTab } from "@/lib/spaces";
import { CrossfadeText } from "@/components/ui/crossfade-text";
import { paneScope, spaceKey, tabKey } from "@/lib/hosts";
import { tabTitle } from "@/lib/pane-name";
import { bucketOf } from "@/lib/triage";
import type { AgentView, ServerSummary, SessionSummary, TabView, WorkspaceView } from "@/lib/types";
import type { Scope } from "@/lib/scope";
import { AgentCard } from "./agent-card";
import { PlaceTreeRows } from "./place-tree";
import { useReorderDrag } from "@/hooks/use-reorder-drag";
import { canPlace, canReorder, type SpaceMove } from "@/lib/order-move";
import { usePaneRelation } from "@/hooks/use-pane-relation";
import { t, tn } from "@/lib/i18n";
import { useLocale } from "@/hooks/use-locale";

interface SpaceViewProps {
  workspace: WorkspaceView;
  tabs: TabView[];
  agents: AgentView[];
  shellPanes: AgentView[];
  /** Selected tab id, or null for "All" (every tab as a labelled section). */
  selectedTab: string | null;
  /** Open a row — the PANE, not its id (ids repeat across machines). Handed the row's button. */
  onOpen: (pane: AgentView, row?: HTMLElement) => void;
  /** A row's glide key, its pane's path (lib/glide.ts, the `pane` pair). Omit and no row glides. */
  glideKeyOf?: (pane: AgentView) => string;
  /** The finger landed on a row (lib/pane-prefetch.ts). */
  onPress?: (pane: AgentView) => void;
  /** Hold on a row opens the pane actions sheet; `movable` is the row's `canReorder` answer, the one its drag read. */
  onHold?: (pane: AgentView, movable: boolean) => void;
  /** A drop that moves a pane inside its tab or its whole tab in the space (ADR 0202). Given only where the device may write. */
  onMove?: (pane: AgentView, move: SpaceMove) => Promise<boolean | void> | void;
  /**
   * A drop that puts a pane under another one of this space, or a child out to the roots (`parent: null`) (ADR 0205). Given
   * only where the device may write; the rows take it only where the space's machine says `paneRelation` 2 or more.
   */
  onParent?: (pane: AgentView, parent: AgentView | null) => Promise<boolean | void> | void;
  /** The unseen mark is a control (components/seen-mark-target.tsx); this runs after a mark. Given only where the device may write. */
  onSeen?: () => void;
  /** The machine this space is on — the WORKSPACE's host, not the crew's lead. Undefined when solo. */
  host?: string;
  /**
   * The view's address, the machine list and the session registry: each row's own address (`paneScope`) is
   * what its composer saves a draft under, for the pencil of an unsent draft (ui/draft-mark.tsx). Omit and
   * the rows read the lead's primary session.
   */
  scope?: Scope | undefined;
  servers?: readonly ServerSummary[] | undefined;
  sessions?: readonly SessionSummary[] | undefined;
}

// One space's panes, grouped by tab (agents AND bare shells). Tab selection + creation live in the
// TabStrip header row above; here we render either the selected tab's panes, or every tab as a
// labelled section when "All" is active. A freshly-created tab's shell shows up here so you can open
// it and launch your own agent.
export function SpaceView({
  workspace,
  tabs,
  agents,
  shellPanes,
  selectedTab,
  onOpen,
  glideKeyOf,
  onPress,
  onHold,
  onMove,
  onParent,
  onSeen,
  host,
  scope,
  servers,
  sessions,
}: SpaceViewProps) {
  useLocale();
  // The relation contract's number of this space's machine (ADR 0205): a row takes a drop onto it, and a child moves by hand, from 2.
  const relation = usePaneRelation(host);
  const parentable = onParent !== undefined && (relation ?? 0) >= 2;
  const placeable = (p: AgentView) => canPlace({ route: relation, writable: onParent !== undefined, source: p.relation?.source, unpaned: p.unpaned === true });
  const paneOfKey = (key: string) => [...agents, ...shellPanes].find((p) => p.paneId === key && p.workspaceId === workspace.workspaceId);
  // HOLD, THEN DRAG a row across its whole space (ADR 0202). All tab sections share one host so a drag can cross tabs.
  const reorder = useReorderDrag({
    axis: "y",
    enabled: onMove !== undefined || parentable,
    scroller: () => (document.scrollingElement instanceof HTMLElement ? document.scrollingElement : null),
    onSpaceMove: (key, move) => {
      const pane = [...agents, ...shellPanes].find((p) => p.paneId === key && p.workspaceId === workspace.workspaceId);
      return pane === undefined ? undefined : onMove?.(pane, move);
    },
    onParent: (key, parent) => {
      const pane = paneOfKey(key);
      const target = parent === null ? null : paneOfKey(parent);
      return pane === undefined || target === undefined ? false : onParent?.(pane, target);
    },
    // A row that can move opens its menu from the list's hold (hooks/use-row-hold.ts): at the lift of a still hold.
    onMenu: (key) => {
      const pane = [...agents, ...shellPanes].find((p) => p.paneId === key && p.workspaceId === workspace.workspaceId);
      if (pane !== undefined) onHold?.(pane, true);
    },
  });
  // Host-qualified: another machine's `w1` is not this space, however identically it is numbered.
  const allGroups = groupPanesByTab(workspace.workspaceId, tabs, agents, shellPanes, host);
  const groups = selectedTab ? allGroups.filter((g) => g.tabId === selectedTab) : allGroups;

  return (
    <div {...reorder} className="flex flex-col gap-5 px-4 py-4">
      <div>
        <h2 className="truncate text-sm font-semibold">
          <CrossfadeText text={workspace.label} identity={spaceKey(host, workspace.workspaceId)} />
        </h2>
        <p className="text-xs text-muted-foreground">
          {tn("space.view.tabCount", workspace.tabCount)} ·{" "}
          {tn("space.view.paneCount", workspace.paneCount)}
        </p>
      </div>

      {groups.map((g) => (
        <section key={g.tabId} className="flex flex-col gap-2">
          {selectedTab === null && (
            <h3 className="flex items-center text-xs font-semibold label-caps text-muted-foreground">
              {/* A positional label is not a name (lib/pane-name.ts § tabTitle): a tab the
                  multiplexer only numbered heads its group with `tab 2`, the same words and the
                  same lighter ink every other surface gives it, instead of with the multiplexer's
                  raw number. Only an empty label falls to the dot the tab strip gives it. The label
                  stays the heading's spoken text either way. */}
              {(() => {
                const title = tabTitle(g.label);
                if (title === null) {
                  return (
                    <>
                      <span aria-hidden="true" className="size-1 rounded-full bg-current opacity-50" />
                      <span className="sr-only">{g.label}</span>
                    </>
                  );
                }
                const tabId = tabKey(host, g.tabId);
                return title.positional ? (
                  <span className="text-muted-foreground/70">{title.text}</span>
                ) : (
                  <CrossfadeText text={g.label} identity={tabId} />
                );
              })()}
            </h3>
          )}
          {g.panes.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("space.view.emptyTab")}</p>
          ) : (
            <div className="flex flex-col gap-2">
              {/* scope="tab": this list already sits under its space heading and per-tab section,
                  so the cards lead with each pane's own name rather than repeating both. */}
              {/* Each child under its parent in the tab's place order (ADR 0204). */}
              <PlaceTreeRows
                rows={g.panes}
                all={groups.flatMap((x) => x.panes)}
                onOpenParent={(parent) => onOpen(parent)}
                ownBlock={(p) => parentable && placeable(p)}
                render={(p, tree) => (
                <AgentCard
                  key={p.paneId}
                  agent={p}
                  tree={tree}
                  // THE ROW CAN MOVE (lib/order-move.ts `canReorder`), read where `onMove` was given (routes/space.tsx). A
                  // child drawn under its parent moves with it: no order key (ADR 0204, lib/pane-tree.ts `treeMoveIds`).
                  {...(canReorder({ route: onMove === undefined ? undefined : 1, writable: onMove !== undefined, nested: tree?.nested === true }) ||
                  (parentable && tree?.nested === true && placeable(p))
                    ? { order: { key: p.paneId, group: workspace.workspaceId, tab: p.tabId } }
                    : {})}
                  {...(parentable ? { drop: { id: p.paneId, group: workspace.workspaceId, under: tree?.nested === true ? tree.under : undefined } } : {})}
                  onClick={(el) => onOpen(p, el)}
                  glideKey={glideKeyOf?.(p)}
                  onPress={onPress && (() => onPress(p))}
                  onHold={onHold && (() => onHold(p, false))}
                  unseen={bucketOf(p) === "ready"}
                  scope="tab"
                  draftScope={paneScope(scope ?? {}, p, servers, sessions)}
                  seenMark={onSeen === undefined ? undefined : { scope: paneScope(scope ?? {}, p, servers, sessions), onSeen }}
                />
                )}
              />
            </div>
          )}
        </section>
      ))}

      {groups.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {selectedTab ? t("space.view.noPanesInTab") : t("space.view.noPanesInSpace")}
        </p>
      )}
    </div>
  );
}
