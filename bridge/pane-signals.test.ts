import { describe, expect, test } from "bun:test";

import { withPaneSignals } from "./pane-signals-mux.ts";
import { ALL, pane, rig, SignalAdapter } from "./pane-signals.rig.ts";
import { PaneSignalStore } from "./pane-signals-store.ts";
import { StateEngine } from "./state-engine.ts";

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

describe("progress", () => {
  test("a report rides on the pane with its state and a whole percent, and a new one replaces it", async () => {
    const { send, paneOf, inner, changed } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "set", value: 40 });
    send("p", { kind: "progress", state: "indeterminate" });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "indeterminate" });
    send("p", { kind: "progress", state: "pause", value: 55 });
    send("p", { kind: "progress", state: "error" });
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "error" });
    // Each change poked the pane; a repeat of the same report does not.
    send("p", { kind: "progress", state: "error" });
    expect(changed).toEqual(["p", "p", "p", "p"]);
  });

  test("remove clears it", async () => {
    const { send, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    send("p", { kind: "progress", state: "remove" });
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("15 minutes with no new report clear it; a report just before renews it", async () => {
    const { send, paneOf, inner, advance } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    advance(14 * 60_000);
    send("p", { kind: "progress", state: "set", value: 40 });
    advance(14 * 60_000);
    expect((await paneOf("p"))?.paneProgress).toEqual({ state: "set", value: 40 });
    advance(60_001);
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("the watch going down clears it, because a remove may have been missed", async () => {
    const { send, paneOf, inner } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    inner.options!.onDown("stream ended");
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("a pane that goes takes its report with it, and a new pane of the same id starts with none", async () => {
    const { send, paneOf, inner, adapter } = rig();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    send("p", { kind: "progress", state: "set", value: 40 });
    inner.snap = { panes: [], spaces: [], tabs: [] };
    await adapter.snapshot();
    inner.snap = { panes: [pane("p")], spaces: [], tabs: [] };
    expect((await paneOf("p"))?.paneProgress).toBeUndefined();
  });

  test("the engine carries it onto the pane's row", async () => {
    const { send, inner, adapter } = rig();
    inner.snap = { panes: [pane("p")], spaces: [{ spaceId: "s", number: 1, label: "s", focused: false, activeTabId: "t", tabCount: 1, paneCount: 1 }], tabs: [] };
    send("p", { kind: "progress", state: "pause", value: 55 });
    const engine = new StateEngine(adapter, 1500);
    await engine["poll"]();
    expect(engine.current().shellPanes[0]?.paneProgress).toEqual({ state: "pause", value: 55 });
  });
});
