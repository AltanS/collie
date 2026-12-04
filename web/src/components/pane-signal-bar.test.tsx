import { render, screen } from "@testing-library/react";

import { PaneSignalBar } from "./pane-signal-bar";

const fill = () => screen.getByRole("progressbar").querySelector('[data-slot="progress-fill"]')!;

describe("PaneSignalBar", () => {
  it("fills a set report to its value in the primary colour, with its ARIA values and the catalog's label", () => {
    render(<PaneSignalBar progress={{ state: "set", value: 40 }} />);
    const bar = screen.getByRole("progressbar", { name: "Progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "40");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar.className).toContain("h-0.5");
    expect(fill().className).toContain("bg-primary");
    expect(fill()).toHaveStyle({ width: "40%" });
  });

  it("moves for an indeterminate report, and for a set one with no number", () => {
    const { rerender } = render(<PaneSignalBar progress={{ state: "indeterminate", value: null }} />);
    expect(fill()).toHaveAttribute("data-moving");
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    rerender(<PaneSignalBar progress={{ state: "set", value: null }} />);
    expect(fill()).toHaveAttribute("data-moving");
  });

  it("is the muted ink and still when paused: to its value, or the whole bar with none", () => {
    const { rerender } = render(<PaneSignalBar progress={{ state: "pause", value: 25 }} />);
    expect(fill().className).toContain("bg-muted-foreground");
    expect(fill()).not.toHaveAttribute("data-moving");
    expect(fill()).toHaveStyle({ width: "25%" });
    rerender(<PaneSignalBar progress={{ state: "pause", value: null }} />);
    expect(fill()).not.toHaveAttribute("data-moving");
    expect(fill()).toHaveStyle({ width: "100%" });
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });

  it("is the blocked status colour on an error, still, to its value or the whole bar", () => {
    const { rerender } = render(<PaneSignalBar progress={{ state: "error", value: 70 }} />);
    expect(fill().className).toContain("bg-status-blocked");
    expect(fill()).toHaveStyle({ width: "70%" });
    rerender(<PaneSignalBar progress={{ state: "error", value: null }} />);
    expect(fill().className).toContain("bg-status-blocked");
    expect(fill()).not.toHaveAttribute("data-moving");
    expect(fill()).toHaveStyle({ width: "100%" });
  });
});
