import { act, cleanup, fireEvent, queries, render, renderHook, screen, waitFor, within, type BoundFunctions } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { __resetBeltIntents } from "@/lib/belt-intent";
import { paneRowKey } from "@/lib/hosts";
import { ROOT_ROUTE_ID, type HomeData, type PaneData } from "@/lib/loaders";
import { panePath } from "@/lib/nav";
import { __resetOpenBeside } from "@/lib/open-beside";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { paneScopeKey, type Scope } from "@/lib/scope";
import { clearStatus, useStatus } from "@/lib/status";
import type { ActionResponse, AgentView, BridgeConfig, DeviceAuth, MuxCapability, MuxConfig, ServerSummary } from "@/lib/types";
import { __resetWideLayoutStore } from "@/lib/wide-layout-store";
import { DetailRoute } from "@/routes/detail";
import { withHeaderHost } from "@/test/header-host";
import { CrewProvider } from "./crew-provider";
import { server } from "@/test/setup";

// «слева в панели вкладки в которых я уже сделал exit которые не нужны, я не могу закрыть через правую
// кнопку мышки. мне нужно обязательно выходить на главную страницу ... хотелось бы не выходя из
// пространства иметь просто с боковой панели закрывать вкладку».
//
// The large-screen layout through the real DetailRoute, as wide-layout.test.tsx mounts it. The world
// is alive: a pane closed through the mocked `closePane` leaves the next snapshot, as on a bridge.

const { closePane } = vi.hoisted(() => ({ closePane: vi.fn() }));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  closePane,
}));
vi.mock("@/components/agent-chat", () => ({
  AgentChat: ({ paneId }: { paneId: string }) => <div data-testid="chat">{`pane:${paneId}`}</div>,
}));
vi.mock("@/hooks/use-loading-stalled", () => ({ useLoadingStalled: () => false }));
vi.mock("@/hooks/use-strip-snap", () => ({ useStripSnap: () => undefined }));

function pane(paneId: string, workspaceId: string, label: string, kind: "agent" | "shell" = "agent"): AgentView {
  return {
    paneId,
    workspaceId,
    workspaceLabel: label,
    workspaceNumber: workspaceId === "w1" ? 1 : 2,
    tabId: `${workspaceId}:t1`,
    agent: kind === "agent" ? "claude" : "shell",
    paneLabel: paneId,
    status: "idle",
    cwd: "/home/me/proj",
    focused: false,
    kind,
  };
}

const A1 = pane("w1:p1", "w1", "alpha");
const A2 = pane("w1:p2", "w1", "alpha");
const A3 = pane("w1:p3", "w1", "alpha");
const SH = pane("w1:p9", "w1", "alpha", "shell");
const B1 = pane("w2:p1", "w2", "beta");
const OTHER_SESSION: AgentView = { ...pane("w5:p1", "w5", "gamma"), session: "project-y" };

const REFUSAL = "the bridge refused this close";

let extraAgents: AgentView[] = [];
let device: DeviceAuth | undefined;
let rootError = false;
// A crew case names its whole herd and roster; afterEach clears both.
let crewAgents: AgentView[] | null = null;
let roster: ServerSummary[] = [];
const closed = new Set<string>();

function scopeOf(request: Request): Scope {
  const session = new URL(request.url).searchParams.get("s");
  return session === null ? {} : { session };
}

const alive = (p: AgentView) => !closed.has(p.paneId);

const home = (request: Request): HomeData => ({
  bridge: "connected",
  agents: crewAgents ?? [A1, A2, A3, B1, ...extraAgents].filter(alive),
  shellPanes: [SH].filter(alive),
  workspaces: [],
  tabs: [],
  device,
  sessions: [],
  servers: roster,
  ts: 0,
  scope: scopeOf(request),
  viewAll: false,
  snoozedUntil: null,
  update: undefined,
  error: rootError,
  authError: false,
});

