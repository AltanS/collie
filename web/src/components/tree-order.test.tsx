import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { AgentList } from "./agent-list";
import { SpaceView } from "./space-view";
import { __resetTreeFolds } from "@/lib/tree-fold";
import { fixtureAgents, fixtureTabs, fixtureWorkspaces } from "@/test/handlers";
import type { AgentView } from "@/lib/types";

// NESTING AND THE ORDER (ADR 0202 with 0204). The bridge order of one tab is [A, C, B] and B is a child of A, so
// the rows draw [A, B, C]. The drag reads the rows on screen: a nested child must carry no order key, so the
// drop's gaps count the roots only and a drop names a root, the one thing the bridge's order and the drawing
// agree on. Before, B carried a key: "C dropped between A and B" sent "C before B", which changed nothing.

const base = fixtureAgents[0]!;
const pane = (paneId: string, tabPosition: number, over: Partial<AgentView> = {}): AgentView => ({
  ...base,
  paneId,
  paneLabel: paneId,
  tabPosition,
  status: "working",
  ...over,
});
const bridge = [pane("w1:A", 0), pane("w1:C", 1), pane("w1:B", 2, { relation: { parent: { paneId: "w1:A" }, source: "tag" } })];

const keyed = () => [...document.querySelectorAll<HTMLElement>("[data-order-key]")].map((el) => el.dataset.orderKey);
const nestedRows = () => document.querySelectorAll("[data-slot=tree-row][data-nested]").length;

afterEach(() => {
  cleanup();
  __resetTreeFolds();
});

describe("a nested child takes no drop of its own", () => {
  it("in a space's view: the roots carry the order keys, in the order they draw", () => {
    render(
      <SpaceView
        workspace={fixtureWorkspaces[0]!}
        tabs={fixtureTabs}
        agents={bridge}
        shellPanes={[]}
        selectedTab={null}
        onOpen={() => {}}
        onMove={() => {}}
        scope={{}}
      />,
    );
    expect(keyed()).toEqual(["w1:A", "w1:C"]);
    expect(nestedRows()).toBe(1);
  });

  it("in the Dashboard list in place order", () => {
    render(<AgentList agents={bridge} bridge="connected" onOpen={() => {}} order="place" onMove={() => {}} scope={{}} />);
    expect(keyed()).toEqual(["w1:A", "w1:C"]);
    expect(nestedRows()).toBe(1);
  });
});
