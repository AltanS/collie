import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";

import { AgentList } from "./agent-list";
import { SpaceView } from "./space-view";
import { server } from "@/test/setup";
import { __resetOperatorCommands, loadOperatorCommands } from "@/lib/operator-config";
import { __resetTreeFolds } from "@/lib/tree-fold";
import { fixtureAgents, fixtureTabs, fixtureWorkspaces } from "@/test/handlers";
import type { AgentView, BridgeConfig, PaneRelationSource } from "@/lib/types";

// PUTTING A SESSION UNDER ANOTHER ONE (ADR 0205), as the lists draw it. On a machine that says `paneRelation` 2 or more every
// row of a list is a place a drop can mean (`data-order-row`), a child that a person or a tag put under its parent also has an
// order key and a block of its own (it may be dragged), and a child the multiplexer recorded has no key. Below 2, nothing of it.

const base = fixtureAgents[0]!;
const pane = (paneId: string, tabPosition: number, over: Partial<AgentView> = {}): AgentView => ({
  ...base,
  paneId,
  paneLabel: paneId,
  tabPosition,
  status: "working",
  ...over,
});
const under = (parent: string, source: PaneRelationSource): Partial<AgentView> => ({ relation: { parent: { paneId: parent }, source } });
// A is a root with three children: B (person), M (the multiplexer's record), U (an unpaned terminal). B has a child, G (tag).
// C is another root.
const herd = [
  pane("w1:A", 0),
  pane("w1:B", 1, under("w1:A", "person")),
  pane("w1:G", 2, under("w1:B", "tag")),
  pane("w1:M", 3, under("w1:A", "mux")),
  pane("w1:U", 4, { ...under("w1:A", "mux"), unpaned: true }),
  pane("w1:C", 5),
];

const keyed = () => [...document.querySelectorAll<HTMLElement>("[data-order-key]")].map((el) => el.dataset.orderKey);
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-order-row]")].map((el) => `${el.dataset.orderRow}${el.dataset.orderUnder === undefined ? "" : `<${el.dataset.orderUnder}`}`);
const el = (id: string) => document.querySelector<HTMLElement>(`[data-order-row="${id}"]`)!;
const wrapperOf = (id: string) => el(id).closest<HTMLElement>("[data-slot=tree-row]")!;

async function relation(paneRelation: number | undefined) {
  __resetOperatorCommands();
  const config: BridgeConfig = { push: false, vapidPublicKey: "", order: 1 };
  if (paneRelation !== undefined) config.paneRelation = paneRelation;
  server.use(http.get("/api/config", () => HttpResponse.json(config)));
  await loadOperatorCommands();
}

beforeEach(() => relation(2));
afterEach(() => {
  cleanup();
  __resetTreeFolds();
  __resetOperatorCommands();
});

const list = (over: Partial<React.ComponentProps<typeof AgentList>> = {}) => (
  <AgentList agents={herd} bridge="connected" onOpen={() => {}} order="place" onMove={() => {}} onParent={() => {}} scope={{}} {...over} />
);

