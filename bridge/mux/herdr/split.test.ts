import { describe, expect, test } from "bun:test";

import { HerdrMux } from "./adapter.ts";
import { FakeHerdr } from "./fixture.ts";

// THE SPLIT ON HERDR, WHAT HERDR DOES NOT REFUSE ITSELF (M110 round 2), on the real adapter over the fake.
// Probed on a scratch herdr 0.9.5 over its socket with no client attached: `pane.split` in a zoomed tab
// unzooms it (the person's view moves), it never refuses a small pane (a 1 column pane gave a 0 column one),
// and a verb a server does not know answers `invalid_request` "unknown variant `<verb>`". The fake follows the
// probe (fixture.ts, `splitPane`), so each case below would split without the adapter's own check.

async function seeded(): Promise<{ fake: FakeHerdr; mux: HerdrMux; anchor: string; other: string; tab: string }> {
  const fake = new FakeHerdr();
  const mux = new HerdrMux(fake, () => []);
  const panes = (await mux.snapshot()).panes;
  const first = panes[0];
  const second = panes.find((pane) => pane.tabId === first?.tabId && pane.paneId !== first?.paneId);
  if (first === undefined || second === undefined) throw new Error("the fake seeds two panes in its first tab");
  return { fake, mux, anchor: first.paneId, other: second.paneId, tab: first.tabId };
}

async function paneCount(mux: HerdrMux): Promise<number> {
  return (await mux.snapshot()).panes.length;
}

describe("herdr: a split that would move the person's view is refused", () => {
  test("a zoomed tab is refused, the tab stays zoomed, and no pane is made", async () => {
    const { fake, mux, anchor, tab } = await seeded();
    fake.zoomTab(anchor);
    const before = await paneCount(mux);
    const made = await mux.splitPane({ paneId: anchor, direction: "right" });
    expect(made).toEqual({ ok: false, reason: "refused", detail: "the tab is zoomed on one pane" });
    expect(fake.tabZoomed(tab)).toBe(true);
    expect(await paneCount(mux)).toBe(before);
  });

  test("a split of another pane of a zoomed tab is refused too", async () => {
    const { fake, mux, anchor, other } = await seeded();
    fake.zoomTab(anchor);
    const made = await mux.splitPane({ paneId: other, direction: "down" });
    expect(made).toMatchObject({ ok: false, reason: "refused" });
  });

  test("the control: the fake's split unzooms a zoomed tab, as herdr 0.9.5 does", async () => {
    const { fake, anchor, tab } = await seeded();
    fake.zoomTab(anchor);
    await fake.splitPane(anchor, "right");
    expect(fake.tabZoomed(tab)).toBe(false);
  });

  test("a tab that is not zoomed is split", async () => {
    const { mux, anchor, tab } = await seeded();
    const made = await mux.splitPane({ paneId: anchor, direction: "right" });
    expect(made.ok).toBe(true);
    if (made.ok) expect(made.value.tabId).toBe(tab);
  });
});

describe("herdr: a pane too small to split is refused, not made 0 cells wide", () => {
  test("a pane 1 column wide is refused for right and still split down", async () => {
    const { fake, mux, anchor } = await seeded();
    fake.setPaneSize(anchor, 1, 40);
    expect(await mux.splitPane({ paneId: anchor, direction: "right" })).toEqual({ ok: false, reason: "refused", detail: "the pane is too small to split" });
    expect((await mux.splitPane({ paneId: anchor, direction: "down" })).ok).toBe(true);
  });

  test("a pane 1 row high is refused for down", async () => {
    const { fake, mux, anchor } = await seeded();
    fake.setPaneSize(anchor, 120, 1);
    expect(await mux.splitPane({ paneId: anchor, direction: "down" })).toMatchObject({ ok: false, reason: "refused" });
  });

  test("two cells are enough: each half keeps one", async () => {
    const { fake, mux, anchor } = await seeded();
    fake.setPaneSize(anchor, 2, 40);
    expect((await mux.splitPane({ paneId: anchor, direction: "right" })).ok).toBe(true);
  });

  test("a pane 20 columns wide splits, 10 and 10", async () => {
    const { fake, mux, anchor } = await seeded();
    fake.setPaneSize(anchor, 20, 40);
    const made = await mux.splitPane({ paneId: anchor, direction: "right" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const layout = await fake.paneLayout(anchor);
    expect(layout.panes.filter((pane) => pane.paneId === anchor || pane.paneId === made.value.paneId).map((pane) => pane.width)).toEqual([10, 10]);
  });
});

describe("herdr: a gone anchor and a Herdr that predates the verbs", () => {
  test("a gone anchor is gone at the layout read, and nothing is split", async () => {
    const { mux } = await seeded();
    const made = await mux.splitPane({ paneId: "w9:p99", direction: "right" });
    expect(made).toMatchObject({ ok: false, reason: "gone" });
  });

  test("an unknown pane.split is unsupported, never unreachable, and the adapter stops dialing it", async () => {
    const { fake, mux, anchor } = await seeded();
    fake.unknownVerbs.add("pane.split");
    expect(await mux.splitPane({ paneId: anchor, direction: "right" })).toMatchObject({ ok: false, reason: "unsupported", capability: "splitPane" });
    // Learned once: a later call answers at once, and a layout read that would fail is never made.
    fake.unknownVerbs.clear();
    fake.unknownVerbs.add("pane.layout");
    expect(await mux.splitPane({ paneId: anchor, direction: "right" })).toMatchObject({ ok: false, reason: "unsupported" });
  });

  test("an unknown pane.layout is unsupported too", async () => {
    const { fake, mux, anchor } = await seeded();
    const before = await paneCount(mux);
    fake.unknownVerbs.add("pane.layout");
    expect(await mux.splitPane({ paneId: anchor, direction: "down" })).toMatchObject({ ok: false, reason: "unsupported", capability: "splitPane" });
    expect(await paneCount(mux)).toBe(before);
  });
});
