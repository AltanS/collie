import { describe, expect, test } from "bun:test";

import { muxOk, type MuxOutcome } from "./mux/types.ts";
import type { MuxClipboardRead, MuxPortList } from "./mux/pane-signals.ts";
import { POKE_WINDOW_MS, READ_TIMEOUT_MS } from "./pane-signals-mux.ts";
import { ALL, pane, rig } from "./pane-signals.rig.ts";
import { BELL_STAMP_MS, CLIPBOARD_KEEP_MS, CLIPBOARD_MAX_BYTES, CLIPBOARD_TOTAL_MAX_BYTES, PANE_PORTS_MAX, PROGRESS_STALE_MS } from "./pane-signals-store.ts";

// The pane signals after the counsel round (ADR 0206, addendum "Counsel round"): a program decides how often it
// signals, so the bridge bounds the work it costs; no read of the multiplexer may hang and no listener may throw
// out of an event; and a fact leaves the row on time, with a poke, not at the next snapshot that happens to run.

const settle = () => new Promise((resolve) => setImmediate(resolve));
const panes = (...ids: string[]) => ({ panes: ids.map((id) => pane(id)), spaces: [], tabs: [] });

describe("flood control", () => {
  test("1000 bells, 1000 changing progress values and 200 copies from one pane in one second: 5 pokes and 1 ledger stamp", async () => {
    const stamps: string[] = [];
    const { send, inner, adapter, changed, advance, store } = rig(ALL, { onBell: (id) => void stamps.push(id) });
    inner.snap = panes("p");
    await adapter.snapshot();
    for (let i = 0; i < 1000; i += 1) {
      send("p", { kind: "bell" });
      send("p", { kind: "progress", state: "set", value: i % 2 === 0 ? 10 : 20 });
      if (i % 5 === 0) send("p", { kind: "clipboard", text: `copy ${String(i)}` });
      advance(1);
    }
    // One at once (t = 0), then one at the end of each 250 ms window: 250, 500, 750 and 1000.
    expect(changed).toEqual(["p", "p", "p", "p", "p"]);
    expect(stamps).toEqual(["p"]);
    // The pane keeps only its newest copy.
    expect(store.facts("p").clipboard?.id).toBe("id-200");
    advance(10 * POKE_WINDOW_MS);
    expect(changed).toHaveLength(5);
  });

  test("a bell stamps the ledger at most once a second per pane; another pane has its own second", async () => {
    const stamps: string[] = [];
    const { send, inner, adapter, advance } = rig(ALL, { onBell: (id) => void stamps.push(id) });
    inner.snap = panes("p", "q");
    await adapter.snapshot();
    send("p", { kind: "bell" });
    send("q", { kind: "bell" });
    advance(BELL_STAMP_MS - 1);
    send("p", { kind: "bell" });
    expect(stamps).toEqual(["p", "q"]);
    advance(1);
    send("p", { kind: "bell" });
    expect(stamps).toEqual(["p", "q", "p"]);
  });

  test("a pane's port list keeps at most 64 rows, the lowest port numbers", async () => {
    const { send, inner, paneOf } = rig();
    inner.snap = panes("p");
    const ports = Array.from({ length: 200 }, (_, i) => ({ port: 10_000 - i, address: "192.168.1.4" }));
    send("p", { kind: "ports", status: "ok", ports });
    const shown = (await paneOf("p"))?.ports ?? [];
    expect(shown).toHaveLength(PANE_PORTS_MAX);
    expect(shown[0]?.port).toBe(10_000 - 199);
    expect(shown.at(-1)?.port).toBe(10_000 - 199 + PANE_PORTS_MAX - 1);
  });

  test("all kept copies together hold at most 8 MiB: the oldest copies go first, and their panes are poked", async () => {
    const { send, inner, adapter, store, changed, advance } = rig();
    const ids = Array.from({ length: 40 }, (_, i) => `p${String(i)}`);
    inner.snap = panes(...ids);
    await adapter.snapshot();
    const full = "a".repeat(CLIPBOARD_MAX_BYTES);
    for (const id of ids) {
      send(id, { kind: "clipboard", text: full });
      advance(1);
    }
    const kept = ids.filter((id) => store.facts(id).clipboard !== undefined);
    expect(kept.length * CLIPBOARD_MAX_BYTES).toBeLessThanOrEqual(CLIPBOARD_TOTAL_MAX_BYTES);
    expect(kept).toEqual(ids.slice(40 - CLIPBOARD_TOTAL_MAX_BYTES / CLIPBOARD_MAX_BYTES));
    // An evicted pane's id answers gone, and the pane was poked again after the copy left.
    expect(store.clipboardText("p0", "id-1")).toEqual({ kind: "gone" });
    advance(POKE_WINDOW_MS);
    expect(changed.filter((id) => id === "p0")).toHaveLength(2);
  });
});

