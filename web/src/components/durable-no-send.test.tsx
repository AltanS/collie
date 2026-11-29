import type { ComponentProps } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { server } from "@/test/setup";
import { fixtureAgents } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { durableChromeDrawn } from "@/lib/durable-chrome";
import type { AgentView, MuxCapability } from "@/lib/types";
import { AgentChat } from "./agent-chat";

// A DURABLE PROGRAM DRAWS ONLY THE CONTROLS IT DECLARED (docs/durable-sdk.md "Caps"). Text from the
// phone is the `send` cap, carried as `sendTurn` on /api/config and read as absent until a bridge says
// `true`. Without it the pane has no text box; with nothing else to hold, no bottom block either.

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(() => __resetOperatorCommands());

function declares(capabilities: Partial<Record<MuxCapability, boolean>>): void {
  server.use(
    http.get("/api/config", () =>
      HttpResponse.json({
        push: false,
        vapidPublicKey: "",
        mux: { name: "reference", capabilities, unsupportedKeys: [], notes: {} },
      }),
    ),
  );
}

function chat(agentOver: Partial<AgentView> = {}) {
  const agent: AgentView = { ...fixtureAgents[0]!, turnId: "turn-1", status: "idle", ...agentOver };
  const props: ComponentProps<typeof AgentChat> = {
    paneId: agent.paneId,
    agent,
    agents: [agent],
    shellPanes: [],
    tabs: [],
    text: "recent pane output",
    onBack: vi.fn(),
    onSelect: vi.fn(),
  };
  const router = createMemoryRouter([{ path: "/", element: withHeaderHost(<AgentChat {...props} />) }]);
  return render(<RouterProvider router={router} />).container;
}

const BOX = "Message this conversation";
const block = (container: HTMLElement) => container.querySelector('[data-slot="chrome-block"]');

const ask: NonNullable<AgentView["asks"]>[number] = {
  id: "pa-1",
  kind: "permission",
  toolCallId: "tc-1",
  revision: 1,
  title: "Save this note?",
  itemId: "item-1",
  options: [{ id: "save", label: "Save", effect: "allow" }],
};

describe("a durable pane and the send cap", () => {
  it("draws the text box and its send button when the program declares send", async () => {
    declares({ paneGrid: false, sendTurn: true });
    const container = chat();
    expect(await screen.findByPlaceholderText(BOX)).toBeInTheDocument();
    // Its label reads "reconnect" while the pane is not yet live, so it is found by its slot.
    expect(container.querySelector('[data-slot="composer-primary"]')).not.toBeNull();
    expect(block(container)).not.toBeNull();
  });

  it("draws no text box and no send button when it does not, and Stop stays", async () => {
    declares({ paneGrid: false, sendTurn: false, abortTurn: true });
    const container = chat({ status: "working" });
    expect(await screen.findByRole("button", { name: "Stop the running turn" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
    expect(container.querySelector('[data-slot="composer-primary"]')).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(block(container)).not.toBeNull();
  });

  it("draws no Steer without send, even for a program that declares steer", async () => {
    declares({ paneGrid: false, sendTurn: false, steerTurn: true, abortTurn: true });
    chat({ status: "working" });
    expect(await screen.findByRole("button", { name: "Stop the running turn" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Steer the running turn/ })).toBeNull();
  });

  it("still draws an open ask as a card when the program takes no text", async () => {
    declares({ paneGrid: false, sendTurn: false });
    const container = chat({ status: "blocked", asks: [ask] });
    expect(await screen.findByText("Save this note?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Save/ })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
    // An open question is a control on offer, so the block stays.
    expect(block(container)).not.toBeNull();
  });

  it("draws the program's own buttons when it takes no text", async () => {
    declares({ paneGrid: false, sendTurn: false, programActions: true });
    const container = chat({ actions: [{ id: "refresh", label: "Refresh" }] });
    expect(await screen.findByRole("button", { name: "Refresh" })).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
    expect(block(container)).not.toBeNull();
  });

  it("draws no chrome block for a read-only program (history alone)", async () => {
    declares({ paneGrid: false, programHistory: true });
    const container = chat();
    // The config lands after the first paint: the block leaving is the sign it has.
    await waitFor(() => expect(block(container)).toBeNull());
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(container.querySelector('[data-slot="composer-primary"]')).toBeNull();
    // The pane and its conversation area stay; only the block under them goes.
    expect(container.querySelector('[data-slot="pane-bottom"]')).not.toBeNull();
  });

  it("reads an unanswered cap as absent: a bridge that says nothing draws no text box", async () => {
    declares({ paneGrid: false });
    const container = chat();
    await waitFor(() => expect(block(container)).toBeNull());
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
  });
});

describe("a terminal pane", () => {
  it("is unchanged: its reply box and block stand with no send cap declared", async () => {
    declares({ paneGrid: true });
    const container = chat();
    expect(await screen.findByPlaceholderText(/type a reply/i)).toBeEnabled();
    expect(screen.queryByPlaceholderText(BOX)).toBeNull();
    expect(block(container)).not.toBeNull();
  });
});

describe("durableChromeDrawn", () => {
  const none = { send: false, asks: false, actions: false, stop: false, starters: false };
  it("draws nothing when no control is on offer", () => {
    expect(durableChromeDrawn(none)).toBe(false);
  });
  it.each(["send", "asks", "actions", "stop", "starters"] as const)("draws for %s alone", (key) => {
    expect(durableChromeDrawn({ ...none, [key]: true })).toBe(true);
  });
});
