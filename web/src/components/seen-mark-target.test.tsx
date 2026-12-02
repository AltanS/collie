import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { server } from "@/test/setup";
import { __resetOperatorCommands, loadOperatorCommands } from "@/lib/operator-config";
import { LONG_PRESS_MS } from "@/hooks/use-long-press";
import { useReorderDrag } from "@/hooks/use-reorder-drag";
import { clearStatus, useStatus } from "@/lib/status";
import { fixtureAgents } from "@/test/handlers";
import type { AgentView, BridgeConfig } from "@/lib/types";

import { AgentCard } from "./agent-card";
import { PaneRow } from "./agent-sidebar";
import { seenMarkTappable } from "./seen-mark-target";

vi.mock("@/lib/haptics", () => ({ buzz: vi.fn() }));

// THE UNSEEN MARK IS THE CONTROL (ADR 0201, addendum of 2026-12-02): on a row that shows the mark, a tap on the mark
// marks the session seen through the seen route and the row does not open. A row with no mark gets nothing; a
// machine without the route, or a session that may not be marked, keeps the mark a picture.

const UNSEEN: AgentView = { ...fixtureAgents[0]!, status: "done", lastActiveAt: 200, lastSeenAt: 100 };
const SEEN: AgentView = { ...UNSEEN, lastActiveAt: 100, lastSeenAt: 200 };

const posts: { path: string; body: unknown }[] = [];

function configWith(paneSeen: number | undefined) {
  const config: BridgeConfig = { push: false, vapidPublicKey: "" };
  if (paneSeen !== undefined) config.paneSeen = paneSeen;
  server.use(
    http.get("/api/config", () => HttpResponse.json(config)),
    http.post(/\/api\/pane\/[^/]+\/seen$/, async ({ request }) => {
      posts.push({ path: new URL(request.url).pathname, body: await request.json() });
      return HttpResponse.json({ ok: true, seen: true, changed: true });
    }),
  );
}

async function withRoute(route = true) {
  __resetOperatorCommands();
  configWith(route ? 1 : undefined);
  await act(async () => {
    await loadOperatorCommands();
  });
}

beforeEach(() => {
  posts.length = 0;
  clearStatus();
});
afterEach(() => __resetOperatorCommands());

const target = () => screen.queryByRole("button", { name: "Mark as seen" });

describe("seenMarkTappable", () => {
  it("is the mark of a settled, unseen agent session on a machine with the route, and nothing else", () => {
    expect(seenMarkTappable(UNSEEN, 1)).toBe(true);
    expect(seenMarkTappable(UNSEEN, undefined)).toBe(false);
    expect(seenMarkTappable(SEEN, 1)).toBe(false);
    expect(seenMarkTappable({ ...UNSEEN, kind: "shell" }, 1)).toBe(false);
    expect(seenMarkTappable({ ...UNSEEN, status: "working" }, 1)).toBe(false);
  });
});

