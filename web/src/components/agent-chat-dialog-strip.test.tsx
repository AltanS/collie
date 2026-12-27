import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// Claude Code can draw a select dialog over its input box and leave the box, with its statusline, on
// screen (#947). The rows under the box then stood between the docked card and the belt and clipped the
// card on a phone. They stand down for a dialog; a notice card owns no keyboard, so it keeps them.

const PANES_DIR = join(import.meta.dirname, "..", "fixtures", "panes");
const pane = (name: string): string => readFileSync(join(PANES_DIR, name), "utf8");

const DIALOG = pane("claude--v2348-dialog-over-box-statusline--w119.txt");
const DIALOG_TITLE = "Teach auto mode about your environment?";
const DIALOG_STATUS = "status line row four";
const NOTICE = pane("claude--v2302-notice-over-agents-panel--w69.txt");
const AGENT_ROW = /general-purpose/;

/** The agents panel Claude Code draws under the statusline, cut from the notice capture. */
const PANEL = NOTICE.slice(NOTICE.lastIndexOf("\n", NOTICE.indexOf("● main")));
/** The dialog's screen once it is answered: the box and its statusline, no dialog over them. */
const ANSWERED = (() => {
  const rows = DIALOG.split("\n");
  const title = rows.findIndex((row) => row.includes(DIALOG_TITLE));
  const footer = rows.findIndex((row) => row.includes("enter to confirm"));
  return [...rows.slice(0, title - 1), ...rows.slice(footer + 1)].join("\n");
})();

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});

function mount(start: string) {
  const agent = fixtureAgents[0]!;
  let push: (text: string) => void = () => {
    throw new Error("chat not mounted");
  };
  function Harness() {
    const [text, setText] = useState(start);
    push = setText;
    return (
      <AgentChat paneId={agent.paneId} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text={text} onBack={vi.fn()} onSelect={vi.fn()} />
    );
  }
  const router = createMemoryRouter([{ path: "/", element: withHeaderHost(<Harness />) }]);
  const { container } = render(<RouterProvider router={router} />);
  /** The words of the bottom region: the strip, the agents block, the belt and the composer. */
  const bottom = () => container.querySelector('[data-slot="pane-bottom"]')!.textContent ?? "";
  return { bottom, show: (text: string) => act(() => push(text)) };
}

const card = (name: string | RegExp) => screen.queryByRole("group", { name });

describe("AgentChat: the rows under the box while a card is docked", () => {
  it("hides the statusline while a dialog is drawn over the box", () => {
    const { bottom } = mount(DIALOG);
    expect(card(DIALOG_TITLE)).not.toBeNull();
    expect(bottom()).not.toContain(DIALOG_STATUS);
  });

  it("hides the background-agents block too", () => {
    const { bottom } = mount(DIALOG.replace(/\n*$/, "\n") + PANEL);
    expect(card(DIALOG_TITLE)).not.toBeNull();
    expect(bottom()).not.toMatch(AGENT_ROW);
  });

  it("takes the statusline away when the dialog arrives, and brings it back when it is answered", async () => {
    const { bottom, show } = mount(ANSWERED);
    expect(card(DIALOG_TITLE)).toBeNull();
    expect(bottom()).toContain(DIALOG_STATUS);
    show(DIALOG);
    await waitFor(() => expect(bottom()).not.toContain(DIALOG_STATUS));
    show(ANSWERED);
    await waitFor(() => expect(bottom()).toContain(DIALOG_STATUS));
  });

  it("keeps both under a notice card, whose box stays live", () => {
    const { bottom } = mount(NOTICE);
    expect(card(/You should know/)).not.toBeNull();
    expect(bottom()).toContain("bypass permissions on");
    expect(bottom()).toMatch(AGENT_ROW);
  });
});
