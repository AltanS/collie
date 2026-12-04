import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "@/lib/types";
import { PaneSignalsStrip } from "./pane-signals-strip";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  readPaneClipboard: vi.fn(),
}));

type Signals = Pick<AgentView, "paneId" | "ports" | "clipboard">;
const pane = (over: Partial<Signals> = {}): Signals => ({ paneId: "%7", ...over });
const strip = () => document.querySelector('[data-slot="pane-signals"]');
const COPY = { id: "c1", bytes: 12, at: 1 } as const;

describe("PaneSignalsStrip", () => {
  it("is not there at all while the pane has no port and no copy", () => {
    const { container } = render(<PaneSignalsStrip pane={pane()} scope={undefined} canCopy />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is one line 36px at most that scrolls sideways, named for a screen reader", () => {
    render(<PaneSignalsStrip pane={pane({ ports: [{ port: 3000 }] })} scope={undefined} canCopy />);
    const line = strip()!;
    expect(screen.getByRole("group", { name: "Pane signals" })).toBe(line);
    expect(line.className).toContain("h-9");
    expect(line.firstElementChild?.className).toContain("overflow-x-auto");
  });

  it("puts the port chips first, in port order, then the copy chip", () => {
    render(
      <PaneSignalsStrip
        pane={pane({ ports: [{ port: 8080 }, { port: 3000, url: "http://h:3000" }], clipboard: COPY })}
        scope={undefined}
        canCopy
      />,
    );
    const kids = [...strip()!.firstElementChild!.children].map((el) => el.getAttribute("data-slot") + (el.getAttribute("data-port") ?? ""));
    expect(kids).toEqual(["port-chip3000", "port-chip8080", "copy-chip"]);
  });

  it("draws every chip a pane has, even more than two ports", () => {
    render(<PaneSignalsStrip pane={pane({ ports: [{ port: 1 }, { port: 2 }, { port: 3 }, { port: 4 }] })} scope={undefined} canCopy />);
    expect(document.querySelectorAll('[data-slot="port-chip"]')).toHaveLength(4);
  });

  it("is there for a copy alone", () => {
    render(<PaneSignalsStrip pane={pane({ clipboard: COPY })} scope={undefined} canCopy />);
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="port-chip"]')).toHaveLength(0);
  });

  it("shows no copy chip to a device that may not write, and no strip when the copy was all there was", () => {
    const { rerender } = render(<PaneSignalsStrip pane={pane({ clipboard: COPY })} scope={undefined} canCopy={false} />);
    expect(strip()).toBeNull();
    rerender(<PaneSignalsStrip pane={pane({ ports: [{ port: 3000 }], clipboard: COPY })} scope={undefined} canCopy={false} />);
    expect(strip()).not.toBeNull();
    expect(document.querySelector('[data-slot="copy-chip"]')).toBeNull();
    expect(document.querySelectorAll('[data-slot="port-chip"]')).toHaveLength(1);
  });

  it("reads a copy that is too large as a chip with no button", () => {
    render(<PaneSignalsStrip pane={pane({ clipboard: { ...COPY, tooLarge: true } })} scope={undefined} canCopy />);
    expect(screen.getByText("Copied text, too large to fetch")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });
});
