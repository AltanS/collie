import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";

import type { SessionSummary } from "@/lib/types";
import { SessionSwitcher } from "./session-switcher";

const primary: SessionSummary = {
  name: "default",
  isPrimary: true,
  reachable: true,
  agents: 2,
  working: 1,
  blocked: 1,
};
const demo: SessionSummary = {
  name: "collie-demo",
  isPrimary: false,
  reachable: true,
  agents: 1,
  working: 1,
  blocked: 0,
};
const downSession: SessionSummary = {
  name: "crashed",
  isPrimary: false,
  reachable: false,
  agents: 0,
  working: 0,
  blocked: 0,
};

function renderSwitcher(
  sessions: SessionSummary[],
  current: string | undefined,
  initialPath = "/",
  viewAll = false,
  host?: string,
) {
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <SessionSwitcher
            sessions={sessions}
            scope={{ host, session: current }}
            viewAll={viewAll}
          />
        ),
      },
    ],
    { initialEntries: [initialPath] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const location = (router: ReturnType<typeof renderSwitcher>) =>
  router.state.location.pathname + router.state.location.search;

describe("SessionSwitcher — trigger visibility", () => {
  it("renders nothing on a single reachable primary session (backward compatible)", () => {
    renderSwitcher([primary], undefined);
    expect(screen.queryByRole("button", { name: /switch group/i })).not.toBeInTheDocument();
  });

  it("shows the trigger when there is more than one reachable session", () => {
    renderSwitcher([primary, demo], undefined);
    expect(screen.getByRole("button", { name: /switch group/i })).toBeInTheDocument();
  });

  it("shows the trigger when the current session is non-primary, even with one reachable", () => {
    // Only the named session is reachable, but you're on it — you must be able to get back to primary.
    renderSwitcher([{ ...primary, reachable: false }, demo], "collie-demo");
    expect(screen.getByRole("button", { name: /switch group/i })).toBeInTheDocument();
  });
});

describe("SessionSwitcher — sheet + selection", () => {
  it("lists every session, marking the primary and the unreachable one", async () => {
    const user = userEvent.setup();
    renderSwitcher([primary, demo, downSession], undefined);
    await user.click(screen.getByRole("button", { name: /switch group/i }));

    const sheet = within(screen.getByRole("dialog"));
    expect(sheet.getByRole("button", { name: /default/ })).toBeInTheDocument();
    expect(sheet.getByRole("button", { name: /collie-demo/ })).toBeInTheDocument();
    // The crashed session is greyed out and non-clickable.
    expect(sheet.getByRole("button", { name: /crashed/ })).toBeDisabled();
  });

  it("navigates to a named session with ?s= on select", async () => {
    const user = userEvent.setup();
    const router = renderSwitcher([primary, demo], undefined);
    await user.click(screen.getByRole("button", { name: /switch group/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /collie-demo/ }));

    await waitFor(() => expect(location(router)).toBe("/?s=collie-demo"));
  });

  it("navigates back to the primary (no ?s=) when selecting it from a named session", async () => {
    const user = userEvent.setup();
    const router = renderSwitcher([primary, demo], "collie-demo", "/?s=collie-demo");
    await user.click(screen.getByRole("button", { name: /switch group/i }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /default/ }));

    await waitFor(() => expect(location(router)).toBe("/"));
  });
});

// ── "All groups" ───────────────────────────────────────────────────────────
//
// The one row here that does not pick a session. It asks for all of them at once, which is a
// different QUESTION from the rows below it rather than a different answer to theirs — hence its
// position above them, and hence the tests below being about the URL rather than about the list.
describe("SessionSwitcher — the widened view", () => {
  const open = async (name: RegExp) => {
    await userEvent.click(screen.getByRole("button", { name }));
  };

  it("leads the sheet, and is not one of the sessions", async () => {
    renderSwitcher([primary, demo], undefined);
    await open(/switch group/i);
    const rows = within(screen.getByRole("list")).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("All groups");
    // Putting it among the rows would make it look like a session called that.
    expect(rows.slice(1).map((r) => r.textContent)).not.toContain("All groups");
  });

  it("navigates with `?all=1` and DROPS `?s=`", async () => {
    // The address stays "this machine, its primary session" — which is what `bridge`, the spaces
    // list and every write with no row of its own go on using. Carrying `?s=` too would name a
    // session the list no longer restricts itself to: the same url would contradict itself.
    const router = renderSwitcher([primary, demo], "collie-demo", "/?s=collie-demo");
    await open(/switch group/i);
    await userEvent.click(screen.getByRole("button", { name: /all groups/i }));
    expect(location(router)).toBe("/?all=1");
  });

  it("keeps the host it was on", async () => {
    // Widening is a statement about one machine. It may never also move you to another.
    const router = renderSwitcher([primary, demo], undefined, "/?h=attic", false, "attic");
    await open(/switch group/i);
    await userEvent.click(screen.getByRole("button", { name: /all groups/i }));
    expect(location(router)).toBe("/?h=attic&all=1");
  });

  it("says it is widened on the trigger, and marks no session as current", async () => {
    renderSwitcher([primary, demo], undefined, "/?all=1", true);
    expect(screen.getByRole("button", { name: /showing every group/i })).toHaveTextContent(
      "All groups",
    );
    await open(/showing every group/i);
    const rows = within(screen.getByRole("list")).getAllByRole("button");
    expect(rows[0]).toHaveAttribute("aria-current", "true");
    // No session row claims to be the one you are on — you are on all of them.
    expect(rows.slice(1).filter((r) => r.getAttribute("aria-current") === "true")).toHaveLength(0);
  });

  it("still offers a way back to a single session", async () => {
    const router = renderSwitcher([primary, demo], undefined, "/?all=1", true);
    await open(/showing every group/i);
    await userEvent.click(screen.getByRole("button", { name: /collie-demo/i }));
    expect(location(router)).toBe("/?s=collie-demo");
  });

  // The trigger's own hide rule has to learn about this state, or a widened view on a bridge that
  // reports one session would hide the only control that can un-widen it.
  it("shows the trigger while widened even with a single session", () => {
    renderSwitcher([primary], undefined, "/?all=1", true);
    expect(screen.getByRole("button", { name: /showing every group/i })).toBeInTheDocument();
  });
});

