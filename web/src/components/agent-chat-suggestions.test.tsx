import type { ComponentProps } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The agent's suggested prompts in Chat (ADR 0200), and the strip rule they share with the file mention
// (ADR 0203). Kept beside agent-chat.test.tsx because that file sits at its size ceiling
// (scripts/test-file-size.test.ts). Set up as agent-chat.test.tsx does: the plain tab row and the field
// composer, the Chat gate's clock out of reach, the pane pinned live.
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

import { server } from "@/test/setup";
import { clearStatus } from "@/lib/status";
import { __resetZen } from "@/lib/zen";
import { __resetStripsCollapsed } from "@/lib/strips-collapsed";
import { __resetHarnessPrefs } from "@/lib/harness-prefs";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import type { AgentView, Suggestion } from "@/lib/types";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  clearStatus();
  __resetZen();
  __resetStripsCollapsed();
  __resetHarnessPrefs();
  __resetOperatorCommands();
});

function renderChat(overrides: Partial<ComponentProps<typeof AgentChat>> = {}) {
  const agent = fixtureAgents[0]!;
  const props: ComponentProps<typeof AgentChat> = {
    paneId: agent.paneId,
    agent,
    agents: fixtureAgents,
    shellPanes: [],
    tabs: [],
    text: paneTextWithDraft("recent pane output"),
    onBack: vi.fn(),
    onSelect: vi.fn(),
    ...overrides,
  };
  render(<RouterProvider router={createMemoryRouter([{ path: "/", element: withHeaderHost(<AgentChat {...props} />) }])} />);
  return { props };
}

async function openPaneMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Pane actions" }));
}

// A minimal permission dialog at the buffer tail, as agent-chat.test.tsx draws it.
const MENU_TEXT = [
  "Do you want to create hello.txt?",
  " ❯ 1. Yes",
  "   2. No",
  "",
  " Esc to cancel · Tab to amend",
].join("\n");