function makeRouter(address: string) {
  return createMemoryRouter(
    [
      {
        id: ROOT_ROUTE_ID,
        path: "/",
        loader: ({ request }) => home(request),
        element: withHeaderHost(
          roster.length > 0 ? (
            <CrewProvider servers={roster} ts={20_000} pollMs={1500}>
              <Outlet />
            </CrewProvider>
          ) : (
            <Outlet />
          ),
        ),
        children: [
          { index: true, element: <div data-testid="home">HOME</div> },
          {
            path: "pane/:paneId",
            loader: ({ params, request }): PaneData => ({
              paneId: params.paneId ?? "",
              scope: scopeOf(request),
              text: "",
              truncated: false,
              requestedLines: 600,
              revision: 0,
              error: false,
              authError: false,
            }),
            element: <DetailRoute />,
          },
        ],
      },
    ],
    { initialEntries: [address] },
  );
}

function answer(query: string): boolean {
  const minW = /min-width:\s*(\d+)px/.exec(query);
  const minH = /min-height:\s*(\d+)px/.exec(query);
  return minW !== null && 1200 >= Number(minW[1]) && (minH === null || 900 >= Number(minH[1]));
}

function declares(capabilities: Partial<Record<MuxCapability, boolean>>) {
  const mux: MuxConfig = { name: "reference", capabilities, unsupportedKeys: [], notes: {} };
  server.use(http.get("/api/config", () => HttpResponse.json({ push: false, vapidPublicKey: "", mux })));
}

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  __resetWideLayoutStore();
  __resetBeltIntents();
  __resetOpenBeside();
  clearStatus();
  closed.clear();
  closePane.mockReset();
  closePane.mockImplementation((paneId: string): Promise<ActionResponse> => {
    closed.add(paneId);
    return Promise.resolve({ ok: true });
  });
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      // SAFETY: a stand-in for the browser's MediaQueryList with every member the app reads.
      ({
        matches: answer(query),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  server.use(http.get("/api/pane/:id", () => HttpResponse.json({ text: "preview rows", truncated: false, revision: 1 })));
  declares({ closePane: true, renamePane: true, setFocus: true });
});
afterEach(() => {
  cleanup();
  extraAgents = [];
  device = undefined;
  rootError = false;
  crewAgents = null;
  roster = [];
  vi.unstubAllGlobals();
  __resetWideLayoutStore();
  __resetOperatorCommands();
});

async function mount(address: string) {
  const router = makeRouter(address);
  const { container } = render(<RouterProvider router={router} />);
  await waitFor(() => expect(container.querySelector('[data-testid="chat"]')).not.toBeNull());
  const at = () => `${router.state.location.pathname}${router.state.location.search}`;
  return { router, container, at };
}

const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);
const columns = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-col-key]")];
const sidebarRow = (root: ParentNode, p: AgentView) =>
  [...q(root, "aside")!.querySelectorAll<HTMLElement>("[data-pane-key]")].find((el) => el.dataset.paneKey === paneRowKey(p)) ?? null;
const shownPane = (root: ParentNode) => q(root, '[data-testid="chat"]')?.textContent;

const CLOSE = "Close pane";
const ARMED = "Tap again to close";

/** Right click on the row: the sheet that opens, found by its "Open here" row. */
async function openMenu(container: HTMLElement, p: AgentView) {
  fireEvent.contextMenu(sidebarRow(container, p)!);
  const openHere = await screen.findByRole("button", { name: "Open here" });
  return within(openHere.closest<HTMLElement>('[role="dialog"]') ?? document.body);
}

async function closeFromRow(container: HTMLElement, p: AgentView) {
  const sheet = await openMenu(container, p);
  await waitFor(() => expect(sheet.queryByRole("button", { name: CLOSE })).not.toBeNull());
  fireEvent.click(sheet.getByRole("button", { name: CLOSE }));
  fireEvent.click(await sheet.findByRole("button", { name: ARMED }));
  await waitFor(() => expect(closePane).toHaveBeenCalled());
}

async function openBeside(container: HTMLElement, p: AgentView) {
  const sheet = await openMenu(container, p);
  fireEvent.click(sheet.getByRole("button", { name: "Open beside" }));
  await waitFor(() => expect(shownPane(container)).toBe(`pane:${p.paneId}`));
}

