import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";

import { Progress } from "./progress";

describe("Progress", () => {
  it("is a progressbar with its value and its name", () => {
    render(<Progress value={40.4} label="Progress" />);
    const bar = screen.getByRole("progressbar", { name: "Progress" });
    expect(bar).toHaveAttribute("aria-valuenow", "40");
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar.querySelector('[data-slot="progress-fill"]')).toHaveStyle({ width: "40.4%" });
  });

  it("clamps a value outside 0 to 100 so the fill never leaves the track", () => {
    const { rerender } = render(<Progress value={250} label="Progress" />);
    expect(document.querySelector('[data-slot="progress-fill"]')).toHaveStyle({ width: "100%" });
    rerender(<Progress value={-5} label="Progress" />);
    expect(document.querySelector('[data-slot="progress-fill"]')).toHaveStyle({ width: "0%" });
  });

  it("states its height in both sizes: 4px on a track, or a 1px line without one", () => {
    const { rerender } = render(<Progress value={10} label="Progress" />);
    expect(screen.getByRole("progressbar").className).toContain("h-1 ");
    expect(screen.getByRole("progressbar").className).toContain("bg-muted");
    rerender(<Progress value={10} label="Progress" size="hairline" />);
    expect(screen.getByRole("progressbar").className).toContain("h-px");
    expect(screen.getByRole("progressbar").className).not.toContain("bg-muted");
  });

  it("with no value yet draws the track alone and claims no value", () => {
    render(<Progress value={null} label="Progress" />);
    const bar = screen.getByRole("progressbar", { name: "Progress" });
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(bar).toHaveAttribute("data-indeterminate");
    expect(bar.querySelector('[data-slot="progress-fill"]')).toHaveStyle({ width: "0%" });
  });
});

describe("Progress, the pane signals' bar", () => {
  it("is 2px with no track in the edge size, and names its tone", () => {
    render(<Progress value={30} label="Progress" size="edge" tone="destructive" />);
    const bar = screen.getByRole("progressbar");
    expect(bar.className).toContain("h-0.5");
    expect(bar.className).not.toContain("bg-muted");
    expect(bar).toHaveAttribute("data-tone", "destructive");
    expect(bar.querySelector('[data-slot="progress-fill"]')?.className).toContain("bg-destructive");
  });

  it("fills in the primary colour unless a tone says otherwise, and the muted tone is the muted ink", () => {
    const { rerender } = render(<Progress value={30} label="Progress" size="edge" />);
    expect(document.querySelector('[data-slot="progress-fill"]')?.className).toContain("bg-primary");
    rerender(<Progress value={30} label="Progress" size="edge" tone="muted" />);
    expect(document.querySelector('[data-slot="progress-fill"]')?.className).toContain("bg-muted-foreground");
  });

  it("travels with no value when it is moving, and claims no value", () => {
    render(<Progress value={null} moving label="Progress" size="edge" />);
    const bar = screen.getByRole("progressbar");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    const fill = bar.querySelector('[data-slot="progress-fill"]');
    expect(fill).toHaveAttribute("data-moving");
    expect(fill?.className).toContain("progress-moving");
  });

  it("does not travel when it has a value, whatever `moving` says", () => {
    render(<Progress value={50} moving label="Progress" size="edge" />);
    const fill = document.querySelector('[data-slot="progress-fill"]');
    expect(fill).not.toHaveAttribute("data-moving");
    expect(fill).toHaveStyle({ width: "50%" });
  });

  it("stands across the whole bar when it is full with no value, and still claims none", () => {
    render(<Progress value={null} full label="Progress" size="edge" tone="muted" />);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(document.querySelector('[data-slot="progress-fill"]')).toHaveStyle({ width: "100%" });
  });

  it("holds the moving segment still under reduced motion, in the stylesheet", () => {
    const css = readFileSync(join(__dirname, "../../index.css"), "utf8");
    const block = css.slice(css.indexOf(".progress-moving {"));
    expect(block).toContain("steps(");
    expect(block).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.progress-moving\s*\{\s*width: 50%;\s*animation: none;/u);
  });
});
