// The other callers on a pane whose agent died (2026-12-04 review): a send held for the agent's generation
// and released after the agent died never takes the blind road's shell send. The generation check ends it
// first, while the pane's foreground is a proven shell on a live read. The rig is `protocol.rig.ts`.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { HoldStore } from "./holds.ts";
import { dir, LIVE_ROW, rig, useScratchDir, type Rig } from "./protocol.rig.ts";

useScratchDir();

const FREE = { revision: 1, turn: "idle", modal: "none", composer: "empty" } as const;

/** A Claude pane in a turn whose version Collie cannot trust with it: a send is held. The foreground is a live shell. */
function heldPane(generation: () => string | null): Rig & { holds: HoldStore } {
  const clock = { now: 1_000_000 };
  const holds = new HoldStore(join(dir, "held"), () => clock.now);
  const r = rig({ version: "no version here", holds, clock, generation, paneForeground: () => "shell", foregroundLive: true });
  r.pane.over = [LIVE_ROW];
  return { ...r, holds };
}

describe("a held send whose agent died", () => {
  test("the poll finds the pane a shell now: refused pane_gone, nothing typed, no foreground", async () => {
    let generation: string | null = "claude:-";
    const r = heldPane(() => generation);
    const held = await r.send("then give it a title", { id: "dead-held-01" });
    expect(held.receipt?.outcome).toBe("held");
    // The agent dies: the pane is a shell again, its turn row gone.
    generation = "shell:-";
    r.pane.over = [];
    expect(await Promise.all(r.protocol.tickHolds("main", () => FREE))).toEqual([]);
    const receipt = r.deps.store.get("dead-held-01")?.receipt;
    expect(receipt).toMatchObject({ outcome: "refused", reason: "pane_gone", keys: [] });
    expect(receipt?.foreground).toBeUndefined();
    expect(r.pane.calls).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });

  test("the agent dies between the poll and the release's own read: refused pane_gone at S0, nothing typed", async () => {
    let generation: string | null = "claude:-";
    const r = heldPane(() => generation);
    await r.send("then give it a title", { id: "dead-held-02" });
    r.pane.over = [];
    // Two free polls release it; the release's first read is where the pane turns shell.
    expect(await Promise.all(r.protocol.tickHolds("main", () => FREE))).toEqual([]);
    r.pane.beforeRead = () => {
      generation = "shell:-";
    };
    const [released] = await Promise.all(r.protocol.tickHolds("main", () => FREE));
    expect(released?.receipt).toMatchObject({ requestId: "dead-held-02", outcome: "refused", reason: "pane_gone", keys: [] });
    expect(released?.receipt?.foreground).toBeUndefined();
    expect(r.pane.calls).toEqual([]);
    expect(r.pane.keysSeen).toEqual([]);
  });
});
