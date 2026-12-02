import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AgentView } from "@/lib/types";
import { fixtureAgents } from "@/test/handlers";
import { PaneColumnBody } from "./strip-column";

// Context and limits, Off, in the large-screen column: the model tag on the column's corner is the
// Collie row, so Off draws none of it, and the scrollers keep no room for it (`--tail-room`).

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(() => localStorage.clear());

const pane: AgentView = { ...fixtureAgents[0]!, model: "claude-opus-5-5", usage: { context: 42, cost: 0.11 } };
const choose = (usageRow: string) => localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ usageRow }));

function mount() {
  const element = <PaneColumnBody pane={pane} scope={{}} onIntent={vi.fn()} />;
  return render(<RouterProvider router={createMemoryRouter([{ path: "/", element }])} />).container;
}

describe("PaneColumnBody, the model tag by Context and limits", () => {
  it("draws the tag with its model, context and cost on Percent", () => {
    const container = mount();
    expect(container.querySelector("[data-slot='model-tag']")?.textContent).toContain("Opus 5.5");
    expect(container.querySelector("[data-gauge='context']")).not.toBeNull();
    expect(container.querySelector("[style*='--tail-room']")).not.toBeNull();
  });

  it("draws no tag at all on Off", () => {
    choose("off");
    const container = mount();
    expect(container.querySelector("[data-slot='model-tag']")).toBeNull();
    expect(container.querySelector("[style*='--tail-room']")).toBeNull();
  });
});