// ── THE AGENT'S SUGGESTED NEXT PROMPTS (#433, ADR 0200) ─────────────────────────────────────────
//
// Chips above the composer, in the Chat body. The bridge gates the list on the agent being idle or done and
// cleans it, so this side draws what it is given and keeps only the gates of where a tap can land. A tap is a
// draft and never a send: the text lands in the box and no write leaves the phone. The row is a strip named
// "Suggested" (its word is unpainted on this route, the strips' rule, but it names the row).
describe("AgentChat — suggested prompts", () => {
  const SUGGESTIONS: Suggestion[] = [
    { text: "run the tests", source: "tag" },
    { text: "Rewrite it", source: "tag" },
    { text: "fix it", source: "ghost" },
  ];
  const settled = (overrides: Partial<AgentView> = {}): AgentView => ({
    ...fixtureAgents[0]!,
    hasSession: true,
    status: "idle",
    suggestions: SUGGESTIONS,
    ...overrides,
  });
  const strip = () => screen.queryByRole("navigation", { name: "Suggested" });

  /** Every request that is not a read, as `METHOD /path`. */
  const writes: string[] = [];
  function logWrites({ request }: { request: Request }) {
    if (request.method !== "GET") writes.push(`${request.method} ${new URL(request.url).pathname}`);
  }
  beforeEach(() => {
    writes.length = 0;
    server.events.on("request:start", logWrites);
  });
  afterEach(() => server.events.removeListener("request:start", logWrites));

  it("draws the chips in the bridge's order, a tag and a ghost alike", async () => {
    renderChat({ agent: settled() });
    await screen.findByText("what changed today?");
    const row = await screen.findByRole("navigation", { name: "Suggested" });
    const chips = within(row).getAllByRole("button");
    expect(chips.map((b) => b.textContent)).toEqual(SUGGESTIONS.map((s) => s.text));
    expect(chips.map((b) => b.getAttribute("data-source"))).toEqual(["tag", "tag", "ghost"]);
  });

  it("draws none when the bridge sent none, which is also what it does while the agent works", async () => {
    renderChat({ agent: settled({ suggestions: undefined }) });
    await screen.findByText("what changed today?");
    expect(strip()).toBeNull();
  });

  it("draws none while a dialog owns the keyboard", async () => {
    renderChat({ agent: settled(), text: MENU_TEXT });
    await screen.findByText("what changed today?");
    expect(await screen.findByRole("button", { name: "Yes" })).toBeInTheDocument();
    expect(strip()).toBeNull();
  });

  it("takes the chips away when the ⋮ row switches the body to the Terminal", async () => {
    const user = userEvent.setup();
    renderChat({ agent: settled() });
    await screen.findByRole("navigation", { name: "Suggested" });

    await openPaneMenu(user);
    await user.click(screen.getByRole("button", { name: "Terminal view" }));

    expect(await screen.findByText(/recent pane output/)).toBeInTheDocument();
    await waitFor(() => expect(strip()).toBeNull());
  });

  it("a tap puts the text in the composer and sends nothing; the chips stay", async () => {
    const user = userEvent.setup();
    renderChat({ agent: settled() });
    await screen.findByText("what changed today?");
    const box = screen.getByPlaceholderText(/type a reply/i);

    await user.click(await screen.findByRole("button", { name: "run the tests" }));
    expect(box).toHaveValue("run the tests");
    expect(box).toHaveFocus();
    // A second tap appends after a space, as a slash command does, rather than replacing the draft.
    await user.click(screen.getByRole("button", { name: "Rewrite it" }));
    expect(box).toHaveValue("run the tests Rewrite it");

    expect(screen.getByRole("button", { name: "run the tests" })).toBeInTheDocument();
    expect(writes.filter((w) => /\/(reply|keys|send)$/.test(w))).toEqual([]);
  });

  it("renders a suggestion's markup as the literal text it is", async () => {
    const user = userEvent.setup();
    const text = "<b>bold</b> & <img src=x onerror=alert(1)>";
    renderChat({ agent: settled({ suggestions: [{ text, source: "tag" }] }) });
    await screen.findByText("what changed today?");
    const chip = await screen.findByRole("button", { name: text });
    expect(chip.querySelector("b, img")).toBeNull();
    await user.click(chip);
    expect(screen.getByPlaceholderText(/type a reply/i)).toHaveValue(text);
  });

  it("a very long suggestion is cut to one line on the chip, and the whole text lands in the box", async () => {
    const user = userEvent.setup();
    const text = "word ".repeat(40).trim();
    renderChat({ agent: settled({ suggestions: [{ text, source: "ghost" }] }) });
    await screen.findByText("what changed today?");
    const chip = await screen.findByRole("button", { name: text });
    expect(chip.className).toMatch(/max-w-64/);
    expect(chip.querySelector("span")?.className).toMatch(/truncate/);
    await user.click(chip);
    expect(screen.getByPlaceholderText(/type a reply/i)).toHaveValue(text);
  });

  it("draws one chip when there is one", async () => {
    renderChat({ agent: settled({ suggestions: [{ text: "ship it", source: "tag" }] }) });
    const row = await screen.findByRole("navigation", { name: "Suggested" });
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["ship it"]);
  });

  describe("the person's own switch (Settings, Chat)", () => {
    it("is on by default: a device that stored nothing draws the row", async () => {
      localStorage.removeItem("collie:display-prefs:v4");
      renderChat({ agent: settled() });
      expect(await screen.findByRole("navigation", { name: "Suggested" })).toBeInTheDocument();
    });

    it("off draws no row, whatever the bridge sent", async () => {
      localStorage.setItem("collie:display-prefs:v4", JSON.stringify({ suggestedPrompts: false }));
      renderChat({ agent: settled() });
      await screen.findByText("what changed today?");
      expect(strip()).toBeNull();
      expect(screen.queryByRole("button", { name: "run the tests" })).toBeNull();
    });
  });

  it("stands the row down while the strip over the box shows a typed token's chips (ADR 0203), and brings it back", async () => {
    const user = userEvent.setup();
    renderChat({ agent: settled({ mention: { lead: "@", quote: null } }) });
    await screen.findByRole("navigation", { name: "Suggested" });
    const box = screen.getByPlaceholderText(/type a reply/i);
    await user.type(box, "@re");
    expect(await screen.findByRole("group", { name: "File suggestions" })).toBeInTheDocument();
    await waitFor(() => expect(strip()).toBeNull());
    await user.clear(box);
    expect(await screen.findByRole("navigation", { name: "Suggested" })).toBeInTheDocument();
    await user.type(box, "/comp");
    expect(await screen.findByRole("group", { name: "Agent commands" })).toBeInTheDocument();
    await waitFor(() => expect(strip()).toBeNull());
  });

  // jsdom has no `visualViewport`, so `useKeyboardOpen` returns early and every other case here renders the
  // resting geometry; the stub is installed and removed inside the one test that wants it.
  it("stands the row down while the soft keyboard is up, and brings it back when the keyboard goes", async () => {
    const listeners = new Set<() => void>();
    const vv = {
      width: 390,
      height: 844,
      addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
    };
    const had = Object.getOwnPropertyDescriptor(window, "visualViewport");
    Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
    try {
      renderChat({ agent: settled() });
      await screen.findByRole("navigation", { name: "Suggested" });
      act(() => document.querySelector<HTMLTextAreaElement>('[data-slot="chat-input"]')!.focus());
      vv.height = 460;
      act(() => listeners.forEach((fn) => fn()));
      await waitFor(() => expect(strip()).toBeNull());
      vv.height = 844;
      act(() => listeners.forEach((fn) => fn()));
      expect(await screen.findByRole("navigation", { name: "Suggested" })).toBeInTheDocument();
    } finally {
      if (had) Object.defineProperty(window, "visualViewport", had);
      else Reflect.deleteProperty(window, "visualViewport");
    }
  });
});
