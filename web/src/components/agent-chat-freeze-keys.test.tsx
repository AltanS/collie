import { useState, type ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router";

vi.mock("@/lib/prompt-action", () => ({ submitPromptOption: vi.fn() }));
// The pane is pinned live: the sends here run against a mocked network that never polls first.
vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

import { resetRequestedLines } from "@/lib/loaders";
import { SETTLE_DEADLINE_MS } from "@/lib/harness/guard";
import { submitPromptOption } from "@/lib/prompt-action";
import { server } from "@/test/setup";
import { fixtureAgents, paneTextWithDraft } from "@/test/handlers";
import { withHeaderHost } from "@/test/header-host";
import { AgentChat } from "./agent-chat";

// A press on the Keys board updates a mirror the operator has scrolled up in (issue #977). Every other
// reason to hold the screen still keeps holding it: a plain scroll, Find, and Load older.

const mockSubmit = vi.mocked(submitPromptOption);
let keyPosts = 0;

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("jest", { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) });
  localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" }));
  keyPosts = 0;
  server.use(
    http.post(/\/api\/pane\/[^/]+\/keys$/, () => {
      keyPosts += 1;
      return HttpResponse.json({ ok: true });
    }),
  );
  mockSubmit.mockReset();
  mockSubmit.mockResolvedValue({ status: "sent" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetRequestedLines();
});

type Pane = Partial<ComponentProps<typeof AgentChat>>;

function renderPane(first: Pane, agent = fixtureAgents[0]!, read?: () => Promise<null>) {
  let land: (next: Pane) => void = () => {
    throw new Error("harness not mounted");
  };
  function Host() {
    const [pane, setPane] = useState(first);
    land = (next) => setPane((prev) => ({ ...prev, ...next }));
    return (
      <AgentChat paneId={agent.paneId} agent={agent} agents={[agent]} shellPanes={[]} tabs={[]} text="" onBack={vi.fn()} onSelect={vi.fn()} {...pane} />
    );
  }
  // With `read`, every revalidation is a pane read that stays in flight until the test lets it land.
  const route: RouteObject = { id: "pane", path: "/", element: withHeaderHost(<Host />) };
  if (read) route.loader = read;
  const router = createMemoryRouter([route], read ? { hydrationData: { loaderData: { pane: null } } } : {});
  render(<RouterProvider router={router} />);
  return (next: Pane) => act(() => land(next));
}

const OLD = paneTextWithDraft("the screen before the press");
const NEW = paneTextWithDraft("the screen after the press");
const oldLine = () => screen.queryByText(/the screen before the press/);
const newLine = () => screen.queryByText(/the screen after the press/);

/** Scroll the mirror away from its tail, as a thumb does. jsdom lays nothing out, so the heights are set. */
function scrollUp() {
  const scroller = screen.getByText(/the screen before the press/).closest(".overflow-y-auto")!;
  Object.defineProperties(scroller, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 500 },
    scrollTop: { configurable: true, writable: true, value: 100 },
  });
  fireEvent.scroll(scroller);
}

// The clock is the test's own, so the settle bound cannot run out because the machine is slow. Testing
// Library only drives a fake clock it recognises as Jest's, hence the one-method `jest` global.
const newUser = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

type User = ReturnType<typeof userEvent.setup>;
async function pressDown(user: User) {
  if (screen.queryByRole("button", { name: "Down" }) === null) {
    await user.click(screen.getByRole("button", { name: "Keys" }));
  }
  const before = keyPosts;
  await user.click(screen.getByRole("button", { name: "Down" }));
  await waitFor(() => expect(keyPosts).toBe(before + 1));
  // The POST's answer reaches the composer one turn after the server saw it.
  await act(() => vi.advanceTimersByTimeAsync(20));
}

