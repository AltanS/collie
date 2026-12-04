import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { AgentView } from "@/lib/types";

import { PaneMark } from "./pane-nav-overlay";

// The pane switcher's mark of one pane reads `isUnseen`, so a bell (ADR 0206) marks a shell here as it marks an agent.
function shell(over: Partial<AgentView>): AgentView {
  return {
    paneId: "w1:p1",
    workspaceId: "w1",
    workspaceLabel: "alpha",
    workspaceNumber: 1,
    tabId: "w1:t1",
    agent: "shell",
    paneLabel: "tail",
    status: "unknown",
    cwd: "/home/me/proj",
    focused: false,
    kind: "shell",
    lastActiveAt: 100,
    lastSeenAt: 100,
    ...over,
  };
}

describe("PaneMark, the pane switcher's mark", () => {
  it("draws the unseen square on a shell pane whose bell is newer than its last look", () => {
    const { container } = render(<PaneMark pane={shell({ lastBellAt: 150 })} />);
    expect(container.querySelector('[data-slot="pane-nav-mark"]')).toHaveAttribute("data-status", "unseen");
  });

  it("draws no square once the pane was opened after the bell, or when no bell rang", () => {
    const opened = render(<PaneMark pane={shell({ lastBellAt: 150, lastSeenAt: 200 })} />);
    expect(opened.container.querySelector('[data-slot="pane-nav-mark"]')).not.toHaveAttribute("data-status", "unseen");
    opened.unmount();
    const quiet = render(<PaneMark pane={shell({})} />);
    expect(quiet.container.querySelector('[data-slot="pane-nav-mark"]')).not.toHaveAttribute("data-status", "unseen");
  });
});