describe("the dashboard row's mark", () => {
  it("a tap on the mark marks the session seen, with a request id, and the row does not open", async () => {
    await withRoute();
    const user = userEvent.setup();
    const onClick = vi.fn();
    const onSeen = vi.fn();
    render(<AgentCard agent={UNSEEN} onClick={onClick} unseen density="row" seenMark={{ scope: undefined, onSeen }} />);
    const mark = target();
    expect(mark).not.toBeNull();
    // It is a reach over the row, not inside the row's own button.
    expect(mark!.closest("[data-row-box]")).not.toBeNull();
    expect(mark!.parentElement!.querySelector('button[type="button"]')).not.toBe(mark);
    await user.click(mark!);
    await waitFor(() => expect(onSeen).toHaveBeenCalledOnce());
    expect(onClick).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe(`/api/pane/${encodeURIComponent(UNSEEN.paneId)}/seen`);
    expect(posts[0]!.body).toMatchObject({ seen: true, requestId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/u) });
  });

  it("takes the keyboard: Enter and Space mark, and the row's own click does not fire", async () => {
    await withRoute();
    const user = userEvent.setup();
    const onClick = vi.fn();
    const onSeen = vi.fn();
    render(<AgentCard agent={UNSEEN} onClick={onClick} unseen density="row" seenMark={{ scope: undefined, onSeen }} />);
    await user.tab();
    await user.tab();
    expect(target()).toHaveFocus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(onSeen).toHaveBeenCalledTimes(1));
    await user.keyboard(" ");
    await waitFor(() => expect(onSeen).toHaveBeenCalledTimes(2));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("a refusal says why in the status line", async () => {
    await withRoute();
    server.use(http.post(/\/api\/pane\/[^/]+\/seen$/, () => HttpResponse.json({ ok: false, code: "seen.not_settled", error: "the agent is not done" }, { status: 409 })));
    const status = renderHook(() => useStatus());
    const user = userEvent.setup();
    const onSeen = vi.fn();
    render(<AgentCard agent={UNSEEN} onClick={() => {}} unseen density="row" seenMark={{ scope: undefined, onSeen }} />);
    await user.click(target()!);
    await waitFor(() => expect(status.result.current).toMatchObject({ tone: "error" }));
    expect(onSeen).not.toHaveBeenCalled();
  });

  it("a row with no mark gets nothing new", async () => {
    await withRoute();
    render(<AgentCard agent={SEEN} onClick={() => {}} unseen={false} density="row" seenMark={{ scope: undefined }} />);
    expect(target()).toBeNull();
  });

  it("a machine without the route keeps the mark a picture", async () => {
    await withRoute(false);
    render(<AgentCard agent={UNSEEN} onClick={() => {}} unseen density="row" seenMark={{ scope: undefined }} />);
    expect(target()).toBeNull();
    expect(screen.getByRole("img", { name: "unseen" })).toBeInTheDocument();
  });

  it("with no seen mark wiring the row is the button it was, with no box around it", async () => {
    await withRoute();
    const { container } = render(<AgentCard agent={UNSEEN} onClick={() => {}} unseen density="row" />);
    expect(target()).toBeNull();
    expect(container.firstElementChild?.tagName).toBe("BUTTON");
  });

  it("a hold that starts on the mark is a hold on the row: its menu, and no mark", async () => {
    await withRoute();
    vi.useFakeTimers();
    try {
      const onHold = vi.fn();
      const onSeen = vi.fn();
      render(<AgentCard agent={UNSEEN} onClick={() => {}} unseen density="row" onHold={onHold} seenMark={{ scope: undefined, onSeen }} />);
      const mark = target()!;
      fireEvent.pointerDown(mark, { pointerId: 3, pointerType: "touch", button: 0, isPrimary: true });
      act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
      expect(onHold).toHaveBeenCalledOnce();
      fireEvent.pointerUp(mark, { pointerId: 3, pointerType: "touch", button: 0 });
      fireEvent.click(mark);
      expect(onSeen).not.toHaveBeenCalled();
      expect(posts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("in a list whose rows move, a hold on the mark arms the row and its lift opens the row's menu", async () => {
    await withRoute();
    vi.useFakeTimers();
    try {
      const onMenu = vi.fn();
      const onHold = vi.fn();
      function List() {
        const host = useReorderDrag({ axis: "y", enabled: true, onMove: () => {}, onMenu });
        return (
          <div {...host}>
            <AgentCard agent={UNSEEN} onClick={() => {}} unseen density="row" onHold={onHold} order={{ key: UNSEEN.paneId, group: "t" }} seenMark={{ scope: undefined }} />
          </div>
        );
      }
      render(<List />);
      const mark = target()!;
      fireEvent.pointerDown(mark, { pointerId: 3, pointerType: "touch", button: 0, isPrimary: true });
      act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 50));
      expect(onMenu).not.toHaveBeenCalled();
      expect(onHold).not.toHaveBeenCalled();
      fireEvent.pointerUp(mark, { pointerId: 3, pointerType: "touch", button: 0 });
      expect(onMenu).toHaveBeenCalledExactlyOnceWith(UNSEEN.paneId, "t");
      fireEvent.click(mark);
      expect(posts).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the sidebar row's mark", () => {
  it("a tap on the mark marks the session seen, and the row does not open", async () => {
    await withRoute();
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onSeen = vi.fn();
    render(<PaneRow pane={UNSEEN} active={false} onSelect={onSelect} roomy seenMark={{ scope: undefined, onSeen }} />);
    await user.click(target()!);
    await waitFor(() => expect(onSeen).toHaveBeenCalledOnce());
    expect(onSelect).not.toHaveBeenCalled();
    expect(posts).toHaveLength(1);
  });

  it("a shell row and a seen row get nothing", async () => {
    await withRoute();
    render(
      <>
        <PaneRow pane={SEEN} active={false} onSelect={() => {}} roomy seenMark={{ scope: undefined }} />
        <PaneRow pane={{ ...UNSEEN, paneId: "w9:p9", kind: "shell", agent: "shell" }} active={false} onSelect={() => {}} roomy seenMark={{ scope: undefined }} />
      </>,
    );
    expect(target()).toBeNull();
  });
});
