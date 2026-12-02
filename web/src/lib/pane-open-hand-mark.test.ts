import { http, HttpResponse } from "msw";

import { FakeIDBFactory, uninstallFakeIndexedDB } from "@/test/fake-indexeddb";
import { fixtureSnapshot } from "@/test/handlers";
import { server } from "@/test/setup";

// Opening a pane is looking at it (ADR 0003). A read with the seen header clears only an unseen mark the pane got
// by itself; a mark a person set by hand (`manualUnseen`) stays until a write (ADR 0201). So the open of such a
// pane marks it seen through the route, once per open, and a poll of the open pane does not.

beforeEach(() => {
  vi.resetModules();
  new FakeIDBFactory().install();
});

afterEach(() => {
  vi.restoreAllMocks();
  uninstallFakeIndexedDB();
});

const open = (paneId: string) => new Request(`http://localhost/pane/${encodeURIComponent(paneId)}`);

/** The snapshot with `w1:p1` marked unseen by hand (or not), and a log of the seen route's calls. */
function serve(manualUnseen: boolean): { paneId: string; seen: boolean }[] {
  const calls: { paneId: string; seen: boolean }[] = [];
  const agents = fixtureSnapshot.agents.map((a) => (a.paneId === "w1:p1" && manualUnseen ? { ...a, status: "done" as const, lastActiveAt: 20, lastSeenAt: 19, manualUnseen: true as const } : a));
  server.use(
    http.get("/api/snapshot", () => HttpResponse.json({ ...fixtureSnapshot, agents })),
    http.post(/\/api\/pane\/([^/]+)\/seen$/, async ({ request, params }) => {
      // SAFETY: the app sends `{ seen, requestId }` on this route (api.ts setPaneSeen).
      const body = (await request.json()) as { seen: boolean };
      calls.push({ paneId: decodeURIComponent(String(params[0])), seen: body.seen });
      return HttpResponse.json({ ok: true, seen: body.seen, changed: true });
    }),
  );
  return calls;
}

describe("the open of a pane a person marked unseen", () => {
  it("marks it seen through the route once; a poll of the open pane does not again", async () => {
    const calls = serve(true);
    const { paneLoader, rootLoader } = await import("./loaders");
    await rootLoader();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    await vi.waitFor(() => expect(calls).toEqual([{ paneId: "w1:p1", seen: true }]));
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(1);
  });

  it("calls nothing for a pane with no hand-set mark", async () => {
    const calls = serve(false);
    const { paneLoader, rootLoader } = await import("./loaders");
    await rootLoader();
    await paneLoader({ params: { paneId: "w1:p1" }, request: open("w1:p1") });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toEqual([]);
  });
});
