import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { drawnUsage, hasFigure, ModelTag, modelTagShows } from "./model-tag";
import type { StatusItem } from "./trick-status-item";
import { UsageRowControl } from "./usage-row-control";
import { coerceUsageRow, USAGE_ROWS } from "@/lib/usage-row";

// Context and limits, Off: the tag draws no gauge, no token count and no "+n", and nothing else of it goes.

afterEach(() => localStorage.clear());

const usage = { context: 42, limits: [{ window: "5h" as const, used: 58 }, { window: "7d" as const, used: 81 }] };
const stored = () => JSON.parse(localStorage.getItem("collie:dash-prefs:v1") ?? "{}");
const choose = (usageRow: string) => localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ usageRow }));
const item: StatusItem = { id: "t", trick: "t", face: <span data-testid="chip">x</span> };

describe("The usage row choices", () => {
  it("are Percent, Dots, Off in that order, and an old or unknown stored value reads as before", () => {
    expect([...USAGE_ROWS]).toEqual(["percent", "dots", "off"]);
    expect(coerceUsageRow("percent")).toBe("percent");
    expect(coerceUsageRow("dots")).toBe("dots");
    expect(coerceUsageRow("off")).toBe("off");
    expect(coerceUsageRow("bars")).toBe("percent");
    expect(coerceUsageRow(undefined)).toBe("percent");
  });
});

describe("drawnUsage", () => {
  it("keeps everything for Percent and Dots", () => {
    expect(drawnUsage({ ...usage, cost: 1.5 }, "percent")).toEqual({ ...usage, cost: 1.5 });
    expect(drawnUsage({ ...usage, cost: 1.5 }, "dots")).toEqual({ ...usage, cost: 1.5 });
  });

  it("takes the context, its token count and every window out for Off, and keeps the cost", () => {
    expect(drawnUsage({ ...usage, contextTokens: 9000, cost: 1.5 }, "off")).toEqual({ cost: 1.5 });
    expect(drawnUsage({ ...usage, contextTokens: 9000 }, "off")).toBeUndefined();
    expect(drawnUsage(undefined, "off")).toBeUndefined();
  });

  it("leaves the caller no figure, so the model name stands down while the screen names it", () => {
    expect(hasFigure(drawnUsage(usage, "percent"))).toBe(true);
    expect(hasFigure(drawnUsage(usage, "off"))).toBe(false);
    expect(hasFigure(drawnUsage({ ...usage, cost: 0.2 }, "off"))).toBe(true);
    expect(modelTagShows({ model: undefined, usage: drawnUsage(usage, "off") })).toBe(false);
  });
});

describe("ModelTag with Off", () => {
  it("draws nothing at all for a reading that is only gauges, and leaves no wrapper element", () => {
    choose("off");
    expect(render(<ModelTag model={undefined} usage={usage} />).container.innerHTML).toBe("");
    expect(render(<ModelTag model={undefined} usage={{ contextTokens: 222_200 }} />).container.innerHTML).toBe("");
  });

  it("draws no gauge, no count and no screen reader line for them, whichever way the prop forces it", () => {
    const { container } = render(<ModelTag model="claude-opus-5-5" usage={{ ...usage, contextTokens: 5 }} usageRow="off" />);
    expect(container.querySelector("[data-gauge]")).toBeNull();
    expect(container.querySelector("[data-slot='usage-dots']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-percent']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-more']")).toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("Model Opus 5.5");
  });

  it("keeps the model name, the cost and the tricks' items, which are not context and limits", () => {
    choose("off");
    const { container, getByTestId } = render(<ModelTag model="claude-opus-5-5" effort="high" usage={{ ...usage, cost: 0.11 }} trailing={[item]} />);
    expect(container.querySelector("[data-slot='usage-name']")?.textContent).toBe("Opus 5.5");
    expect(container.querySelector("[data-slot='usage-cost']")?.textContent).toBe("$0.11");
    expect(getByTestId("chip")).toBeInTheDocument();
    expect(container.querySelector("[data-gauge]")).toBeNull();
  });

  it("keeps a trick's item alone in the row", () => {
    choose("off");
    const { container, getByTestId } = render(<ModelTag model={undefined} usage={usage} trailing={[item]} />);
    expect(getByTestId("chip")).toBeInTheDocument();
    expect(container.querySelector("[data-slot='usage-own']")).toBeNull();
  });

  it("still draws Percent and Dots as before", () => {
    choose("percent");
    expect(render(<ModelTag model={undefined} usage={usage} />).container.querySelectorAll("[data-slot='usage-percent']")).toHaveLength(3);
    choose("dots");
    expect(render(<ModelTag model={undefined} usage={usage} />).container.querySelectorAll("[data-slot='usage-dots']")).toHaveLength(3);
  });
});

describe("The Context and limits control", () => {
  it("shows Percent, Dots and Off, and a tap on Off stores it and clears a tag that stays mounted", async () => {
    const { container } = render(
      <>
        <ModelTag model={undefined} usage={usage} />
        <UsageRowControl />
      </>,
    );
    expect(screen.getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["Percent", "Dots", "Off"]);
    expect(container.querySelector("[data-slot='model-tag']")).not.toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Off" }));
    expect(stored().usageRow).toBe("off");
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    expect(container.querySelector("[data-slot='model-tag']")).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Percent" }));
    expect(stored().usageRow).toBe("percent");
    expect(container.querySelector("[data-slot='model-tag']")).not.toBeNull();
  });

  it("reads a stored Off on mount", () => {
    choose("off");
    render(<UsageRowControl />);
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
  });
});
