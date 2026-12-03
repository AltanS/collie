import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";

import { server } from "@/test/setup";
import { __resetOperatorCommands, loadOperatorCommands } from "@/lib/operator-config";
import { clearStatus, useStatus } from "@/lib/status";
import { resetPollIntent, topologyBursting } from "@/lib/poll-intent";
import { placeTargets } from "@/lib/pane-tree";
import type { AgentView, BridgeConfig, PaneRelationSource } from "@/lib/types";
import { MoveUnderView } from "./move-under-view";
import { sendParent } from "./move-rows";
import { PaneActionsSheet } from "./pane-actions-sheet";

// ADR 0205: the row menu's two entries. "Move under…" swaps the sheet to a picker of the sessions of the same space, as
// Rename swaps it to its field; a tap on a row sends the parent write and closes the sheet. "Move out" is one tap. Both
// stand only where the row's machine says `paneRelation` 2 or more, and never for a row the multiplexer recorded itself.

const configWith = (paneRelation: number | undefined) => {
  const config: BridgeConfig = { push: false, vapidPublicKey: "", order: 1 };
  if (paneRelation !== undefined) config.paneRelation = paneRelation;
  server.use(http.get("/api/config", () => HttpResponse.json(config)));
};

interface ParentBody {
  readonly requestId: string;
  readonly parent: string | null;
}
const bodies: { path: string; body: ParentBody }[] = [];
interface Answer {
  readonly ok: boolean;
  readonly code?: string;
  readonly error?: string;
  readonly receipt?: { readonly requestId: string; readonly outcome: string; readonly stored: string };
}
function answerParents(status = 200, body: Answer = { ok: true, receipt: { requestId: "x", outcome: "set", stored: "under" } }) {
  bodies.length = 0;
  server.use(
    http.post("/api/pane/:id/parent", async ({ request, params }) => {
      // SAFETY: the app's own post, `lib/api.ts` setPaneParent, is the only caller.
      bodies.push({ path: String(params.id), body: (await request.json()) as ParentBody });
      return HttpResponse.json(body, { status });
    }),
  );
}

beforeEach(async () => {
  clearStatus();
  resetPollIntent();
  __resetOperatorCommands();
  configWith(2);
  await loadOperatorCommands();
});
afterEach(() => __resetOperatorCommands());

const pane = (paneId: string, over: Partial<AgentView> = {}): AgentView => ({
  paneId,
  paneLabel: paneId,
  workspaceId: "w1",
  workspaceLabel: "webapp",
  workspaceNumber: 1,
  tabId: "w1:t1",
  tabPosition: Number(paneId.slice(1)),
  agent: "claude",
  status: "idle",
  cwd: "/home/you/webapp",
  focused: false,
  ...over,
});
const under = (parent: string, source: PaneRelationSource): Partial<AgentView> => ({ relation: { parent: { paneId: parent }, source } });

// p1 and p6 are roots. p2 is under p1 (a person put it there), p3 under p2, p4 under p1 (recorded by the multiplexer).
// p5 is a root of another space.
const HERD: AgentView[] = [
  pane("p1"),
  pane("p2", under("p1", "person")),
  pane("p3", under("p2", "tag")),
  pane("p4", under("p1", "mux")),
  pane("p6"),
  pane("p5", { workspaceId: "w2", workspaceLabel: "api" }),
];
const byId = (id: string) => HERD.find((p) => p.paneId === id)!;

function open(id: string, props: Partial<React.ComponentProps<typeof PaneActionsSheet>> = {}) {
  const onClose = vi.fn();
  const onRenamed = vi.fn();
  render(<PaneActionsSheet open onClose={onClose} pane={byId(id)} onRenamed={onRenamed} onClosed={vi.fn()} herd={HERD} parent={{}} {...props} />);
  return { onClose, onRenamed };
}

