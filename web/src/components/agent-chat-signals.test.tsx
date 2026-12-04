import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import type { AgentView } from "@/lib/types";
import { AgentChat } from "./agent-chat";

// THE PANE VIEW'S SIGNALS (ADR 0206): the progress is a 2px bar on the header's lower edge, and the ports and a copy
// are one strip directly under the header, there only while the pane has them.

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  readPaneClipboard: vi.fn(),
}));

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(() => localStorage.clear());

function mount(over: Partial<AgentView> = {}, device?: { enforced: boolean; device: string; authorized: boolean }) {
  const agent: AgentView = { ...fixtureAgents[0]!, ...over };
  const element = withHeaderHost(
    <AgentChat
      paneId={agent.paneId}
      agent={agent}
      agents={[agent]}
      shellPanes={[]}
      tabs={[]}
      text={paneTextWithDraft("recent pane output")}
      onBack={vi.fn()}
      onSelect={vi.fn()}
      {...(device === undefined ? {} : { device })}
    />,
  );
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element }])} />);
}

const strip = () => document.querySelector<HTMLElement>('[data-slot="pane-signals"]');
const edge = () => document.querySelector<HTMLElement>('[data-slot="header-edge"]')!;
const header = () => document.querySelector<HTMLElement>('[data-slot="app-header"]')!;
const COPY = { id: "c1", bytes: 12, at: 1 } as const;
const READ_ONLY = { enforced: true, device: "spare-phone", authorized: false };

describe("AgentChat, the pane signals", () => {
  it("draws no bar and no strip for a pane that reports nothing, and the edge host is empty and takes no box", () => {
    mount();
    expect(strip()).toBeNull();
    expect(edge().querySelector('[data-slot="progress"]')).toBeNull();
    expect(edge()).toBeEmptyDOMElement();
    expect(edge().className).toContain("empty:hidden");
  });

  it("puts the progress on the header's lower edge: 2px, no height of its own, inside the header", () => {
    mount({ paneProgress: { state: "set", value: 62 } });
    const bar = edge().querySelector<HTMLElement>('[data-slot="progress"]')!;
    expect(header()).toContainElement(edge());
    expect(bar).toHaveAttribute("aria-valuenow", "62");
    expect(bar.className).toContain("h-0.5");
    expect(edge().className).toMatch(/\babsolute\b/u);
    expect(edge().className).toContain("bottom-0");
    expect(edge().className).toContain("inset-x-0");
    expect(edge().className).toContain("pointer-events-none");
    expect(strip()).toBeNull();
  });

  it("puts the ports and the copy chip in one strip under the header, above the composer", () => {
    mount({ ports: [{ port: 3000, url: "http://h:3000" }, { port: 8080 }], clipboard: COPY });
    const line = strip()!;
    expect(line).not.toBeNull();
    expect(header().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(screen.getByPlaceholderText(/type a reply/i)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: ":3000" })).toHaveAttribute("href", "http://h:3000");
    expect(screen.getByRole("button", { name: ":8080" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
  });

  it("shows the strip with ports alone and with a copy alone", () => {
    mount({ clipboard: COPY });
    expect(strip()).not.toBeNull();
  });

  it("hides the copy chip from a device that may not write, and keeps the ports", () => {
    mount({ ports: [{ port: 3000 }], clipboard: COPY }, READ_ONLY);
    expect(strip()).not.toBeNull();
    expect(screen.getByRole("button", { name: ":3000" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
  });

  it("draws no strip on a read only device when the copy is the pane's only signal", () => {
    mount({ clipboard: COPY }, READ_ONLY);
    expect(strip()).toBeNull();
  });
});
