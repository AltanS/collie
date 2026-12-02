import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { drawnModel, drawnUsage, hasFigure, ModelTag, modelTagShows } from "./model-tag";
import type { StatusItem } from "./trick-status-item";
import { UsageRowControl } from "./usage-row-control";
import { coerceUsageRow, USAGE_ROWS } from "@/lib/usage-row";

// Context and limits, Off: the tag draws none of Collie's own facts (model name, context, count, windows,
// cost). Only a trick's items stay.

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

describe("drawnUsage and drawnModel", () => {
  it("keep everything for Percent and Dots", () => {
    for (const row of ["percent", "dots"] as const) {
      expect(drawnUsage({ ...usage, cost: 1.5 }, row)).toEqual({ ...usage, cost: 1.5 });
      expect(drawnModel("claude-opus-5-5", row)).toBe("claude-opus-5-5");
    }
  });

  it("take every one of Collie's own facts out for Off, the cost too", () => {
    expect(drawnUsage({ ...usage, contextTokens: 9000, cost: 1.5 }, "off")).toBeUndefined();
    expect(drawnUsage(undefined, "off")).toBeUndefined();
    expect(drawnModel("claude-opus-5-5", "off")).toBeUndefined();
  });

  it("leave the caller nothing to draw, so the room is 0, whether or not the screen names the model", () => {
    expect(modelTagShows({ model: drawnModel("claude-opus-5-5", "percent"), usage: drawnUsage(usage, "percent") })).toBe(true);
    expect(modelTagShows({ model: drawnModel("claude-opus-5-5", "off"), usage: drawnUsage({ ...usage, cost: 0.2 }, "off") })).toBe(false);
    expect(hasFigure(drawnUsage({ ...usage, cost: 0.2 }, "off"))).toBe(false);
  });
});

describe("ModelTag with Off", () => {
  it("returns null, with no wrapper element, for a pane with a model, gauges and a cost", () => {
    choose("off");
    expect(render(<ModelTag model="claude-opus-5-5" effort="high" usage={{ ...usage, contextTokens: 5, cost: 0.11 }} />).container.innerHTML).toBe("");
    expect(render(<ModelTag model={undefined} usage={usage} />).container.innerHTML).toBe("");
    expect(render(<ModelTag model={undefined} usage={{ contextTokens: 222_200 }} />).container.innerHTML).toBe("");
  });

  it("draws no model name, no gauge, no count and no cost, whichever way the prop forces it", () => {
    const { container } = render(<ModelTag model="claude-opus-5-5" usage={{ ...usage, contextTokens: 5, cost: 0.11 }} usageRow="off" />);
    expect(container.innerHTML).toBe("");
  });

  it("draws only a trick's item, with no Collie part beside it", () => {
    choose("off");
    const { container, getByTestId } = render(<ModelTag model="claude-opus-5-5" effort="high" usage={{ ...usage, cost: 0.11 }} trailing={[item]} />);
    expect(getByTestId("chip")).toBeInTheDocument();
    expect(container.querySelector("[data-slot='usage-own']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-name']")).toBeNull();
    expect(container.querySelector("[data-slot='usage-cost']")).toBeNull();
    expect(container.querySelector("[data-gauge]")).toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("");
  });

  it("still draws Percent and Dots as before", () => {
    choose("percent");
    const percent = render(<ModelTag model="claude-opus-5-5" usage={{ ...usage, cost: 0.11 }} />).container;
    expect(percent.querySelectorAll("[data-slot='usage-percent']")).toHaveLength(3);
    expect(percent.querySelector("[data-slot='usage-name']")?.textContent).toBe("Opus 5.5");
    expect(percent.querySelector("[data-slot='usage-cost']")?.textContent).toBe("$0.11");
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
