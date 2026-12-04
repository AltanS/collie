// THE PANE SIGNALS WRAPPER (ADR 0206): the adapter, with its watch's signals kept in a store
// (bridge/pane-signals-store.ts) and the store's facts on the panes of every snapshot.
//
// It touches TWO things and passes everything else through verbatim, in the shape repo-facts-mux.ts set:
//
//   • `watch`: the caller's options gain an `onPaneSignal` that feeds the store, and a signal that changed
//     a pane's facts pokes the caller's own `onPaneChange` for that pane, so the snapshot after it carries
//     the change. `onDown` drops what a missed signal could have ended (a progress report) before the
//     caller hears it. A caller's own `onPaneSignal`, if it passed one, still receives every signal.
//   • `snapshot`: the store forgets the panes that went, learns which panes an attached terminal shows,
//     and puts `paneProgress`, `ports` and `clipboard` on each pane that has them.
//
// An adapter that declares no signal is returned AS IT IS: no wrapper, no store traffic, no new key.

import type { PaneSignal } from "./mux/pane-signals.ts";
import {
  muxDataFields,
  muxOptionalMethods,
  type MuxAck,
  type MuxAdapter,
  type MuxCapabilityDeclaration,
  type MuxCreatedPane,
  type MuxGrid,
  type MuxGridRequest,
  type MuxOutcome,
  type MuxPane,
  type MuxSession,
  type MuxSnapshot,
  type MuxSpaceRequest,
  type MuxSplitRequest,
  type MuxSubscription,
  type MuxTabRequest,
  type MuxWatchOptions,
} from "./mux/types.ts";
import { CLIPBOARD_MAX_BYTES, type PaneSignalStore } from "./pane-signals-store.ts";

/** A pane while {@link withFacts} fills it. */
type MutablePane = { -readonly [K in keyof MuxPane]: MuxPane[K] };

/** A pane with the store's facts on it. Absent stays absent, so a pane with none is the adapter's own object. */
function withFacts(pane: MuxPane, store: PaneSignalStore): MuxPane {
  const facts = store.facts(pane.paneId);
  if (facts.paneProgress === undefined && facts.ports === undefined && facts.clipboard === undefined) return pane;
  const out: MutablePane = { ...pane };
  if (facts.paneProgress !== undefined) out.paneProgress = facts.paneProgress;
  if (facts.ports !== undefined) out.ports = facts.ports;
  if (facts.clipboard !== undefined) out.clipboard = facts.clipboard;
  return out;
}

/** `adapter`, with its pane signals kept in `store`. The adapter itself when it declares none. */
/** A copy the multiplexer holds for a pane: its ref and, when the event said, its size. */
interface CopyRef {
  readonly ref: number;
  readonly bytes: number | undefined;
}