describe("the Dashboard list on a machine that takes a person's choice", () => {
  it("every row is a place a drop can mean, and says what it is drawn under", async () => {
    render(list());
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(rows()).toEqual(["w1:A", "w1:B<w1:A", "w1:G<w1:B", "w1:M<w1:A", "w1:U<w1:A", "w1:C"]);
  });

  it("a child a person or a tag put under its parent has an order key; the multiplexer's children have none", async () => {
    render(list());
    await waitFor(() => expect(keyed().length).toBeGreaterThan(2));
    expect(keyed()).toEqual(["w1:A", "w1:B", "w1:G", "w1:C"]);
  });

  it("a keyed child is a block of its own, and its wrapper is also attached to the root's block", async () => {
    render(list());
    await waitFor(() => expect(keyed().length).toBeGreaterThan(2));
    const a = wrapperOf("w1:A").dataset.orderItem!;
    const b = wrapperOf("w1:B").dataset.orderItem!;
    expect(b).toBeTruthy();
    expect(b).not.toBe(a);
    expect(wrapperOf("w1:B").dataset.orderWith).toBe(a);
    // B's child belongs to both blocks, the root's and B's.
    expect(wrapperOf("w1:G").dataset.orderWith).toBe(`${a} ${b}`);
    // The multiplexer's children are parts of the root's block and no block of their own.
    expect(wrapperOf("w1:M").dataset.orderWith).toBe(a);
    expect(wrapperOf("w1:M").dataset.orderItem).toBeUndefined();
  });

  it("an older machine keeps the list as it was: no row says it is a drop, no child has a key", async () => {
    await relation(1);
    render(list());
    await waitFor(() => expect(keyed().length).toBeGreaterThan(0));
    expect(rows()).toEqual([]);
    expect(keyed()).toEqual(["w1:A", "w1:C"]);
    // The tree rows in draw order: A, then B, G, M and U. B and G are attached to A's block and have none of their own.
    const [a, b, g] = [...document.querySelectorAll<HTMLElement>("[data-slot=tree-row]")];
    expect(b!.dataset.orderItem).toBeUndefined();
    expect(b!.dataset.orderWith).toBe(a!.dataset.orderItem);
    expect(g!.dataset.orderWith).toBe(a!.dataset.orderItem);
  });

  it("a device that may not write, a list in another order and a search keep it as it was", async () => {
    const { rerender } = render(list({ onParent: undefined, onMove: undefined }));
    await relation(2);
    rerender(list({ onParent: undefined, onMove: undefined }));
    expect(rows()).toEqual([]);
    expect(keyed()).toEqual([]);
    rerender(list({ order: "activity" }));
    expect(rows()).toEqual([]);
  });
});

describe("a space's own view on a machine that takes a person's choice", () => {
  const view = (over: Partial<React.ComponentProps<typeof SpaceView>> = {}) => (
    <SpaceView
      workspace={fixtureWorkspaces[0]!}
      tabs={fixtureTabs}
      agents={herd}
      shellPanes={[]}
      selectedTab={null}
      onOpen={() => {}}
      onMove={() => {}}
      onParent={() => {}}
      scope={{}}
      {...over}
    />
  );

  it("the same rule: every row a place, the person's and the tag's children keyed, the multiplexer's not", async () => {
    render(view());
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(rows()).toEqual(["w1:A", "w1:B<w1:A", "w1:G<w1:B", "w1:M<w1:A", "w1:U<w1:A", "w1:C"]);
    expect(keyed()).toEqual(["w1:A", "w1:B", "w1:G", "w1:C"]);
  });

  it("on an older machine it is the view it was", async () => {
    await relation(undefined);
    render(view());
    await waitFor(() => expect(keyed().length).toBeGreaterThan(0));
    expect(rows()).toEqual([]);
    expect(keyed()).toEqual(["w1:A", "w1:C"]);
  });
});

describe("each row asks its own machine", () => {
  it("a member that says 1 keeps its rows as they were while the front machine's rows take a drop", async () => {
    server.use(
      http.get("/api/config", ({ request }) => {
        const host = new URL(request.url).searchParams.get("host");
        const config: BridgeConfig = { push: false, vapidPublicKey: "", order: 1, paneRelation: host === "member" ? 1 : 2 };
        return HttpResponse.json(config);
      }),
    );
    __resetOperatorCommands();
    await loadOperatorCommands();
    const there = { host: "member", workspaceId: "w9", workspaceLabel: "there", workspaceNumber: 9, tabId: "w9:t1" } as const;
    const mixed = [
      pane("w1:A", 0),
      pane("w1:B", 1, under("w1:A", "person")),
      pane("w9:X", 0, there),
      pane("w9:Y", 1, { ...there, ...under("w9:X", "person") }),
    ];
    render(list({ agents: mixed }));
    await waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(rows()).toEqual(["w1:A", "w1:B<w1:A"]);
    expect(keyed()).toContain("w1:B");
    expect(keyed()).not.toContain("w9:Y");
  });
});
