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
 * The pane to land on after the tab `tabId` of `agent`'s space closes: the first pane of the
 * nearest tab, in the tab strip's order. `undefined` when no other tab of the space holds a pane.
 *
 * The strip's order is `tabs` of this space on this machine, which is what TabStrip draws. Pane
 * and tab ids repeat on every machine and session of a crew (`w1:t1`), so a candidate counts only
 * on the closed tab's own machine, and a pane only in its own space and session: the walk never
 * jumps to another machine.
 */
export function landingAfterTabClose(agent: AgentView, tabId: string, herd: CloseHerd): AgentView | undefined {
  const strip = herd.tabs.filter((tab) => tab.workspaceId === agent.workspaceId && hostKey(tab) === hostKey(agent));
  const space = workspaceGroupKey(agent);
  const panes = [...herd.agents, ...herd.shellPanes].filter((p) => workspaceGroupKey(p) === space);
  const closedIndex = strip.findIndex((tab) => tab.tabId === tabId);
  for (const candidate of neighbourOrder(strip, closedIndex)) {
    if (candidate.tabId === tabId) continue;
    const target = panes.find((p) => p.tabId === candidate.tabId);
    if (target !== undefined) return target;
  }
  return undefined;
}

/**
 * The pane to land on after `agent`'s pane closes: a neighbour in the SAME tab, in the pane strip's
 * order (`panesOfTab`, agents and shells alike). When the tab holds no other pane, the tab closes
 * with it, and the walk continues with the tab rule (`landingAfterTabClose`).
 * `undefined` when nothing in the space is left to land on.
 */
export function landingAfterPaneClose(agent: AgentView, herd: CloseHerd): AgentView | undefined {
  const row = panesOfTab(agent, herd.agents, herd.shellPanes);
  const closedIndex = row.findIndex((p) => p.paneId === agent.paneId);
  const sibling = neighbourOrder(row, closedIndex).find((p) => p.paneId !== agent.paneId);
  if (sibling !== undefined) return sibling;
  return landingAfterTabClose(agent, agent.tabId, herd);
}
