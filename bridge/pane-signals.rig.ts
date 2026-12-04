// Test rig for the pane signals (ADR 0206): a fake adapter that declares signal kinds, and a wrapped one on
// a clock the test moves. Imported by the tests only; nothing that ships imports it.

import { declareCapabilities } from "./mux/capabilities.ts";
import type { PaneSignal, PaneSignalKind } from "./mux/pane-signals.ts";
import { muxAck, muxOk, type MuxAdapter, type MuxPane, type MuxSnapshot, type MuxWatchOptions } from "./mux/types.ts";
import { withPaneSignals } from "./pane-signals-mux.ts";
import { PaneSignalStore, type PaneSignalDeps } from "./pane-signals-store.ts";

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

/** A wrapped adapter with a store on a clock the test moves, and a watch already open. */
export function rig(kinds: readonly PaneSignalKind[] = ALL, extra: Partial<PaneSignalDeps> = {}) {
  const inner = new SignalAdapter(kinds);
  let clock = 1_000_000;
  let next = 0;
  const store = new PaneSignalStore({ now: () => clock, kinds, mintId: () => `id-${String((next += 1))}`, ...extra });
  const adapter = withPaneSignals(inner, store);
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
    advance: (ms: number) => void (clock += ms),
    paneOf: async (paneId: string) => (await adapter.snapshot()).panes.find((p) => p.paneId === paneId),
  };
}
