import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { fixtureAgents } from "@/test/handlers";
import type { AgentView } from "@/lib/types";
import { AgentCard } from "./agent-card";

// THE ROW'S PANE SIGNALS (ADR 0206): a 2px bar on the lower edge, the percent and at most two port marks at the end
// of line 2. A pane with none of them is drawn exactly as it was.

const agent = (over: Partial<AgentView> = {}): AgentView => ({ ...fixtureAgents[0]!, tabLabel: "review", ...over });
const bar = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="progress"]');
const line2 = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-slot="agent-row-detail"]');

describe("AgentCard, the pane signals", () => {
  it("draws nothing extra for a pane with no signal", () => {
    const { container } = render(<AgentCard agent={agent()} onClick={() => {}} density="row" />);
    expect(bar(container)).toBeNull();
    expect(container.querySelector('[data-slot="row-signals"]')).toBeNull();
  });

  it.each([
    ["set", { state: "set", value: 40 } as const, "bg-primary"],
    ["pause", { state: "pause", value: 40 } as const, "bg-muted-foreground"],
    ["error", { state: "error", value: 40 } as const, "bg-status-blocked"],
  ])("draws a %s report as a 2px bar on the lower edge of a flat row, the row's whole width", (_name, paneProgress, tone) => {
    const { container } = render(<AgentCard agent={agent({ paneProgress })} onClick={() => {}} density="row" />);
    const el = bar(container)!;
    expect(el.className).toContain("h-0.5");
    expect(el.className).toContain("absolute");
    expect(el.className).toContain("bottom-0");
    expect(el.className).toContain("inset-x-0");
    expect(el.className).toContain("pointer-events-none");
    expect(el.querySelector('[data-slot="progress-fill"]')?.className).toContain(tone);
  });

  it("moves for an indeterminate report", () => {
    const { container } = render(<AgentCard agent={agent({ paneProgress: { state: "indeterminate" } })} onClick={() => {}} density="row" />);
    expect(bar(container)!.querySelector('[data-slot="progress-fill"]')).toHaveAttribute("data-moving");
  });

  it("keeps a card's bar inside the straight run between its corners", () => {
    const { container } = render(<AgentCard agent={agent({ paneProgress: { state: "set", value: 10 } })} onClick={() => {}} />);
    expect(bar(container)!.className).toContain("inset-x-3.5");
  });

  it("says the number as small tabular text on line 2, where the other small facts are, with no new line", () => {
    const { container } = render(<AgentCard agent={agent({ paneProgress: { state: "set", value: 40 } })} onClick={() => {}} density="row" />);
    const percent = container.querySelector('[data-slot="row-percent"]')!;
    expect(percent).toHaveTextContent("40%");
    expect(percent.className).toContain("tabular-nums");
    expect(line2(container)).toContainElement(container.querySelector<HTMLElement>('[data-slot="row-percent"]'));
    expect(container.querySelectorAll('[data-slot="agent-row-detail"]')).toHaveLength(1);
  });

  it("says no number for an indeterminate report", () => {
    const { container } = render(<AgentCard agent={agent({ paneProgress: { state: "indeterminate" } })} onClick={() => {}} density="row" />);
    expect(container.querySelector('[data-slot="row-percent"]')).toBeNull();
  });

  it("draws at most two port marks and then +N, without a control, on line 2", () => {
    const ports = [{ port: 3000, url: "http://h:3000" }, { port: 8080 }, { port: 9000 }, { port: 9100 }];
    const { container } = render(<AgentCard agent={agent({ ports })} onClick={() => {}} density="row" />);
    const marks = [...container.querySelectorAll<HTMLElement>('[data-slot="port-mark"]')];
    expect(marks.map((mark) => mark.textContent)).toEqual([":3000", ":8080"]);
    expect(container.querySelector('[data-slot="port-more"]')).toHaveTextContent("+2");
    expect(line2(container)).toContainElement(marks[0] ?? null);
    // The row is one button and holds no link and no second button.
    expect(container.querySelectorAll("a")).toHaveLength(0);
    expect(container.querySelectorAll("button")).toHaveLength(1);
  });

  it("states the same 44px for a flat row with and without the signals", () => {
    const plain = render(<AgentCard agent={agent()} onClick={() => {}} density="row" />);
    const withAll = render(
      <AgentCard agent={agent({ paneProgress: { state: "set", value: 40 }, ports: [{ port: 3000 }] })} onClick={() => {}} density="row" />,
    );
    const stated = (c: HTMLElement) => c.querySelector<HTMLElement>("button > div")!.className.match(/\bh-11\b/)?.[0];
    expect(stated(plain.container)).toBe("h-11");
    expect(stated(withAll.container)).toBe("h-11");
  });

  it("draws line 2 for the ports of a row whose place says nothing, so the marks never need a line of their own", () => {
    const quiet = agent({ tabLabel: undefined });
    const { container } = render(<AgentCard agent={{ ...quiet, ports: [{ port: 3000 }] }} onClick={() => {}} density="row" scope="place" />);
    expect(container.querySelectorAll('[data-slot="agent-row-detail"]')).toHaveLength(1);
    expect(line2(container)).toContainElement(container.querySelector<HTMLElement>('[data-slot="port-mark"]'));
  });

  it("leaves a durable conversation's own hairline the edge: one bar per row", () => {
    const { container } = render(
      <AgentCard
        agent={agent({ kind: "agent", status: "working", progress: { kind: "percent", value: 30 }, paneProgress: { state: "set", value: 70 } })}
        onClick={() => {}}
        density="row"
      />,
    );
    const bars = container.querySelectorAll('[data-slot="progress"]');
    expect(bars).toHaveLength(1);
    expect(bars[0]!.getAttribute("data-size")).toBe("hairline");
  });
});