async function foldSidebar(container: HTMLElement) {
  fireEvent.click(q(container, '[data-slot="sidebar-toggle"]')!);
  await waitFor(() => expect(q(container, 'aside[data-slot="rail"]')).not.toBeNull());
}

/** Time for anything a wrong implementation would still do after the answer to reach the route. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe("@oracle:requirement @req:CLOSE-1 the row's right-click menu", () => {
  it("offers Close pane beside Open here and Open beside, and opening it moves nothing", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    expect(sheet.getByRole("button", { name: "Open beside" })).toBeInTheDocument();
    expect(await sheet.findByRole("button", { name: CLOSE })).toBeInTheDocument();
    expect(at()).toBe(panePath(A1.paneId));
    expect(shownPane(container)).toBe(`pane:${A1.paneId}`);
    expect(closePane).not.toHaveBeenCalled();
  });

  it("offers Close pane on the row of the pane on screen too", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A1);
    expect(await sheet.findByRole("button", { name: CLOSE })).toBeInTheDocument();
    expect(at()).toBe(panePath(A1.paneId));
  });

  it("offers Close pane on the row of a shell pane", async () => {
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, SH);
    expect(await sheet.findByRole("button", { name: CLOSE })).toBeInTheDocument();
  });

  it("offers it on the folded sidebar as well, and opening it moves nothing", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await foldSidebar(container);
    const sheet = await openMenu(container, A2);
    expect(sheet.getByRole("button", { name: "Open beside" })).toBeInTheDocument();
    expect(await sheet.findByRole("button", { name: CLOSE })).toBeInTheDocument();
    expect(at()).toBe(panePath(A1.paneId));
  });

  it("Open here still opens the pane in the focused column", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    fireEvent.click(sheet.getByRole("button", { name: "Open here" }));
    await waitFor(() => expect(at()).toBe(panePath(A2.paneId)));
    expect(columns(container)).toHaveLength(1);
    expect(closePane).not.toHaveBeenCalled();
  });

  it("Open beside still adds a column", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await openBeside(container, A2);
    expect(at()).toBe(panePath(A2.paneId));
    expect(columns(container).map((c) => c.dataset.colKey)).toEqual([paneScopeKey({}, A1.paneId), paneScopeKey({}, A2.paneId)]);
    expect(closePane).not.toHaveBeenCalled();
  });
});

describe("@oracle:requirement @req:CLOSE-2 two clicks close the row's pane", () => {
  it("the first click arms it and calls nothing", async () => {
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    fireEvent.click(await sheet.findByRole("button", { name: CLOSE }));
    expect(await sheet.findByRole("button", { name: ARMED })).toBeInTheDocument();
    await settle();
    expect(closePane).not.toHaveBeenCalled();
  });

  it("the second click closes that row's pane, once", async () => {
    const { container } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A2);
    await settle();
    expect(closePane).toHaveBeenCalledTimes(1);
    expect(closePane.mock.calls[0]?.[0]).toBe(A2.paneId);
    // SAFETY: the second argument of `closePane` is its `scope?: Scope` (lib/api.ts).
    expect((closePane.mock.calls[0]?.[1] as Scope | undefined)?.session).toBeUndefined();
  });

  it("a pane of another session is closed in that session", async () => {
    extraAgents = [OTHER_SESSION];
    const { container } = await mount(panePath(A1.paneId));
    await closeFromRow(container, OTHER_SESSION);
    expect(closePane).toHaveBeenCalledTimes(1);
    expect(closePane.mock.calls[0]?.[0]).toBe(OTHER_SESSION.paneId);
    expect(closePane.mock.calls[0]?.[1]).toMatchObject({ session: "project-y" });
  });

  it("a pane of the session on screen is closed in that session", async () => {
    const { container } = await mount(panePath(A1.paneId, { session: "project-x" }));
    await closeFromRow(container, A2);
    expect(closePane.mock.calls[0]?.[1]).toMatchObject({ session: "project-x" });
  });

  it("arming one row does not arm another: a single click on the next row closes nothing", async () => {
    const { container } = await mount(panePath(A1.paneId));
    const first = await openMenu(container, A2);
    fireEvent.click(await first.findByRole("button", { name: CLOSE }));
    await first.findByRole("button", { name: ARMED });

    fireEvent.contextMenu(sidebarRow(container, A3)!);
    const next = await screen.findByRole("button", { name: CLOSE });
    fireEvent.click(next);
    await settle();
    expect(closePane).not.toHaveBeenCalled();
  });
});

describe("@oracle:requirement @req:CLOSE-3 closing a pane that is not the route's", () => {
  it("leaves the route where it is, and the row goes", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A3);
    await waitFor(() => expect(sidebarRow(container, A3)).toBeNull());
    await settle();
    expect(at()).toBe(panePath(A1.paneId));
    expect(shownPane(container)).toBe(`pane:${A1.paneId}`);
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("leaves the route alone for a pane of another space", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, B1);
    await waitFor(() => expect(sidebarRow(container, B1)).toBeNull());
    await settle();
    expect(at()).toBe(panePath(A1.paneId));
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("closing a column beside the focus leaves the focus and drops that column", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await openBeside(container, A2);
    await closeFromRow(container, A1);
    await waitFor(() => expect(columns(container).map((c) => c.dataset.colKey)).toEqual([paneScopeKey({}, A2.paneId)]));
    await settle();
    expect(at()).toBe(panePath(A2.paneId));
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("closes the sheet, so the operator stays in the space with nothing over it", async () => {
    const { container } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A3);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open here" })).toBeNull());
  });
});

describe("@oracle:requirement @req:CLOSE-4 closing the route's pane with another column open", () => {
  it("moves to that column's pane, not to another pane of the space and not home", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await openBeside(container, A2);
    await closeFromRow(container, A2);
    await waitFor(() => expect(at()).toBe(panePath(A1.paneId)));
    await waitFor(() => expect(columns(container).map((c) => c.dataset.colKey)).toEqual([paneScopeKey({}, A1.paneId)]));
    expect(shownPane(container)).toBe(`pane:${A1.paneId}`);
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("keeps the session on screen in the address it moves to", async () => {
    const scope = { session: "project-x" };
    const { container, at } = await mount(panePath(A1.paneId, scope));
    await openBeside(container, A2);
    await closeFromRow(container, A2);
    await waitFor(() => expect(at()).toBe(panePath(A1.paneId, scope)));
  });
});

describe("@oracle:requirement @req:CLOSE-5 closing the route's pane with one column and other panes in the space", () => {
  const SAME_SPACE = [A2, A3, SH].map((p) => panePath(p.paneId));

  it("moves to one of those panes, same space, not home", async () => {
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A1);
    await waitFor(() => expect(at()).not.toBe(panePath(A1.paneId)));
    expect(SAME_SPACE).toContain(at());
    await waitFor(() => expect(shownPane(container)).toBe(`pane:${decodeURIComponent(at().slice("/pane/".length))}`));
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("keeps the session on screen in the address it moves to", async () => {
    const scope = { session: "project-x" };
    const { at } = await mount(panePath(A1.paneId, scope));
    await waitFor(() => expect(sidebarRow(document.body, A1)).not.toBeNull());
    await closeFromRow(document.body, A1);
    await waitFor(() => expect(at()).not.toBe(panePath(A1.paneId, scope)));
    expect([A2, A3, SH].map((p) => panePath(p.paneId, scope))).toContain(at());
  });
});

describe("@oracle:requirement @req:CLOSE-6 closing the only pane of the space", () => {
  it("goes home, with no error screen", async () => {
    const { container, at } = await mount(panePath(B1.paneId));
    await closeFromRow(container, B1);
    await waitFor(() => expect(at()).toBe("/"));
    expect(await screen.findByTestId("home")).toBeInTheDocument();
  });

  it("goes home of the same session", async () => {
    const { container, at } = await mount(panePath(B1.paneId, { session: "project-x" }));
    await closeFromRow(container, B1);
    await waitFor(() => expect(at()).toBe("/?s=project-x"));
    expect(await screen.findByTestId("home")).toBeInTheDocument();
  });
});

describe("@oracle:requirement @req:CLOSE-7 a device that may not close", () => {
  it("a read-only device is offered no Close pane, and the rest of the menu stays", async () => {
    device = { enforced: true, device: "phone", authorized: false };
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    expect(sheet.getByRole("button", { name: "Open beside" })).toBeInTheDocument();
    await settle();
    expect(sheet.queryByRole("button", { name: CLOSE })).toBeNull();
  });

  it("a saved copy is offered no Close pane, and the rest of the menu stays", async () => {
    rootError = true;
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    expect(sheet.getByRole("button", { name: "Open beside" })).toBeInTheDocument();
    await settle();
    expect(sheet.queryByRole("button", { name: CLOSE })).toBeNull();
  });

  it("a multiplexer that cannot close a pane is offered no Close pane", async () => {
    declares({ closePane: false, renamePane: true, setFocus: true });
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    await waitFor(() => expect(sheet.queryByRole("button", { name: CLOSE })).toBeNull());
    await settle();
    expect(sheet.queryByRole("button", { name: CLOSE })).toBeNull();
  });
});

describe("@oracle:requirement @req:CLOSE-8 a close that fails", () => {
  const FAILURES: Array<[string, () => Promise<ActionResponse>]> = [
    ["refused", () => Promise.resolve({ ok: false, error: REFUSAL })],
    ["rejected", () => Promise.reject(new Error(REFUSAL))],
  ];

  /** The app's status line is the way a sheet reports a failure (pane-actions-sheet.tsx); text in the sheet counts too. */
  function failureShown(status: { current: { text: string } | null }) {
    return status.current?.text.includes(REFUSAL) === true || screen.queryByText(new RegExp(REFUSAL, "u")) !== null;
  }

  it.each(FAILURES)("%s on the route's pane: the route stays, the failure shows, nothing moves", async (_name, fail) => {
    closePane.mockImplementation(fail);
    const status = renderHook(() => useStatus());
    const { container, at } = await mount(panePath(A1.paneId));
    const before = columns(container).map((c) => c.dataset.colKey);
    await closeFromRow(container, A1);

    await waitFor(() => expect(failureShown({ current: status.result.current })).toBe(true));
    await settle();
    expect(at()).toBe(panePath(A1.paneId));
    expect(shownPane(container)).toBe(`pane:${A1.paneId}`);
    expect(columns(container).map((c) => c.dataset.colKey)).toEqual(before);
    expect(sidebarRow(container, A1)).not.toBeNull();
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it.each(FAILURES)("%s on another row: the sheet stays open and the route stays", async (_name, fail) => {
    closePane.mockImplementation(fail);
    const status = renderHook(() => useStatus());
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A2);

    await waitFor(() => expect(failureShown({ current: status.result.current })).toBe(true));
    await settle();
    expect(screen.getByRole("button", { name: "Open here" })).toBeInTheDocument();
    expect(at()).toBe(panePath(A1.paneId));
    expect(sidebarRow(container, A2)).not.toBeNull();
  });
});