// ── Operator labels (spaces.toml) ──────────────────────────────────────────
//
// A label is display-only: the sheet and the trigger print it, the row still navigates by the
// registry name, and the name stays visible under the label.
describe("SessionSwitcher — operator labels", () => {
  const labelled: SessionSummary = { ...demo, label: "УТ ОП" };

  it("prints the label in place of the name, keeps the name beneath it, and still selects by name", async () => {
    const user = userEvent.setup();
    const router = renderSwitcher([primary, labelled], undefined);
    await user.click(screen.getByRole("button", { name: /switch group/i }));

    const row = within(screen.getByRole("dialog")).getByRole("button", { name: /УТ ОП/ });
    expect(row).toHaveTextContent("collie-demo");
    await user.click(row);
    await waitFor(() => expect(location(router)).toBe("/?s=collie-demo"));
  });

  it("names the current session by its label on the trigger", () => {
    renderSwitcher([primary, labelled], "collie-demo", "/?s=collie-demo");
    const trigger = screen.getByRole("button", { name: "Group: УТ ОП. Switch group" });
    expect(trigger).toHaveTextContent("УТ ОП");
  });

  it("a row without a label shows its name once, as before", async () => {
    const user = userEvent.setup();
    renderSwitcher([primary, labelled], undefined);
    await user.click(screen.getByRole("button", { name: /switch group/i }));
    const row = within(screen.getByRole("dialog")).getByRole("button", { name: /default/ });
    expect(within(row).getAllByText("default")).toHaveLength(1);
  });

  it("an empty label falls back to the name", async () => {
    const user = userEvent.setup();
    renderSwitcher([primary, { ...demo, label: "" }], undefined);
    await user.click(screen.getByRole("button", { name: /switch group/i }));
    const row = within(screen.getByRole("dialog")).getByRole("button", { name: /collie-demo/ });
    expect(within(row).getAllByText("collie-demo")).toHaveLength(1);
  });
});

// ADR 0202: a hold on a group row opens its Move entries, where the machine takes `POST /api/order` and the device
// may write. The row's tap still picks the group.
describe("SessionSwitcher: moving a group", () => {
  const moves: unknown[] = [];
  beforeEach(async () => {
    const { server } = await import("@/test/setup");
    const { http, HttpResponse } = await import("msw");
    const { __resetOperatorCommands, loadOperatorCommands } = await import("@/lib/operator-config");
    __resetOperatorCommands();
    moves.length = 0;
    server.use(
      http.get("/api/config", () => HttpResponse.json({ push: false, vapidPublicKey: "", order: 1 })),
      http.post("/api/order", async ({ request }) => {
        moves.push(await request.json());
        return HttpResponse.json({ ok: true, receipt: { requestId: "x", outcome: "moved", via: "collie", order: [] } });
      }),
    );
    await loadOperatorCommands();
  });

  function renderMovable(canWrite: boolean, onMoved = vi.fn()) {
    const router = createMemoryRouter(
      [{ path: "/", element: <SessionSwitcher sessions={[primary, demo, downSession]} scope={{}} viewAll={false} canWrite={canWrite} onMoved={onMoved} /> }],
      { initialEntries: ["/"] },
    );
    render(<RouterProvider router={router} />);
  }

  it("a right click on a row opens its Move entries, and Move up sends the group's move", async () => {
    const user = userEvent.setup();
    const onMoved = vi.fn();
    renderMovable(true, onMoved);
    await user.click(screen.getByRole("button", { name: /default/ }));
    const row = screen.getByText("collie-demo").closest("li");
    if (row === null) throw new Error("no row");
    await user.pointer({ keys: "[MouseRight]", target: row });
    await user.click(await screen.findByRole("button", { name: "Move up" }));
    await waitFor(() => expect(onMoved).toHaveBeenCalledOnce());
    expect(moves).toEqual([{ requestId: expect.any(String), level: "group", id: "collie-demo", before: "default" }]);
  });

  it("a device that may not write gets no hold and no drag on a row", async () => {
    const user = userEvent.setup();
    renderMovable(false);
    await user.click(screen.getByRole("button", { name: /default/ }));
    const row = screen.getByText("collie-demo").closest("li");
    expect(row).not.toHaveAttribute("data-order-key");
  });
});
