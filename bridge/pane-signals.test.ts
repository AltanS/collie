import { describe, expect, test } from "bun:test";

import { withPaneSignals } from "./pane-signals-mux.ts";
import { ALL, pane, rig, SignalAdapter } from "./pane-signals.rig.ts";
import { PaneSignalStore } from "./pane-signals-store.ts";

// The pane signals' store and the wrapper that feeds it (ADR 0206). One fake adapter, one fake clock; each
// rule is driven by signals handed to the watch the wrapper built.

describe("the wrapper", () => {
  test("an adapter that declares no signal is returned as it is", () => {
    const inner = new SignalAdapter([]);
    const store = new PaneSignalStore({ now: () => 0, kinds: [] });
    expect(withPaneSignals(inner, store)).toBe(inner);
  });

  test("the watch it opens has onPaneSignal, and the caller's onDown still runs once", () => {
    const { inner, downs } = rig();
    expect(inner.options?.onPaneSignal).toBeDefined();
    inner.options!.onDown("gone");
    expect(downs).toEqual(["gone"]);
  });

  test("a caller's own onPaneSignal still receives every signal", () => {
    const inner = new SignalAdapter(ALL);
    const store = new PaneSignalStore({ now: () => 0, kinds: ALL });
    const seen: string[] = [];
    withPaneSignals(inner, store).watch({
      panes: [],
      onUp: () => undefined,
      onDown: () => undefined,
      onTopologyChange: () => undefined,
      onPaneChange: () => undefined,
      onPaneSignal: (_id, signal) => void seen.push(signal.kind),
    });
    inner.options!.onPaneSignal!("p", { kind: "bell" });
    expect(seen).toEqual(["bell"]);
  });

  test("a signal of a kind the adapter did not declare is dropped", () => {
    const { send, store } = rig(["bell"]);
    send("p", { kind: "progress", state: "set", value: 10 });
    expect(store.facts("p")).toEqual({});
  });

  test("a pane with no facts is the adapter's own object", async () => {
    const { inner, adapter } = rig();
    const only = pane("p");
    inner.snap = { panes: [only], spaces: [], tabs: [] };
    expect((await adapter.snapshot()).panes[0]).toBe(only);
  });
});