describe("@oracle:requirement @req:CLOSE-9 the operator moves while the close is on its way", () => {
  /** The close waits until the case lets it finish; the pane leaves the world only then. */
  function holdClose() {
    let finish: () => void = () => undefined;
    closePane.mockImplementation(
      (paneId: string) =>
        new Promise<ActionResponse>((resolve) => {
          finish = () => {
            closed.add(paneId);
            resolve({ ok: true });
          };
        }),
    );
    return {
      release: () => act(async () => finish()),
    };
  }

  async function dismissSheet() {
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open here" })).toBeNull());
  }

  /** The herd read that follows any close in the running app, so the world on screen is the new one. */
  async function nextPoll(router: ReturnType<typeof makeRouter>) {
    await act(async () => {
      await router.revalidate();
    });
    await waitFor(() => expect(sidebarRow(document.body, A1)).toBeNull());
  }

  async function goToRow(container: HTMLElement, at: () => string, p: AgentView) {
    fireEvent.click(sidebarRow(container, p)!);
    await waitFor(() => expect(at()).toBe(panePath(p.paneId)));
    await waitFor(() => expect(shownPane(container)).toBe(`pane:${p.paneId}`));
  }

  it("A: moved onto the pane being closed: the route leaves it for a live pane of the space", async () => {
    const held = holdClose();
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A2);
    await dismissSheet();
    await goToRow(container, at, A2);

    await held.release();
    await waitFor(() => expect(at()).not.toBe(panePath(A2.paneId)));
    expect([A1, A3, SH].map((p) => panePath(p.paneId))).toContain(at());
    expect(screen.queryByTestId("home")).toBeNull();
  });

  it("B: moved away from the pane being closed: the route stays on the new pane", async () => {
    const held = holdClose();
    const { router, container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A1);
    await dismissSheet();
    await goToRow(container, at, A3);

    await held.release();
    await nextPoll(router);
    await settle();
    expect(at()).toBe(panePath(A3.paneId));
    expect(shownPane(container)).toBe(`pane:${A3.paneId}`);
    expect(columns(container).map((c) => c.dataset.colKey)).toEqual([paneScopeKey({}, A3.paneId)]);
  });

  it("B: the strip built while the close was on its way is not overwritten by the old one", async () => {
    const held = holdClose();
    const { router, container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A1);
    await dismissSheet();
    await goToRow(container, at, A3);
    // Beside it the shell, not A2: A2 is A1's next neighbour, where a stale move would land anyway.
    await openBeside(container, SH);
    const built = [paneScopeKey({}, A3.paneId), paneScopeKey({}, SH.paneId)];
    expect(columns(container).map((c) => c.dataset.colKey)).toEqual(built);

    await held.release();
    await nextPoll(router);
    await settle();
    expect(at()).toBe(panePath(SH.paneId));
    expect(columns(container).map((c) => c.dataset.colKey)).toEqual(built);
  });

  it("B: the closed row leaves the sidebar without waiting for the next poll", async () => {
    const held = holdClose();
    const { container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A1);
    await dismissSheet();
    await goToRow(container, at, A3);

    await held.release();
    await waitFor(() => expect(sidebarRow(container, A1)).toBeNull());
  });

  it("B: moved to another space: the route is not pulled back to the old one", async () => {
    const held = holdClose();
    const { router, container, at } = await mount(panePath(A1.paneId));
    await closeFromRow(container, A1);
    await dismissSheet();
    await goToRow(container, at, B1);

    await held.release();
    await nextPoll(router);
    await settle();
    expect(at()).toBe(panePath(B1.paneId));
    expect(shownPane(container)).toBe(`pane:${B1.paneId}`);
  });
});