export function withPaneSignals(adapter: MuxAdapter, store: PaneSignalStore): MuxAdapter {
  if (!store.active) return adapter;

  /** The newest watch's options: a port list read after a snapshot pokes its pane through them. */
  let watching: MuxWatchOptions | null = null;

  /**
   * One read of the port list of each pane the store has none for (a new pane, or every pane after the watch
   * went down), in the background and one at a time. A pane whose list changed is poked. A read that fails
   * leaves the pane until the next event; it is not retried.
   */
  async function seedPorts(paneIds: readonly string[]): Promise<void> {
    const read = adapter.readPorts;
    if (read === undefined) return;
    for (const paneId of paneIds) {
      const outcome = await read.call(adapter, paneId).catch(() => null);
      if (outcome?.ok === true && store.takePorts(paneId, outcome.value)) watching?.onPaneChange(paneId);
    }
  }

  /**
   * The copy reads in flight, one chain per pane: a pane is a key while its chain runs, and its value is the
   * newest ref that arrived meanwhile, read next. Older waiting refs are dropped, so a program that copies in a
   * loop costs one read at a time per pane, never a pile of them.
   */
  const copyReads = new Map<string, CopyRef | null>();

  /** Read `first`, then whatever newest ref arrived during each read, until none waits. */
  async function copyChain(paneId: string, first: CopyRef): Promise<void> {
    copyReads.set(paneId, null);
    for (let next: CopyRef | null = first; next !== null; next = copyReads.get(paneId) ?? null) {
      copyReads.set(paneId, null);
      await readCopy(paneId, next.ref, next.bytes);
    }
    copyReads.delete(paneId);
  }

  /** A copy to read: start the pane's chain, or leave it as the newest waiting one. */
  function queueCopy(paneId: string, copy: CopyRef): void {
    if (copyReads.has(paneId)) copyReads.set(paneId, copy);
    else void copyChain(paneId, copy);
  }

  /**
   * A copy too large for the event, read from the multiplexer now (Rex keeps a copy about a minute). One read of
   * at most the cap; a copy over it is marked too large without its text. A failed read drops the copy.
   */
  async function readCopy(paneId: string, ref: number, bytes: number | undefined): Promise<void> {
    const read = adapter.readClipboard;
    const id = read === undefined ? undefined : store.beginClipboard(paneId, bytes);
    if (read === undefined || id === undefined) return;
    const outcome = await read.call(adapter, paneId, ref, CLIPBOARD_MAX_BYTES).catch(() => null);
    if (outcome?.ok !== true) {
      store.dropClipboard(paneId, id);
      return;
    }
    if (store.fillClipboard(paneId, id, outcome.value.text, outcome.value.total)) watching?.onPaneChange(paneId);
  }

  function watchWith(options: MuxWatchOptions): MuxWatchOptions {
    watching = options;
    const signals: MuxWatchOptions = {
      ...options,
      onPaneSignal: (paneId: string, signal: PaneSignal): void => {
        const toRead = signal.kind === "clipboard" && signal.text === undefined && signal.ref !== undefined && (signal.bytes ?? 0) <= CLIPBOARD_MAX_BYTES;
        if (toRead) queueCopy(paneId, { ref: signal.ref, bytes: signal.bytes });
        // A copy that came whole is newer than any ref still waiting for this pane: that one is not read.
        else if (signal.kind === "clipboard" && copyReads.has(paneId)) copyReads.set(paneId, null);
        if (!toRead && store.take(paneId, signal)) options.onPaneChange(paneId);
        options.onPaneSignal?.(paneId, signal);
      },
      onDown: (reason: string): void => {
        store.streamDown();
        options.onDown(reason);
      },
    };
    return signals;
  }

  return {
    ...muxDataFields(adapter),
    ...muxOptionalMethods(adapter),
    mux: adapter.mux,
    get capabilities(): MuxCapabilityDeclaration {
      return adapter.capabilities;
    },

    reachable: (): Promise<boolean> => adapter.reachable(),

    async snapshot(): Promise<MuxSnapshot> {
      const snapshot = await adapter.snapshot();
      store.reconcile(snapshot.panes);
      const unknown = store.takePortsUnknown();
      if (unknown.length > 0) void seedPorts(unknown);
      return { ...snapshot, panes: snapshot.panes.map((pane) => withFacts(pane, store)) };
    },

    watch: (options: MuxWatchOptions): MuxSubscription => adapter.watch(watchWith(options)),

    // ── Everything below is the wrapped adapter's, verbatim ────────────────────
    refresh: (): Promise<void> => adapter.refresh(),
    readGrid: (paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>> => adapter.readGrid(paneId, request),
    typeText: (paneId: string, txt: string): Promise<MuxAck> => adapter.typeText(paneId, txt),
    writeKeys: (paneId: string, keys: readonly string[]): Promise<MuxAck> => adapter.writeKeys(paneId, keys),
    renamePane: (paneId: string, label: string | null): Promise<MuxAck> => adapter.renamePane(paneId, label),
    closePane: (paneId: string): Promise<MuxAck> => adapter.closePane(paneId),
    setFocus: (paneId: string): Promise<MuxAck> => adapter.setFocus(paneId),
    createTab: (request: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>> => adapter.createTab(request),
    splitPane: (request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>> => adapter.splitPane(request),
    renameTab: (tabId: string, label: string): Promise<MuxAck> => adapter.renameTab(tabId, label),
    closeTab: (tabId: string): Promise<MuxAck> => adapter.closeTab(tabId),
    createSpace: (request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>> => adapter.createSpace(request),
    listSessions: (): Promise<MuxOutcome<readonly MuxSession[]>> => adapter.listSessions(),
  };
}