describe("AgentChat — a key press while scrolled up", () => {
  it("a plain scroll up with no press holds the screen", () => {
    const land = renderPane({ text: OLD, revision: 1 });
    scrollUp();
    land({ text: NEW, revision: 2 });
    expect(oldLine()).toBeInTheDocument();
    expect(newLine()).not.toBeInTheDocument();
  });

  it("shows the screen the key produced, also when it lands late within the settle bound", async () => {
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 });
    scrollUp();
    await pressDown(user);
    pass(SETTLE_DEADLINE_MS - 400);
    land({ text: NEW, revision: 2 });
    expect(newLine()).toBeInTheDocument();
    expect(oldLine()).not.toBeInTheDocument();
  });

  it("holds the screen again once the settle bound has passed", async () => {
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 });
    scrollUp();
    await pressDown(user);
    pass(SETTLE_DEADLINE_MS);
    land({ text: NEW, revision: 2 });
    expect(oldLine()).toBeInTheDocument();
    expect(newLine()).not.toBeInTheDocument();
  });

  it("takes the screen of a read that outlasts the settle bound, and holds again once it has landed", async () => {
    const reads: ((value: null) => void)[] = [];
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 }, fixtureAgents[0]!, () => new Promise((done) => reads.push(done)));
    scrollUp();
    await pressDown(user);
    pass(SETTLE_DEADLINE_MS + 500);
    expect(reads.length).toBeGreaterThan(0);
    land({ text: NEW, revision: 2 });
    expect(newLine()).toBeInTheDocument();
    await act(async () => {
      reads.forEach((done) => done(null));
      await vi.advanceTimersByTimeAsync(20);
    });
    land({ text: OLD, revision: 3 });
    expect(newLine()).toBeInTheDocument();
    expect(oldLine()).not.toBeInTheDocument();
  });

  it("a second press starts the bound again", async () => {
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 });
    scrollUp();
    await pressDown(user);
    pass(SETTLE_DEADLINE_MS - 400);
    await pressDown(user);
    pass(SETTLE_DEADLINE_MS - 400);
    land({ text: NEW, revision: 2 });
    expect(newLine()).toBeInTheDocument();
  });

  it("moves the revision together with the text, so a tap on the new screen is guarded by its revision", async () => {
    const menu = (file: string) =>
      ["the screen before the press", "", `Do you want to create ${file}?`, " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend"].join("\n");
    const user = newUser();
    const land = renderPane({ text: menu("first.txt"), revision: 1 });
    await screen.findByRole("button", { name: "Yes" });
    scrollUp();
    await pressDown(user);
    land({ text: menu("second.txt"), revision: 2 });
    expect(screen.getAllByText(/second\.txt/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/first\.txt/)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Yes" }));
    await waitFor(() => expect(mockSubmit).toHaveBeenCalledTimes(1));
    expect(mockSubmit).toHaveBeenCalledWith(expect.objectContaining({ detectedRevision: 2 }));
  });

  it("a refused key leaves the screen held", async () => {
    server.use(
      http.post(/\/api\/pane\/[^/]+\/keys$/, () => {
        keyPosts += 1;
        return HttpResponse.json({ ok: false, error: "no" }, { status: 500 });
      }),
    );
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 });
    scrollUp();
    await pressDown(user);
    land({ text: NEW, revision: 2 });
    expect(keyPosts).toBe(1);
    expect(oldLine()).toBeInTheDocument();
    expect(newLine()).not.toBeInTheDocument();
  });

  it("holds the screen while Find is open, and follows a press again once it is closed", async () => {
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1 });
    await user.click(screen.getByRole("button", { name: "Pane actions" }));
    await user.click(screen.getByRole("button", { name: "Find in output" }));
    await pressDown(user);
    land({ text: NEW, revision: 2 });
    expect(oldLine()).toBeInTheDocument();
    expect(newLine()).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close find" }));
    await pressDown(user);
    expect(newLine()).toBeInTheDocument();
  });

  it("holds the rows Load older brought, also after a press", async () => {
    const shell = { ...fixtureAgents[0]!, kind: "shell" as const };
    const user = newUser();
    const land = renderPane({ text: OLD, revision: 1, requestedLines: 600, truncated: true }, shell);
    await user.click(screen.getByRole("button", { name: /load older/i }));
    land({ text: `an older row above\n${OLD}`, revision: 2, requestedLines: 1000, truncated: false, olderRead: true });
    expect(screen.getByText(/an older row above/)).toBeInTheDocument();
    await pressDown(user);
    land({ text: NEW, revision: 3, olderRead: false });
    expect(screen.getByText(/an older row above/)).toBeInTheDocument();
    expect(newLine()).not.toBeInTheDocument();
  });
});
