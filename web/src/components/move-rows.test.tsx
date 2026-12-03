import { render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { server } from "@/test/setup";
import { __resetOperatorCommands, loadOperatorCommands } from "@/lib/operator-config";
import { clearStatus, useStatus } from "@/lib/status";
import { resetPollIntent, topologyBursting } from "@/lib/poll-intent";
import type { AgentView, BridgeConfig, OrderResult, TabView, WorkspaceView } from "@/lib/types";
import { PaneActionsSheet } from "./pane-actions-sheet";
import { SpaceActionsSheet } from "./space-actions-sheet";
import { TabActionsSheet } from "./tab-actions-sheet";

// ADR 0202 (pull request 708): every row's menu moves its row, so a phone never needs a drag. The entries show only
// where the row's machine says it takes `POST /api/order` (`order` of /api/config), compute `before` from the rows
// on screen, close the sheet, and send one move with a fresh request id.

const configWith = (order: number | undefined) => {
  const config: BridgeConfig = { push: false, vapidPublicKey: "" };
  if (order !== undefined) config.order = order;
  server.use(http.get("/api/config", () => HttpResponse.json(config)));
};

const bodies: unknown[] = [];
type OrderBody = OrderResult;
function answerMoves(status = 200, body: OrderBody = { ok: true, receipt: { requestId: "x", outcome: "moved", via: "collie", order: [] } }) {
  bodies.length = 0;
  server.use(
    http.post("/api/order", async ({ request }) => {
      bodies.push(await request.json());
      return HttpResponse.json(body, { status });
    }),
  );
}

beforeEach(async () => {
  clearStatus();
  resetPollIntent();
  __resetOperatorCommands();
  configWith(1);
  await loadOperatorCommands();
});
afterEach(() => __resetOperatorCommands());

const tab: TabView = { tabId: "w1:t2", workspaceId: "w1", number: 2, label: "two", focused: false, paneCount: 1 };
const TABS = ["w1:t1", "w1:t2", "w1:t3"];

describe("Move entries: the tab sheet", () => {
  it("offers left, right, to the start and to the end in the middle of the row, above Close", () => {
    render(<TabActionsSheet open onClose={vi.fn()} tab={tab} onRenamed={vi.fn()} onClosed={vi.fn()} siblings={TABS} />);
    const names = ["Move left", "Move right", "Move to start", "Move to end"];
    for (const name of names) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    const close = screen.getByRole("button", { name: "Close tab" });
    const end = screen.getByRole("button", { name: "Move to end" });
    expect(end.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("drops the steps past an edge", () => {
    render(<TabActionsSheet open onClose={vi.fn()} tab={{ ...tab, tabId: "w1:t1" }} onRenamed={vi.fn()} onClosed={vi.fn()} siblings={TABS} />);
    expect(screen.queryByRole("button", { name: "Move left" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move to start" })).toBeNull();
    expect(screen.getByRole("button", { name: "Move right" })).toBeInTheDocument();
  });

  it("sends one move with the row in front of which it goes, closes the sheet and catches up the list", async () => {
    answerMoves();
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onRenamed = vi.fn();
    render(<TabActionsSheet open onClose={onClose} tab={tab} onRenamed={onRenamed} onClosed={vi.fn()} siblings={TABS} />);
    await user.click(screen.getByRole("button", { name: "Move left" }));
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(onRenamed).toHaveBeenCalledOnce());
    expect(bodies).toEqual([{ requestId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/), level: "tab", id: "w1:t2", before: "w1:t1" }]);
    expect(topologyBursting()).toBe(true);
  });

  it("moves to the end with before null", async () => {
    answerMoves();
    const user = userEvent.setup();
    render(<TabActionsSheet open onClose={vi.fn()} tab={tab} onRenamed={vi.fn()} onClosed={vi.fn()} siblings={TABS} />);
    await user.click(screen.getByRole("button", { name: "Move to end" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ before: null });
  });

  it("says a refusal in the bridge's words", async () => {
    answerMoves(404, { ok: false, code: "order.unknown_row", error: "row not found" });
    const user = userEvent.setup();
    const status = renderHook(() => useStatus());
    const onRenamed = vi.fn();
    render(<TabActionsSheet open onClose={vi.fn()} tab={tab} onRenamed={onRenamed} onClosed={vi.fn()} siblings={TABS} />);
    await user.click(screen.getByRole("button", { name: "Move right" }));
    await waitFor(() => expect(status.result.current).toMatchObject({ tone: "error" }));
    expect(status.result.current?.text).toBe("The list changed. Look at it again and move once more.");
    expect(onRenamed).not.toHaveBeenCalled();
  });

  it("shows no Move against a bridge that has no order route", async () => {
    __resetOperatorCommands();
    configWith(undefined);
    await loadOperatorCommands();
    render(<TabActionsSheet open onClose={vi.fn()} tab={tab} onRenamed={vi.fn()} onClosed={vi.fn()} siblings={TABS} />);
    expect(screen.queryByRole("button", { name: "Move left" })).toBeNull();
  });
});

describe("Move entries: the space sheet", () => {
  const space: WorkspaceView = { workspaceId: "w2", number: 2, label: "api", focused: false, activeTabId: "w2:t1", tabCount: 1, paneCount: 1 };
  it("offers Move with no rename declared, and moves the space among its siblings", async () => {
    answerMoves();
    const user = userEvent.setup();
    render(<SpaceActionsSheet open onClose={vi.fn()} space={space} onRenamed={vi.fn()} siblings={["w1", "w2"]} />);
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move right" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Move to start" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ level: "space", id: "w2", before: "w1" });
  });
});

describe("Move entries: the pane sheet", () => {
  const pane: AgentView = { paneId: "p2", workspaceId: "w1", workspaceLabel: "webapp", workspaceNumber: 1, tabId: "w1:t1", agent: "claude", status: "working", cwd: "/home/you/webapp", focused: false };

  it("moves a pane down the list it was opened from", async () => {
    answerMoves();
    const user = userEvent.setup();
    render(
      <PaneActionsSheet open onClose={vi.fn()} pane={pane} onRenamed={vi.fn()} onClosed={vi.fn()} move={{ ids: ["p1", "p2", "p3"], axis: "y" }} />,
    );
    expect(screen.getByRole("button", { name: "Move up" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Move down" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ level: "pane", id: "p2", before: null });
  });

  it("shows no Move in the open pane's header menu, which passes no list", () => {
    render(<PaneActionsSheet open onClose={vi.fn()} pane={pane} onRenamed={vi.fn()} onClosed={vi.fn()} row="open-pane" />);
    expect(screen.queryByRole("button", { name: "Move up" })).toBeNull();
  });

  it("moves a tab when Move up is tapped on the first row of its tab, and moves the pane inside the tab", async () => {
    answerMoves();
    const user = userEvent.setup();
    const spaceRows = [
      { id: "p1", tabId: "w1:t1" },
      { id: "p2", tabId: "w1:t2" },
      { id: "p3", tabId: "w1:t2" },
    ];
    const p2: AgentView = { ...pane, paneId: "p2", tabId: "w1:t2" };
    render(<PaneActionsSheet open onClose={vi.fn()} pane={p2} onRenamed={vi.fn()} onClosed={vi.fn()} move={{ rows: spaceRows, axis: "y" }} />);
    await user.click(screen.getByRole("button", { name: "Move up" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ level: "tab", id: "w1:t2", before: "w1:t1" });
  });

  it("moves the pane to the end of its tab when not at the tab edge, and moves the tab when at the edge", async () => {
    answerMoves();
    const user = userEvent.setup();
    const spaceRows = [
      { id: "p1", tabId: "w1:t1" },
      { id: "p2", tabId: "w1:t1" },
      { id: "p3", tabId: "w1:t2" },
    ];
    const p1: AgentView = { ...pane, paneId: "p1", tabId: "w1:t1" };
    const { rerender } = render(
      <PaneActionsSheet open onClose={vi.fn()} pane={p1} onRenamed={vi.fn()} onClosed={vi.fn()} move={{ rows: spaceRows, axis: "y" }} />,
    );
    await user.click(screen.getByRole("button", { name: "Move to end" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ level: "pane", id: "p1", before: null });

    bodies.length = 0;
    const p2: AgentView = { ...pane, paneId: "p2", tabId: "w1:t1" };
    rerender(<PaneActionsSheet open onClose={vi.fn()} pane={p2} onRenamed={vi.fn()} onClosed={vi.fn()} move={{ rows: spaceRows, axis: "y" }} />);
    await user.click(screen.getByRole("button", { name: "Move down" }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ level: "tab", id: "w1:t1", before: null });
  });
});
