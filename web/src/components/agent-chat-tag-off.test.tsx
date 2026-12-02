import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentView } from "@/lib/types";
import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// Context and limits, Off, in the pane's own screen: the model tag above the belt is the Collie row, so
// Off draws none of it, and the scrollers keep no room for it (`--tail-room`). The pane here reports a
// model, a context and a cost, and its screen does not name the model.

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(() => localStorage.clear());

const agent: AgentView = { ...fixtureAgents[0]!, model: "claude-opus-5-5", usage: { context: 42, cost: 0.11 } };
const choose = (usageRow: string) => localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ usageRow }));

function mount() {
  const element = withHeaderHost(
    <AgentChat
      paneId={agent.paneId}
      agent={agent}
      agents={[agent, ...fixtureAgents.slice(1)]}
      shellPanes={[]}
      tabs={[]}
      text={paneTextWithDraft("recent pane output")}
      onBack={vi.fn()}
      onSelect={vi.fn()}
      zoom={{ open: false, onOpen: vi.fn(), onClose: vi.fn() }}
    />,
  );
  return render(<RouterProvider router={createMemoryRouter([{ path: "/", element }])} />).container;
}

describe("AgentChat, the model tag by Context and limits", () => {
  it("draws the tag with its model, context and cost on Percent", () => {
    const container = mount();
    const tag = container.querySelector("[data-slot='model-tag']");
    expect(tag?.textContent).toContain("Opus 5.5");
    expect(tag?.querySelector("[data-gauge='context']")).not.toBeNull();
    expect(tag?.querySelector("[data-slot='usage-cost']")).not.toBeNull();
    expect(container.querySelector("[style*='--tail-room']")).not.toBeNull();
  });

  it("draws no tag on Off, no model name and no cost, and keeps no room for it", () => {
    choose("off");
    const container = mount();
    expect(container.querySelector("[data-slot='model-tag']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-name']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-cost']")).toBeNull();
    expect(container.querySelector("[style*='--tail-room']")).toBeNull();
  });
});
