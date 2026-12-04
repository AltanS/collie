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
// A program decides how often it signals, so nothing here costs work per signal: a pane is poked at most once
// per {@link POKE_WINDOW_MS} (the first at once, the rest folded into one poke at the window's end), every read
// of the multiplexer gives up after {@link READ_TIMEOUT_MS}, and ONE timer wakes the store when its next fact
// expires, so a stale progress report or an old copy leaves the row on time, not at the next snapshot.
//
// An adapter that declares no signal is returned AS IT IS: no wrapper, no store traffic, no new key.

import type { MuxPortList, PaneSignal } from "./mux/pane-signals.ts";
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

/** A pane is poked at most once in this long; signals in between fold into one poke at its end. */
export const POKE_WINDOW_MS = 250;
/** A read of the multiplexer (a copy, a port list) that has not answered after this long counts as failed. */
export const READ_TIMEOUT_MS = 5000;

/** The clock and the timer the wrapper runs on. A test passes its own, so no rule waits on a real one. */
export interface SignalTimers {
  readonly now: () => number;
  /** Runs `fn` once after `ms`; the answer cancels it. */
  readonly setTimer: (fn: () => void, ms: number) => () => void;
}

/** The real clock, with timers that never keep the process alive. */
export const REAL_SIGNAL_TIMERS: SignalTimers = {
  now: Date.now,
  setTimer: (fn, ms) => {
    const timer = setTimeout(fn, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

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

/** A copy the multiplexer holds for a pane: its ref and, when the event said, its size. */
interface CopyRef {
  readonly ref: number;
  readonly bytes: number | undefined;
}

/** One pane's poke slot: when it was last poked, and the cancel of the poke waiting at the window's end. */
interface PokeSlot {
  at: number;
  waiting: (() => void) | null;
}

/** `adapter`, with its pane signals kept in `store`. The adapter itself when it declares none. */
export function withPaneSignals(adapter: MuxAdapter, store: PaneSignalStore, timers: SignalTimers = REAL_SIGNAL_TIMERS): MuxAdapter {
  if (!store.active) return adapter;

  /** The newest watch's options: every poke goes through them. */
  let watching: MuxWatchOptions | null = null;

  // ── The poke: at most one per pane per window ─────────────────────────────

  const pokes = new Map<string, PokeSlot>();

  function pokeNow(paneId: string, slot: PokeSlot): void {
    slot.at = timers.now();
    slot.waiting = null;
    try {
      watching?.onPaneChange(paneId);
    } catch {
      // The caller's fault stays out of the signal's path; nothing is logged.
    }
  }

  /** Tell the caller the pane's row changed: now, or once at the end of the pane's window. */
  function poke(paneId: string): void {
    const now = timers.now();
    const slot = pokes.get(paneId);
    if (slot === undefined) {
      const fresh: PokeSlot = { at: now, waiting: null };
      pokes.set(paneId, fresh);
      pokeNow(paneId, fresh);
      return;
    }
    if (slot.waiting !== null) return;
    if (now - slot.at >= POKE_WINDOW_MS) {
      pokeNow(paneId, slot);
      return;
    }
    slot.waiting = timers.setTimer(() => pokeNow(paneId, slot), slot.at + POKE_WINDOW_MS - now);
  }

  /** Forget the slots that hold nothing a fresh one would not: no poke waits, and the window is over. */
  function prunePokes(): void {
    const now = timers.now();
    for (const [paneId, slot] of pokes) if (slot.waiting === null && now - slot.at >= POKE_WINDOW_MS) pokes.delete(paneId);
  }

  store.listen(poke);

  // ── The one expiry timer ──────────────────────────────────────────────────

  let expiry: { readonly at: number; readonly cancel: () => void } | null = null;

  /** Arm the one timer for the store's next expiry, or move it there. */
  function arm(): void {
    const next = store.nextExpiry();
    if (next === expiry?.at) return;
    expiry?.cancel();
    expiry = null;
    if (next === undefined) return;
    expiry = { at: next, cancel: timers.setTimer(expireNow, Math.max(0, next - timers.now())) };
  }

  function expireNow(): void {
    expiry = null;
    for (const paneId of store.expire()) poke(paneId);
    arm();
  }

  // ── Reads of the multiplexer, each with a deadline ────────────────────────

  /** `start()`'s answer, or null when it throws, rejects or has not answered in {@link READ_TIMEOUT_MS}. */
  function bounded<T>(start: () => Promise<T>): Promise<T | null> {
    let work: Promise<T>;
    try {
      work = start();
    } catch {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const cancel = timers.setTimer(() => resolve(null), READ_TIMEOUT_MS);
      const settle = (value: T | null): void => {
        cancel();
        resolve(value);
      };
      void work.then(
        (value) => settle(value),
        () => settle(null),
      );
    });
  }

  /** The panes whose port list is being read now: one read per pane at a time. */
  const seeding = new Set<string>();

  /**
   * One read of the port list of each pane the store has none for (a new pane, or every pane after the watch
   * went down), in the background, each pane on its own: a slow or failed one does not hold the others. A pane
   * whose list changed is poked. A read that fails or times out names the pane again for the next snapshot. A
   * list an event set after the read started is newer: the read's answer is dropped (the store's stamp).
   */
  function seedPorts(paneIds: readonly string[]): void {
    const read = adapter.readPorts;
    if (read === undefined) return;
    for (const paneId of paneIds) {
      if (seeding.has(paneId)) {
        store.portsStillUnknown(paneId);
        continue;
      }
      seeding.add(paneId);
      void seedOne(paneId, () => read.call(adapter, paneId));
    }
  }

  /** One pane's seed read, taken only when no newer list came meanwhile. Never rejects. */
  async function seedOne(paneId: string, start: () => Promise<MuxOutcome<MuxPortList>>): Promise<void> {
    const stamp = store.portsStamp(paneId);
    const outcome = await bounded(start);
    seeding.delete(paneId);
    if (outcome?.ok !== true) store.portsStillUnknown(paneId);
    else if (store.takePorts(paneId, outcome.value, stamp)) poke(paneId);
  }

  /**
   * The copy reads in flight, one chain per pane: a pane is a key while its chain runs, and its value is the
   * newest ref that arrived meanwhile, read next. Older waiting refs are dropped, so a program that copies in a
   * loop costs one read at a time per pane, never a pile of them.
   */
  const copyReads = new Map<string, CopyRef | null>();

  /**
   * Read `first`, then whatever newest ref arrived during each read, until none waits. The pane's key leaves
   * the map however the chain ends, so a later copy is never left waiting behind a chain that died.
   */
  async function copyChain(paneId: string, first: CopyRef): Promise<void> {
    copyReads.set(paneId, null);
    try {
      for (let next: CopyRef | null = first; next !== null; next = copyReads.get(paneId) ?? null) {
        copyReads.set(paneId, null);
        await readCopy(paneId, next.ref, next.bytes);
      }
    } finally {
      copyReads.delete(paneId);
    }
  }

  /** A copy to read: start the pane's chain, or leave it as the newest waiting one. */
  function queueCopy(paneId: string, copy: CopyRef): void {
    if (copyReads.has(paneId)) copyReads.set(paneId, copy);
    else void copyChain(paneId, copy).catch(() => undefined);
  }

  /**
   * A copy too large for the event, read from the multiplexer now (Rex keeps a copy about a minute). One read of
   * at most the cap; a copy over it is marked too large without its text. A failed or timed-out read drops the
   * copy. The pane's older copy leaves the row when the read starts, so the pane is poked then too.
   */
  async function readCopy(paneId: string, ref: number, bytes: number | undefined): Promise<void> {
    const read = adapter.readClipboard;
    const id = read === undefined ? undefined : store.beginClipboard(paneId, bytes);
    if (read === undefined || id === undefined) return;
    poke(paneId);
    arm();
    const outcome = await bounded(() => read.call(adapter, paneId, ref, CLIPBOARD_MAX_BYTES));
    if (outcome?.ok !== true) {
      if (store.dropClipboard(paneId, id)) poke(paneId);
      arm();
      return;
    }
    if (store.fillClipboard(paneId, id, outcome.value.text, outcome.value.total)) poke(paneId);
    arm();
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
        if (!toRead && store.take(paneId, signal)) poke(paneId);
        arm();
        options.onPaneSignal?.(paneId, signal);
      },
      onDown: (reason: string): void => {
        const dropped = store.streamDown();
        options.onDown(reason);
        for (const paneId of dropped) poke(paneId);
        arm();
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
      if (unknown.length > 0) seedPorts(unknown);
      prunePokes();
      const shown = snapshot.panes.map((pane) => withFacts(pane, store));
      arm();
      return { ...snapshot, panes: shown };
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
