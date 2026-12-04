// Test rig for the pane signals (ADR 0206): a fake adapter that declares signal kinds, and a wrapped one on
// a clock the test moves. Imported by the tests only; nothing that ships imports it.

import { declareCapabilities } from "./mux/capabilities.ts";
import type { PaneSignal, PaneSignalKind } from "./mux/pane-signals.ts";
import { muxAck, muxOk, type MuxAdapter, type MuxPane, type MuxSnapshot, type MuxWatchOptions } from "./mux/types.ts";
import { withPaneSignals, type SignalTimers } from "./pane-signals-mux.ts";
import { PaneSignalStore, type PaneSignalDeps } from "./pane-signals-store.ts";

/** A clock and timers a test moves by hand: `advance` runs every timer that came due, in order. */
export function fakeTimers(start = 1_000_000) {
  let clock = start;
  let seq = 0;
  const due: { at: number; seq: number; fn: () => void; live: boolean }[] = [];
  const timers: SignalTimers = {
    now: () => clock,
    setTimer: (fn, ms) => {
      const timer = { at: clock + Math.max(0, ms), seq: (seq += 1), fn, live: true };
      due.push(timer);
      return () => void (timer.live = false);
    },
  };
  /** Move the clock by `ms`, firing each timer at its own moment. */
  const advance = (ms: number): void => {
    const end = clock + ms;
    for (let guard = 0; guard < 100_000; guard += 1) {
      const next = due.filter((t) => t.live && t.at <= end).toSorted((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (next === undefined) break;
      next.live = false;
      clock = Math.max(clock, next.at);
      next.fn();
    }
    clock = end;
  };
  /** How many timers wait now. */
  const pending = (): number => due.filter((t) => t.live).length;
  return { timers, advance, pending, now: () => clock };
}

export function pane(paneId: string, over: Partial<MuxPane> = {}): MuxPane {
  return { paneId, spaceId: "s", spaceLabel: "s", spaceNumber: 1, tabId: "t", cwd: "/w", focused: false, alive: true, agent: "shell", status: "unknown", ...over };
}

/** A fake adapter whose snapshot the test sets, and which keeps the options of the newest watch. */
export class SignalAdapter implements MuxAdapter {
  readonly mux = "fake";
  readonly capabilities;
  snap: MuxSnapshot = { panes: [], spaces: [], tabs: [] };
  options: MuxWatchOptions | null = null;
  readPorts?: MuxAdapter["readPorts"];
  readClipboard?: MuxAdapter["readClipboard"];
  constructor(kinds: readonly PaneSignalKind[]) {
    this.capabilities = declareCapabilities({ supports: [], topologyLatency: { kind: "push" }, paneSignals: kinds });
  }
  reachable() { return Promise.resolve(true); }
  refresh() { return Promise.resolve(); }
  snapshot() { return Promise.resolve(this.snap); }
  readGrid(paneId: string) { return Promise.resolve(muxOk({ paneId, text: "", truncated: false, revision: 1 })); }
  typeText() { return Promise.resolve(muxAck()); }
  writeKeys() { return Promise.resolve(muxAck()); }
  renamePane() { return Promise.resolve(muxAck()); }
  closePane() { return Promise.resolve(muxAck()); }
  setFocus() { return Promise.resolve(muxAck()); }
  createTab() { return Promise.resolve(muxOk({ paneId: "n", spaceId: "s", spaceLabel: "s", tabId: "t", cwd: "/" })); }
  splitPane() { return Promise.resolve(muxOk({ paneId: "n", spaceId: "s", spaceLabel: "s", tabId: "t", cwd: "/" })); }
  renameTab() { return Promise.resolve(muxAck()); }
  closeTab() { return Promise.resolve(muxAck()); }
  createSpace() { return Promise.resolve(muxOk({ paneId: "n", spaceId: "s", spaceLabel: "s", tabId: "t", cwd: "/" })); }
  listSessions() { return Promise.resolve(muxOk([])); }
  watch(options: MuxWatchOptions) {
    this.options = options;
    return { close: () => undefined };
  }
}

export const ALL: readonly PaneSignalKind[] = ["bell", "notification", "progress", "ports", "clipboard"];

/** A wrapped adapter with a store and its timers on a clock the test moves, and a watch already open. */
export function rig(kinds: readonly PaneSignalKind[] = ALL, extra: Partial<PaneSignalDeps> = {}) {
  const inner = new SignalAdapter(kinds);
  const clock = fakeTimers();
  let next = 0;
  const store = new PaneSignalStore({ now: clock.now, kinds, mintId: () => `id-${String((next += 1))}`, ...extra });
  const adapter = withPaneSignals(inner, store, clock.timers);
  const changed: string[] = [];
  const downs: string[] = [];
  adapter.watch({ panes: [], onUp: () => undefined, onDown: (r) => void downs.push(r), onTopologyChange: () => undefined, onPaneChange: (id) => void changed.push(id) });
  const send = (paneId: string, signal: PaneSignal) => inner.options!.onPaneSignal!(paneId, signal);
  return {
    inner,
    store,
    adapter,
    changed,
    downs,
    send,
    advance: clock.advance,
    pending: clock.pending,
    paneOf: async (paneId: string) => (await adapter.snapshot()).panes.find((p) => p.paneId === paneId),
  };
}
