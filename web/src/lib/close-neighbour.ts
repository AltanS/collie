import { useCallback, useEffect, useRef } from "react";

import { hostKey } from "@/lib/hosts";
import { workspaceGroupKey } from "@/lib/pane-groups";
import { panesOfTab } from "@/lib/pane-ordinal";
import type { AgentView, TabView } from "@/lib/types";

/**
 * WHERE THE OPERATOR LANDS WHEN THE TAB OR THE PANE THEY ARE IN CLOSES.
 *
 * Closing the open tab or pane reads like closing a browser tab: you stay in the same place and
 * land on its neighbour, and go Home only when nothing is left to land on. One walk serves both
 * closes, so the two can never disagree about which neighbour comes first.
 */

/** What the walk reads: the snapshot's tabs and panes (agents and shells), the lists the strips draw. */
export interface CloseHerd {
  tabs: readonly TabView[];
  agents: readonly AgentView[];
  shellPanes: readonly AgentView[];
}

/**
 * The items after the closed one in the order they should be tried: the next one first, the rest
 * forward, then the ones before it, nearest first. So closing the middle of three lands right,
 * closing the last lands left, and an empty neighbour never strands the walk.
 *
 * An index outside the list (the closed item is not in it) tries everything in order.
 */
export function neighbourOrder<T>(items: readonly T[], closedIndex: number): T[] {
  if (closedIndex < 0) return [...items];
  return [...items.slice(closedIndex + 1), ...items.slice(0, closedIndex).toReversed()];
}

/**
 * THE STRIPS AS THEY WERE BEFORE THE CLOSE.
 *
 * The herd snapshot can drop the closed pane or tab before the landing is computed (the close is
 * a request, the poll that follows it is not ours to order). The neighbour is the one in the strip
 * the person saw, so the order is read from the snapshot that still held the closed item and passed
 * in. Ids only: what is there to land on is decided against the latest snapshot at navigation time.
 */
export interface CloseOrder {
  /** The pane ids of the closed pane's tab, in the pane strip's order. */
  row: readonly string[];
  /** The tab ids of the closed item's space on its machine, in the tab strip's order. */
  tabs: readonly string[];
}

function stripOf(agent: AgentView, herd: CloseHerd): TabView[] {
  return herd.tabs.filter((tab) => tab.workspaceId === agent.workspaceId && hostKey(tab) === hostKey(agent));
}

/** Read the strips of `agent`'s tab and space from `herd`: call it while the closed item is still in it. */
export function closeOrderOf(agent: AgentView, herd: CloseHerd): CloseOrder {
  return {
    row: panesOfTab(agent, herd.agents, herd.shellPanes).map((p) => p.paneId),
    tabs: stripOf(agent, herd).map((tab) => tab.tabId),
  };
}

/** The earlier order, then what the latest snapshot added to it: a new item stays reachable, at the end. */
function withNewcomers(before: readonly string[] | undefined, now: readonly string[]): readonly string[] {
  if (before === undefined) return now;
  return [...before, ...now.filter((id) => !before.includes(id))];
}

/**
 * The pane to land on after the tab `tabId` of `agent`'s space closes: the first pane of the
 * nearest tab, in the tab strip's order. `undefined` when no other tab of the space holds a pane.
 *
 * The strip's order is `tabs` of this space on this machine, which is what TabStrip draws. Pane
 * and tab ids repeat on every machine and session of a crew (`w1:t1`), so a candidate counts only
 * on the closed tab's own machine, and a pane only in its own space and session: the walk never
 * jumps to another machine.
 *
 * The candidate tab's first pane is the first of ITS pane strip (`panesOfTab`: agents, then shells,
 * each by the tab position), not the first in list order. `before` is the order read ahead of the
 * close ({@link closeOrderOf}); a candidate the latest snapshot no longer holds is skipped.
 */
export function landingAfterTabClose(
  agent: AgentView,
  tabId: string,
  herd: CloseHerd,
  before?: CloseOrder,
): AgentView | undefined {
  const tabs = withNewcomers(
    before?.tabs,
    stripOf(agent, herd).map((tab) => tab.tabId),
  );
  const space = workspaceGroupKey(agent);
  const panes = [...herd.agents, ...herd.shellPanes].filter((p) => workspaceGroupKey(p) === space);
  for (const candidate of neighbourOrder(tabs, tabs.indexOf(tabId))) {
    if (candidate === tabId) continue;
    const any = panes.find((p) => p.tabId === candidate);
    if (any === undefined) continue;
    const target = panesOfTab(any, herd.agents, herd.shellPanes)[0];
    if (target !== undefined) return target;
  }
  return undefined;
}

/**
 * The pane to land on after `agent`'s pane closes: a neighbour in the SAME tab, in the pane strip's
 * order (`panesOfTab`, agents and shells alike). When the tab holds no other pane, the tab closes
 * with it, and the walk continues with the tab rule (`landingAfterTabClose`).
 * `undefined` when nothing in the space is left to land on.
 *
 * `before` is the order read ahead of the close ({@link closeOrderOf}). Without it the order comes
 * from `herd`, which must then still hold the closed pane, or the walk starts from the first pane.
 */
export function landingAfterPaneClose(agent: AgentView, herd: CloseHerd, before?: CloseOrder): AgentView | undefined {
  const row = panesOfTab(agent, herd.agents, herd.shellPanes);
  const order = withNewcomers(
    before?.row,
    row.map((p) => p.paneId),
  );
  for (const id of neighbourOrder(order, order.indexOf(agent.paneId))) {
    if (id === agent.paneId) continue;
    const sibling = row.find((p) => p.paneId === id);
    if (sibling !== undefined) return sibling;
  }
  return landingAfterTabClose(agent, agent.tabId, herd, before);
}

/**
 * The strips of the pane on screen, as the last snapshot that still held it showed them.
 *
 * A pane or tab close is sent, then its sheet calls back; by then the snapshot may be the one
 * without the closed item. This keeps the order from the last render that still had it. Returns
 * a reader: `orderFor(agent)` gives that order when it was read for `agent`, else `undefined`.
 */
export function useCloseOrder(agent: AgentView | undefined, herd: CloseHerd): (closed: AgentView) => CloseOrder | undefined {
  const last = useRef<{ key: string; order: CloseOrder } | undefined>(undefined);
  const { tabs, agents, shellPanes } = herd;
  useEffect(() => {
    if (agent === undefined) return;
    const order = closeOrderOf(agent, { tabs, agents, shellPanes });
    if (!order.row.includes(agent.paneId)) return;
    last.current = { key: closeKey(agent), order };
  }, [agent, tabs, agents, shellPanes]);
  return useCallback((closed) => (last.current?.key === closeKey(closed) ? last.current.order : undefined), []);
}

function closeKey(agent: AgentView): string {
  return `${workspaceGroupKey(agent)}\u0000${agent.paneId}`;
}
