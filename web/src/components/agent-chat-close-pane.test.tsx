import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Closing the pane you are IN lands on a neighbouring pane of the same tab (agent-chat.tsx
// `closeCurrentPane`, lib/close-neighbour.ts), and goes Home only when nothing is left. Each case
// drives the real two-tap close (long-press a pill, "Close pane", confirm), so the wiring from the pane
// strip's and the sheet's `onClosed` to `onSelect` and `onBack` runs end to end. Set up as
// agent-chat-open-space.test.tsx does.
vi.mock("@/lib/theme/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/theme/store")>();
  return {
    ...original,
    useActiveTheme: () => {
      const active = original.useActiveTheme();
      return { ...active, theme: { ...active.theme, surface: { ...active.theme.surface, tabs: "plain", composer: "field" } } };
    },
  };
});
vi.mock("@/lib/chat-gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/chat-gate")>()),
  LAST_RESORT_NO_JOURNAL_MS: 2_000_000_000,
}));
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

import { clearStatus } from "@/lib/status";
import { server } from "@/test/setup";
import { paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import type { AgentView, TabView } from "@/lib/types";
import { AgentChat } from "./agent-chat";

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  clearStatus();
  server.use(http.post(/\/api\/pane\/[^/]+\/close$/, () => HttpResponse.json({ ok: true })));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function paneIn(paneId: string, tabId: string, agent: string, over: Partial<AgentView> = {}): AgentView {
  return {
    paneId,
    workspaceId: "w2",
    workspaceLabel: "collie",
    workspaceNumber: 2,
    tabId,
    agent,
    status: "idle",
    cwd: "/home/you/collie",
    focused: false,
    ...over,
  };
}

const tabsOf = (...ids: string[]): TabView[] =>
  ids.map((tabId, i) => ({ tabId, workspaceId: "w2", number: i + 1, label: `tab${i + 1}`, focused: false, paneCount: 1 }));

function renderChat(overrides: Partial<ComponentProps<typeof AgentChat>> & { agent: AgentView }) {
  const onBack = vi.fn();
  const onSelect = vi.fn();
  const current = overrides.agent;
  const props: ComponentProps<typeof AgentChat> = {
    paneId: current.paneId,
    agents: [],
    shellPanes: [],
    tabs: [],
    text: paneTextWithDraft("recent pane output"),
    onBack,
    onSelect,
    ...overrides,
  };
  const router = createMemoryRouter([{ path: "*", element: withHeaderHost(<AgentChat {...props} />) }]);
  render(<RouterProvider router={router} />);
  return { onBack, onSelect };
}

// The pane strip's pill is named by the agent word; a tab holds one of each below.
async function closeOpenPane(user: ReturnType<typeof userEvent.setup>, pillName: RegExp) {
  // The header's title also carries the agent word, so the pill is found inside the strip's own region.
  const strip = screen.getByRole("navigation", { name: "Panes" });
  fireEvent.contextMenu(within(strip).getByRole("button", { name: pillName }));
  await user.click(screen.getByRole("button", { name: "Close pane" }));
  await user.click(screen.getByRole("button", { name: "Tap again to close" }));
}

describe("AgentChat, closing the open pane", () => {
  it("lands on the next pane of the same tab, not Home", async () => {
    const user = userEvent.setup();
    const first = paneIn("w2:p1", "w2:t1", "claude", { tabPosition: 0 });
    const middle = paneIn("w2:p2", "w2:t1", "codex", { tabPosition: 1 });
    const last = paneIn("w2:p3", "w2:t1", "gemini", { tabPosition: 2 });
    const { onBack, onSelect } = renderChat({ agent: middle, agents: [first, middle, last], tabs: tabsOf("w2:t1") });

    await closeOpenPane(user, /codex/);

    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith("w2:p3"));
    expect(onBack).not.toHaveBeenCalled();
  });

  it("lands on the previous pane when the closed one was last", async () => {
    const user = userEvent.setup();
    const first = paneIn("w2:p1", "w2:t1", "claude", { tabPosition: 0 });
    const last = paneIn("w2:p3", "w2:t1", "gemini", { tabPosition: 1 });
    const { onBack, onSelect } = renderChat({ agent: last, agents: [first, last], tabs: tabsOf("w2:t1") });

    await closeOpenPane(user, /gemini/);

    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith("w2:p1"));
    expect(onBack).not.toHaveBeenCalled();
  });

  it("falls to the next tab's pane when the tab held only this pane (header menu)", async () => {
    const user = userEvent.setup();
    const only = paneIn("w2:p1", "w2:t1", "claude");
    const other = paneIn("w2:p2", "w2:t2", "codex");
    const { onBack, onSelect } = renderChat({ agent: only, agents: [only, other], tabs: tabsOf("w2:t1", "w2:t2") });

    // A lone pane has no strip: the pane menu on the header carries the close.
    await user.click(screen.getByRole("button", { name: /Pane actions|More|Menu/i }));
    await user.click(screen.getByRole("button", { name: "Close pane" }));
    await user.click(screen.getByRole("button", { name: "Tap again to close" }));

    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith("w2:p2"));
    expect(onBack).not.toHaveBeenCalled();
  });

  it("goes Home only when the space has nothing left to land on", async () => {
    const user = userEvent.setup();
    const only = paneIn("w2:p1", "w2:t1", "claude");
    const { onBack, onSelect } = renderChat({ agent: only, agents: [only], tabs: tabsOf("w2:t1") });

    await user.click(screen.getByRole("button", { name: /Pane actions|More|Menu/i }));
    await user.click(screen.getByRole("button", { name: "Close pane" }));
    await user.click(screen.getByRole("button", { name: "Tap again to close" }));

    await waitFor(() => expect(onBack).toHaveBeenCalledOnce());
    expect(onSelect).not.toHaveBeenCalled();
  });
});