describe("nothing hangs and nothing throws out of an event", () => {
  test("a copy read that throws, rejects or never answers is a failed read, and the pane's next copy is still read", async () => {
    const { inner, store, advance } = rig();
    const asks: number[] = [];
    inner.readClipboard = (_paneId, ref): Promise<MuxOutcome<MuxClipboardRead>> => {
      asks.push(ref);
      if (ref === 1) throw new Error("sync");
      if (ref === 2) return Promise.reject(new Error("async"));
      if (ref === 3) return new Promise(() => undefined);
      return Promise.resolve(muxOk({ text: "read", total: 4 }));
    };
    const ref = (n: number) => inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: n });
    ref(1);
    await settle();
    ref(2);
    await settle();
    ref(3);
    await settle();
    // The hanging read holds the pane's chain only until its deadline; the ref waiting behind it is read then.
    ref(4);
    expect(asks).toEqual([1, 2, 3]);
    advance(READ_TIMEOUT_MS);
    await settle();
    await settle();
    expect(asks).toEqual([1, 2, 3, 4]);
    const mark = store.facts("p").clipboard;
    expect(mark === undefined ? undefined : store.clipboardText("p", mark.id)).toEqual({ kind: "text", text: "read" });
  });

  test("a port read that hangs does not hold another pane's, and the hung pane is read again at the next snapshot", async () => {
    const { inner, adapter, advance } = rig();
    const asks: string[] = [];
    inner.readPorts = (paneId): Promise<MuxOutcome<MuxPortList>> => {
      asks.push(paneId);
      if (paneId === "slow") return new Promise(() => undefined);
      return Promise.resolve(muxOk({ status: "ok" as const, ports: [{ port: 3000, address: "192.168.1.4" }] }));
    };
    inner.snap = panes("slow", "fast");
    await adapter.snapshot();
    await settle();
    expect(asks).toEqual(["slow", "fast"]);
    expect((await adapter.snapshot()).panes.find((p) => p.paneId === "fast")?.ports).toEqual([{ port: 3000 }]);
    // While the slow read runs, a snapshot starts no second read of it.
    expect(asks).toEqual(["slow", "fast"]);
    advance(READ_TIMEOUT_MS);
    await settle();
    await adapter.snapshot();
    await settle();
    expect(asks).toEqual(["slow", "fast", "slow"]);
  });

  test("a seed read never overwrites a list an event set after the read started", async () => {
    const { inner, adapter, send, paneOf } = rig();
    let answer: (list: MuxPortList) => void = () => undefined;
    inner.readPorts = () => new Promise((resolve) => (answer = (list) => resolve(muxOk(list))));
    inner.snap = panes("p");
    await adapter.snapshot();
    send("p", { kind: "ports", status: "ok", ports: [{ port: 4000, address: "192.168.1.4" }] });
    answer({ status: "ok", ports: [{ port: 3000, address: "192.168.1.4" }] });
    await settle();
    expect((await paneOf("p"))?.ports).toEqual([{ port: 4000 }]);
  });

  test("a bell or a notification listener that throws stays inside the store", async () => {
    const { send, inner, adapter } = rig(ALL, {
      onBell: () => {
        throw new Error("ledger");
      },
      onNotification: () => {
        throw new Error("push");
      },
    });
    inner.snap = panes("p");
    await adapter.snapshot();
    expect(() => send("p", { kind: "bell" })).not.toThrow();
    expect(() => send("p", { kind: "notification", title: "t", body: "b" })).not.toThrow();
  });
});

describe("expiry on time, and every drop pokes", () => {
  test("a progress report leaves the row 15 minutes after the newest report with no snapshot, and the pane is poked", () => {
    const { send, store, changed, advance } = rig();
    send("p", { kind: "progress", state: "set", value: 40 });
    expect(changed).toEqual(["p"]);
    advance(PROGRESS_STALE_MS);
    expect(changed).toEqual(["p"]);
    advance(1);
    expect(changed).toEqual(["p", "p"]);
    expect(store.facts("p").paneProgress).toBeUndefined();
  });

  test("a copy leaves the row ten minutes on with no snapshot, and the pane is poked", () => {
    const { send, store, changed, advance } = rig();
    send("p", { kind: "clipboard", text: "x" });
    advance(CLIPBOARD_KEEP_MS + 1);
    expect(changed).toEqual(["p", "p"]);
    expect(store.facts("p").clipboard).toBeUndefined();
  });

  test("ONE timer waits for the next expiry, however many panes hold a fact", () => {
    const { send, pending, advance } = rig();
    for (let i = 0; i < 20; i += 1) {
      send(`p${String(i)}`, { kind: "progress", state: "set", value: i });
      send(`p${String(i)}`, { kind: "clipboard", text: "x" });
    }
    // The second signal of each pane folded into one waiting poke per pane; let those run first.
    advance(POKE_WINDOW_MS);
    expect(pending()).toBe(1);
  });

  test("the watch going down pokes each pane whose progress it dropped", () => {
    const { send, inner, changed, advance } = rig();
    send("p", { kind: "progress", state: "set", value: 40 });
    send("q", { kind: "bell" });
    advance(POKE_WINDOW_MS);
    changed.length = 0;
    inner.options!.onDown("ended");
    expect(changed).toEqual(["p"]);
  });

  test("a failed copy read pokes the pane: its older copy left the row", async () => {
    const { inner, send, changed, advance } = rig();
    inner.readClipboard = () => Promise.reject(new Error("gone"));
    send("p", { kind: "clipboard", text: "old" });
    advance(POKE_WINDOW_MS);
    inner.options!.onPaneSignal!("p", { kind: "clipboard", bytes: 60_000, ref: 3 });
    await settle();
    advance(POKE_WINDOW_MS);
    expect(changed).toEqual(["p", "p", "p"]);
  });
});