describe("@oracle:requirement @req:CLOSE-10 a crew: one pane id on two machines", () => {
  const SERVERS: ServerSummary[] = [
    { id: "bluefin", name: "bluefin", isLead: true, reachable: true, protocol: "ok", lastSeenAt: 20_000 },
    { id: "workshop", name: "workshop", isLead: false, reachable: true, protocol: "ok", lastSeenAt: 20_000 },
  ];
  const HERE: AgentView = { ...pane("w1:p2", "w1", "alpha"), host: "bluefin" };
  const LEAD: AgentView = { ...pane("w1:p1", "w1", "alpha"), host: "bluefin" };
  const MEMBER: AgentView = { ...pane("w1:p1", "w1", "far"), host: "workshop" };

  function crewWorld(servers: ServerSummary[]) {
    roster = servers;
    crewAgents = [HERE, LEAD, MEMBER];
    closePane.mockImplementation(() => Promise.resolve({ ok: true }));
  }

  it("closing the member's row names that machine", async () => {
    crewWorld(SERVERS);
    const { container } = await mount(panePath(HERE.paneId));
    await closeFromRow(container, MEMBER);
    expect(closePane).toHaveBeenCalledTimes(1);
    expect(closePane.mock.calls[0]?.[0]).toBe("w1:p1");
    expect(closePane.mock.calls[0]?.[1]).toMatchObject({ host: "workshop" });
  });

  it("closing the lead's row names no machine", async () => {
    crewWorld(SERVERS);
    const { container } = await mount(panePath(HERE.paneId));
    await closeFromRow(container, LEAD);
    expect(closePane).toHaveBeenCalledTimes(1);
    expect(closePane.mock.calls[0]?.[0]).toBe("w1:p1");
    // SAFETY: the second argument of `closePane` is its `scope?: Scope` (lib/api.ts).
    expect((closePane.mock.calls[0]?.[1] as Scope | undefined)?.host).toBeUndefined();
  });

  it("the row of a machine out of reach offers no Close pane, and the lead's row still does", async () => {
    crewWorld([SERVERS[0]!, { ...SERVERS[1]!, reachable: false, lastSeenAt: 1_000 }]);
    const { container } = await mount(panePath(HERE.paneId));
    const member = await openMenu(container, MEMBER);
    expect(member.getByRole("button", { name: "Open beside" })).toBeInTheDocument();
    await settle();
    expect(member.queryByRole("button", { name: CLOSE })).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open here" })).toBeNull());
    const lead = await openMenu(container, LEAD);
    await waitFor(() => expect(lead.queryByRole("button", { name: CLOSE })).not.toBeNull());
  });
});

