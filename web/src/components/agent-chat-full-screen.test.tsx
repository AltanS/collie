import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";

import type { AgentView } from "@/lib/types";
import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";

import { AgentChat } from "./agent-chat";

// A FULL-SCREEN PROGRAM (#977): one row of the program is one row on the phone, the pane opens at the
// top, and it stays live there. Where it lands is measured in a browser (e2e/full-screen.spec.ts).
beforeAll(() => {
  // jsdom doesn't implement scrollTo; the terminal mirror's auto-scroll calls it.
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

let show: (text: string) => void = () => {};
let turn: (agent: AgentView) => void = () => {};
function Live({ agent: start, first }: { agent: AgentView; first: string }) {
  const [text, setText] = useState(first);
  const [agent, setAgent] = useState(start);
  show = setText;
  turn = setAgent;
  return (
    <AgentChat paneId={agent.paneId} agent={agent} agents={[]} shellPanes={[agent]} tabs={[]} text={text} onBack={vi.fn()} onSelect={vi.fn()} />
  );
}

function renderPane(agent: AgentView, first: string) {
  return render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<Live agent={agent} first={first} />) }])} />);
}

describe("AgentChat: a pane a program draws whole", () => {
  beforeEach(() => {
    localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" }));
  });

  const shell = { ...fixtureAgents[0]!, kind: "shell" as const, agent: "shell", status: "unknown" as const };
  const wraps = (words: string) => screen.getByText(new RegExp(words)).closest("pre")!.classList.contains("whitespace-pre-wrap");

  it.each([
    ["a shell pane with the fact", { ...shell, fullScreen: true as const }, false],
    ["a shell pane without it", shell, true],
    ["an agent pane with the fact", { ...fixtureAgents[0]!, fullScreen: true as const }, true],
  ])("%s", (_label, agent, wrapped) => {
    renderPane(agent, agent.kind === "shell" ? "top row\nfoot row" : paneTextWithDraft("top row"));
    expect(wraps("top row")).toBe(wrapped);
  });

  it("goes on showing live output after a scroll, and again once Find is closed", async () => {
    const user = userEvent.setup();
    const agent = { ...shell, fullScreen: true as const };
    const { container } = renderPane(agent, "screen one");
    const list = screen.getByText("screen one").closest<HTMLElement>('[class*="overflow-y-auto"]')!;
    Object.defineProperty(list, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(list, "clientHeight", { value: 300, configurable: true });
    fireEvent.scroll(list);
    act(() => show("screen two"));
    expect(screen.getByText("screen two")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Scroll to latest" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Pane actions" }));
    await user.click(screen.getByRole("button", { name: "Find in output" }));
    act(() => show("screen three"));
    expect(container.textContent).not.toContain("screen three");
    await user.click(screen.getByRole("button", { name: "Close find" }));
    expect(container.textContent).toContain("screen three");
  });

  const openFind = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Pane actions" }));
    await user.click(screen.getByRole("button", { name: "Find in output" }));
  };

  it("keeps Find's frozen screen when a program takes the pane under it", async () => {
    const user = userEvent.setup();
    const { container } = renderPane(shell, "screen one");
    await openFind(user);
    act(() => {
      turn({ ...shell, fullScreen: true });
      show("screen two");
    });
    expect(container.textContent).toContain("screen one");
    expect(container.textContent).not.toContain("screen two");
    await user.click(screen.getByRole("button", { name: "Close find" }));
    expect(container.textContent).toContain("screen two");
  });

  it("goes live on closing Find when the program ended under it", async () => {
    const user = userEvent.setup();
    const { container } = renderPane({ ...shell, fullScreen: true }, "screen one");
    await openFind(user);
    act(() => {
      turn(shell);
      show("screen two");
    });
    expect(container.textContent).not.toContain("screen two");
    await user.click(screen.getByRole("button", { name: "Close find" }));
    expect(container.textContent).toContain("screen two");
  });

  it("tells the display sheet", async () => {
    const user = userEvent.setup();
    renderPane({ ...shell, fullScreen: true }, "top row");
    await user.click(screen.getByRole("button", { name: "Display settings" }));
    expect(screen.getByText(/^Not applied to this pane/)).toBeInTheDocument();
  });
});