describe("the table's entries in the sheet", () => {
  it("a root has Move under… and no Move out", () => {
    open("p6");
    expect(screen.getByRole("button", { name: "Move under…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Move out" })).toBeNull();
  });

  it("a child a person or a tag put under its parent has both", () => {
    open("p2");
    expect(screen.getByRole("button", { name: "Move under…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move out" })).toBeInTheDocument();
  });

  it("a child the multiplexer recorded under its parent has neither", () => {
    open("p4");
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move out" })).toBeNull();
  });

  it("an unpaned row has neither", () => {
    render(<PaneActionsSheet open onClose={vi.fn()} pane={{ ...byId("p6"), unpaned: true }} onRenamed={vi.fn()} onClosed={vi.fn()} parent={{}} />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
  });

  it("they sit after the four Move entries and above Close", () => {
    open("p2", { move: { ids: ["p1", "p2", "p6"], axis: "y" } });
    const entries = screen.getAllByRole("button").map((b) => b.textContent);
    const at = (name: string) => entries.indexOf(name);
    expect(at("Move to end")).toBeGreaterThan(-1);
    expect(at("Move under…")).toBeGreaterThan(at("Move to end"));
    expect(at("Move out")).toBeGreaterThan(at("Move under…"));
    expect(at("Close pane")).toBeGreaterThan(at("Move out"));
  });

  it("a machine below 2, an older bridge and a list not in place order have none of it", async () => {
    __resetOperatorCommands();
    configWith(1);
    await loadOperatorCommands();
    const { unmount } = render(<PaneActionsSheet open onClose={vi.fn()} pane={byId("p2")} onRenamed={vi.fn()} onClosed={vi.fn()} herd={HERD} parent={{}} />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move out" })).toBeNull();
    unmount();
    __resetOperatorCommands();
    configWith(undefined);
    await loadOperatorCommands();
    render(<PaneActionsSheet open onClose={vi.fn()} pane={byId("p2")} onRenamed={vi.fn()} onClosed={vi.fn()} herd={HERD} parent={{}} />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
  });

  it("a door that passes no `parent` (the header menu, a list in another order) has none of it", () => {
    render(<PaneActionsSheet open onClose={vi.fn()} pane={byId("p2")} onRenamed={vi.fn()} onClosed={vi.fn()} herd={HERD} />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Move out" })).toBeNull();
  });

  it("a device that may not write has none of it", () => {
    render(<PaneActionsSheet open onClose={vi.fn()} pane={byId("p2")} onRenamed={vi.fn()} onClosed={vi.fn()} herd={HERD} parent={{}} readOnly />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
  });

  it("a session alone in its space has no Move under…, nothing to go under", () => {
    render(<PaneActionsSheet open onClose={vi.fn()} pane={byId("p5")} onRenamed={vi.fn()} onClosed={vi.fn()} herd={HERD} parent={{}} />);
    expect(screen.queryByRole("button", { name: "Move under…" })).toBeNull();
  });
});

describe("the picker view", () => {
  it("lists the sessions of the same space, without the row itself and everything under it", async () => {
    const user = userEvent.setup();
    open("p2");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    expect(screen.getByText("Move under")).toBeInTheDocument();
    const picker = document.querySelector<HTMLElement>("[data-slot=move-under]")!;
    const names = within(picker).getAllByRole("button").map((b) => b.textContent);
    // p2 and p3 (under p2) are gone, and so is p5 (another space). The multiplexer's p4 is a place to go under.
    expect(names).toEqual(["Back", "p1Current", "p4", "p6"]);
  });

  it("shows the row it stands under now as Current, and it is not a choice", async () => {
    const user = userEvent.setup();
    const { onClose } = open("p2");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    const current = screen.getByRole("button", { name: /p1Current$/u });
    expect(current).toBeDisabled();
    expect(current).toHaveTextContent("Current");
    await user.click(current);
    expect(onClose).not.toHaveBeenCalled();
    expect(bodies).toEqual([]);
  });

  it("a tap on a row sends the write with that parent, closes the sheet and catches up the list", async () => {
    answerParents();
    const user = userEvent.setup();
    const { onClose, onRenamed } = open("p6");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    await user.click(screen.getByRole("button", { name: /p4$/u }));
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ path: "p6", body: { requestId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/u), parent: "p4" } });
    await waitFor(() => expect(onRenamed).toHaveBeenCalledOnce());
    expect(topologyBursting()).toBe(true);
  });

  it("Back returns to the entries", async () => {
    const user = userEvent.setup();
    open("p6");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Move under…" })).toBeInTheDocument();
  });

  it("indents each child under its parent as the tree draws them, and every row is 44 px high at least", async () => {
    const user = userEvent.setup();
    open("p6");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    const picker = document.querySelector<HTMLElement>("[data-slot=move-under]")!;
    const rows = within(picker).getAllByRole("button").filter((b) => b.textContent !== "Back");
    // p1, p2 under it, p3 under p2, p4 under p1: the guides of each row are one cell per step of depth.
    expect(rows.map((r) => r.textContent)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(rows.map((r) => r.querySelectorAll("[data-slot=tree-guides] > span").length)).toEqual([0, 1, 2, 1]);
    for (const r of rows) expect(r.className).toContain("min-h-11");
  });
});

describe("Move out", () => {
  it("sends parent null, closes the sheet and catches up the list", async () => {
    answerParents(200, { ok: true, receipt: { requestId: "x", outcome: "cleared", stored: "root" } });
    const user = userEvent.setup();
    const { onClose, onRenamed } = open("p2");
    await user.click(screen.getByRole("button", { name: "Move out" }));
    expect(onClose).toHaveBeenCalledOnce();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual({ path: "p2", body: { requestId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/u), parent: null } });
    await waitFor(() => expect(onRenamed).toHaveBeenCalledOnce());
  });

  it("says a refusal in the bridge's own sentence, which the catalogue does not hold yet", async () => {
    answerParents(409, { ok: false, code: "relation.cycle", error: "That session already stands under this one." });
    const user = userEvent.setup();
    const status = renderHook(() => useStatus());
    const { onRenamed } = open("p6");
    await user.click(screen.getByRole("button", { name: "Move under…" }));
    await user.click(screen.getByRole("button", { name: /p1$/u }));
    await waitFor(() => expect(status.result.current).toMatchObject({ tone: "error" }));
    expect(status.result.current?.text).toBe("That session already stands under this one.");
    expect(onRenamed).not.toHaveBeenCalled();
  });

  it("says the fallback sentence when the refusal carries no words", async () => {
    answerParents(409, { ok: false, code: "relation.self", error: "" });
    const user = userEvent.setup();
    const status = renderHook(() => useStatus());
    open("p2");
    await user.click(screen.getByRole("button", { name: "Move out" }));
    await waitFor(() => expect(status.result.current).toMatchObject({ tone: "error" }));
    expect(status.result.current?.text).toBe("That session couldn't be put there.");
  });
});

describe("placeTargets", () => {
  it("is the space's sessions in the place order with each child under its parent", () => {
    expect(placeTargets(HERD, byId("p6")).map((t) => `${t.guides.length}:${t.pane.paneId}`)).toEqual(["0:p1", "1:p2", "2:p3", "1:p4"]);
  });

  it("leaves out the session and everything under it, and marks only the current parent", () => {
    const targets = placeTargets(HERD, byId("p1"));
    expect(targets.map((t) => t.pane.paneId)).toEqual(["p6"]);
    const mine = placeTargets(HERD, byId("p3"));
    expect(mine.filter((t) => t.current).map((t) => t.pane.paneId)).toEqual(["p2"]);
  });
});

describe("MoveUnderView", () => {
  it("draws the rows it is given and reports a pick", async () => {
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(<MoveUnderView targets={placeTargets(HERD, byId("p6"))} onBack={vi.fn()} onPick={onPick} />);
    await user.click(screen.getByRole("button", { name: /p3$/u }));
    expect(onPick).toHaveBeenCalledWith(byId("p3"));
  });
});

describe("sendParent", () => {
  it("is true when the bridge changed the tree and calls the catch-up", async () => {
    answerParents();
    const onMoved = vi.fn();
    await expect(sendParent("p6", "p1", undefined, onMoved)).resolves.toBe(true);
    expect(onMoved).toHaveBeenCalledOnce();
  });

  it("is false and quiet when the bridge already held exactly that choice: nothing moves, so nothing to wait for", async () => {
    answerParents(200, { ok: true, receipt: { requestId: "x", outcome: "unchanged", stored: "under" } });
    const status = renderHook(() => useStatus());
    const onMoved = vi.fn();
    await expect(sendParent("p6", "p1", undefined, onMoved)).resolves.toBe(false);
    expect(onMoved).not.toHaveBeenCalled();
    expect(status.result.current).toBeNull();
  });

  it("is false and says why when the request itself fails", async () => {
    server.use(http.post("/api/pane/:id/parent", () => HttpResponse.error()));
    const status = renderHook(() => useStatus());
    await expect(sendParent("p6", "p1", undefined)).resolves.toBe(false);
    await waitFor(() => expect(status.result.current).toMatchObject({ tone: "error" }));
  });
});