// ADR 0201: the sidebar row's menu is the whole pane sheet, drawn from the row menu table (lib/row-menu.ts).
describe("the row's menu is the whole pane menu, with Close last", () => {
  const SETTLED = { ...pane("w1:p5", "w1", "alpha"), lastActiveAt: 100, lastSeenAt: 200 } satisfies AgentView;

  function declaresSeen(paneSeen: number | undefined) {
    const mux: MuxConfig = { name: "reference", capabilities: { closePane: true, renamePane: true, setFocus: true }, unsupportedKeys: [], notes: {} };
    const config: BridgeConfig = { push: false, vapidPublicKey: "", mux };
    if (paneSeen !== undefined) config.paneSeen = paneSeen;
    server.use(http.get("/api/config", () => HttpResponse.json(config)));
    __resetOperatorCommands();
  }

  const namesOf = (sheet: BoundFunctions<typeof queries>): string[] => sheet.getAllByRole("button").map((b: HTMLElement) => b.textContent ?? "").filter((name: string) => name !== "");

  it("leads with Open here and Open beside, then the pane's rows, and ends on Close", async () => {
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, A2);
    await waitFor(() => expect(sheet.queryByRole("button", { name: CLOSE })).not.toBeNull());
    const names = namesOf(sheet);
    expect(names.slice(0, 2)).toEqual(["Open here", "Open beside"]);
    expect(names).toEqual(expect.arrayContaining(["Pin to top", "Rename", CLOSE]));
    expect(names.at(-1)).toBe(CLOSE);
  });

  it("opens from the Menu key on a focused row, which the browser sends as a contextmenu event", async () => {
    const { container } = await mount(panePath(A1.paneId));
    const row = sidebarRow(container, A3)!;
    row.focus();
    fireEvent.contextMenu(row, { clientX: 0, clientY: 0 });
    expect(await screen.findByRole("button", { name: "Open beside" })).toBeInTheDocument();
  });

  it("puts Mark as unseen above Close where the machine announces paneSeen, and never on the pane on screen", async () => {
    declaresSeen(1);
    extraAgents = [SETTLED];
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, SETTLED);
    await waitFor(() => expect(sheet.queryByRole("button", { name: "Mark as unseen" })).not.toBeNull());
    const names = namesOf(sheet);
    expect(names.indexOf("Mark as unseen")).toBeLessThan(names.indexOf(CLOSE));
    expect(names.at(-1)).toBe(CLOSE);
    fireEvent.keyDown(document.body, { key: "Escape" });
  });

  it("offers no Mark as unseen where the machine says nothing about paneSeen (an older bridge)", async () => {
    declaresSeen(undefined);
    extraAgents = [SETTLED];
    const { container } = await mount(panePath(A1.paneId));
    const sheet = await openMenu(container, SETTLED);
    await waitFor(() => expect(sheet.queryByRole("button", { name: CLOSE })).not.toBeNull());
    expect(sheet.queryByRole("button", { name: /Mark as (un)?seen/ })).toBeNull();
  });
});
