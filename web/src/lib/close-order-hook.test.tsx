import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { landingAfterPaneClose, useCloseOrder, type CloseHerd } from "./close-neighbour";
import type { AgentView, TabView } from "@/lib/types";

function pane(paneId: string, position: number): AgentView {
  return {
    paneId,
    workspaceId: "w1",
    workspaceLabel: "proj",
    workspaceNumber: 1,
    tabId: "w1:t1",
    tabPosition: position,
    agent: "claude",
    status: "idle",
    cwd: "/home/proj",
    focused: false,
    kind: "agent",
  };
}

interface Props {
  agent: AgentView | undefined;
  herd: CloseHerd;
}

const tabs: TabView[] = [{ tabId: "w1:t1", workspaceId: "w1", number: 1, label: "t1", focused: false, paneCount: 3 }];

// The hook keeps the strips of the last snapshot that still held the pane, so a close that reaches us
// after the poll dropped the pane still lands on its neighbour.
describe("useCloseOrder", () => {
  it("keeps the order of the last snapshot that held the pane once the pane drops out", () => {
    const [p1, p2, p3] = [pane("w1:p1", 0), pane("w1:p2", 1), pane("w1:p3", 2)];
    const first: CloseHerd = { tabs, agents: [p1, p2, p3], shellPanes: [] };
    const start: Props = { agent: p2, herd: first };
    const { result, rerender } = renderHook(({ agent, herd }) => useCloseOrder(agent, herd), { initialProps: start });
    rerender({ agent: undefined, herd: { tabs, agents: [p1, p3], shellPanes: [] } });
    const order = result.current(p2);
    expect(order?.row).toEqual(["w1:p1", "w1:p2", "w1:p3"]);
    expect(landingAfterPaneClose(p2, { tabs, agents: [p1, p3], shellPanes: [] }, order)?.paneId).toBe("w1:p3");
  });

  it("gives nothing for a pane it did not read", () => {
    const p1 = pane("w1:p1", 0);
    const { result } = renderHook(() => useCloseOrder(p1, { tabs, agents: [p1], shellPanes: [] }));
    expect(result.current(pane("w1:p9", 1))).toBeUndefined();
  });
});
