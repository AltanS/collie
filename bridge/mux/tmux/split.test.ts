import { describe, expect, test } from "bun:test";

import { TmuxMux } from "./adapter.ts";
import { FakeTmux } from "./fixture.ts";

// THE SPLIT AND A ZOOMED WINDOW (M110 round 2), on the real adapter over the fake. Probed on tmux 3.7c with a
// scratch server and no client attached: a plain `split-window -d` unzooms a zoomed window, `-d -Z` keeps it
// zoomed on the pane it showed, and `-Z` on a window that was not zoomed zooms it. So the adapter reads the
// window's `window_zoomed_flag` on the anchor and passes `-Z` only when it is set. Conformance has no zoom in
// its world, so this is pinned here; the fake's split follows the probe (fixture.ts, `splitWindow`).

/** The seeded world's first window, `@2`, holds `%3` and `%4`; the second session's window holds `%7`. */
const ANCHOR = "%3";
const OTHER = "%4";
const WINDOW = "@2";

function splits(fake: FakeTmux): (readonly string[])[] {
  return fake.invocations().filter((group) => group.at(0) === "split-window");
}

describe("tmux: a split never moves what the person sees in a zoomed window", () => {
  test("a zoomed window stays zoomed, on the pane it showed, and the split carries -Z", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.zoomWindow(ANCHOR);
    const made = await adapter.splitPane({ paneId: ANCHOR, direction: "right" });
    expect(made.ok).toBe(true);
    expect(fake.windowZoomed(WINDOW)).toBe(true);
    expect(splits(fake)).toHaveLength(1);
    expect(splits(fake)[0]).toContain("-Z");
    expect(splits(fake)[0]).toContain("-d");
    const anchor = (await adapter.snapshot()).panes.find((pane) => pane.paneId === ANCHOR);
    expect(anchor?.focused).toBe(true);
  });

  test("a split of another pane of a zoomed window keeps the window zoomed too", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    fake.zoomWindow(ANCHOR);
    const made = await adapter.splitPane({ paneId: OTHER, direction: "down" });
    expect(made.ok).toBe(true);
    expect(fake.windowZoomed(WINDOW)).toBe(true);
    expect(splits(fake)[0]).toContain("-Z");
  });

  test("a window that is not zoomed is split without -Z, so it is not zoomed by the split", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const made = await adapter.splitPane({ paneId: ANCHOR, direction: "right" });
    expect(made.ok).toBe(true);
    expect(fake.windowZoomed(WINDOW)).toBe(false);
    expect(splits(fake)[0]).not.toContain("-Z");
    expect(splits(fake)[0]).toEqual(["split-window", "-d", "-h", "-t", ANCHOR, "-P", "-F", expect.any(String)]);
  });

  test("the control: the fake's plain split unzooms a zoomed window, as tmux 3.7c does", async () => {
    const fake = new FakeTmux();
    fake.zoomWindow(ANCHOR);
    await fake.run(["split-window", "-d", "-h", "-t", ANCHOR, "-P", "-F", "#{pane_id}"]);
    expect(fake.windowZoomed(WINDOW)).toBe(false);
  });

  test("a gone anchor answers gone at the zoom read, and no split runs", async () => {
    const fake = new FakeTmux();
    const adapter = new TmuxMux(fake);
    const made = await adapter.splitPane({ paneId: "%99", direction: "right" });
    expect(made).toMatchObject({ ok: false, reason: "gone" });
    expect(splits(fake)).toEqual([]);
  });
});
