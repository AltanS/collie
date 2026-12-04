// THE PANE SIGNALS' STORE (ADR 0206): what the bridge keeps of the signals a multiplexer reports, per pane,
// in memory only, and the one place each signal is cleaned before anything leaves the bridge.
//
// One store per session runtime (bridge/index.ts `makeSession`), fed by the watch through the wrapper in
// bridge/pane-signals-mux.ts, which also puts the store's facts on the panes of every snapshot. A signal
// is RAW program output (bridge/mux/pane-signals.ts); what the store keeps and publishes is:
//
//   • progress: a state word and a whole percent. Cleared on `remove`, when the pane goes, when the watch
//     goes down (a `remove` may have been missed), and {@link PROGRESS_STALE_MS} after the last report,
//     because a program that exits sends none (probed on Rex).
//   • ports: a port and a link the bridge built from its own tailnet name and the integer. The address
//     decides only whether there is a link; it and the pid never leave this file.
//   • a copy: its text, at most {@link CLIPBOARD_MAX_BYTES}, for {@link CLIPBOARD_KEEP_MS}, under an id
//     made here from a CSPRNG. The phone learns the id, the size and the time; the text leaves only
//     through the clipboard route, to a paired device that may write to the pane.
//   • a bell and a notification are not kept: the store hands each to its listener (the activity ledger,
//     the push) and forgets it.
//
// NOTHING HERE LOGS, and no method returns program text except {@link PaneSignalStore.clipboardText} and the
// notification listener, whose callers are the clipboard route and bridge/pane-notify.ts.

import { randomBytes } from "node:crypto";

import type { PaneClipboardMark, PanePort, PaneProgressReport, PaneSignal, PaneSignalKind } from "./mux/pane-signals.ts";

/** A progress report with no newer one is dropped after this long (the lead's rule, 2026-12-04). */
export const PROGRESS_STALE_MS = 15 * 60 * 1000;

/** What a pane's facts look like on its snapshot row. Each absent when there is none. */
export interface PaneSignalFacts {
  readonly paneProgress?: PaneProgressReport;
  readonly ports?: readonly PanePort[];
  readonly clipboard?: PaneClipboardMark;
}

/** The facts while {@link PaneSignalStore.facts} fills them. */
type MutablePaneSignalFacts = { -readonly [K in keyof PaneSignalFacts]: PaneSignalFacts[K] };

/** One live pane, as the wrapper saw it in the newest snapshot. */
export interface SignalPane {
  readonly paneId: string;
  /** `MuxPane.focused`: an attached terminal shows this pane now. */
  readonly focused: boolean;
}

export interface PaneSignalDeps {
  /** The clock. A test passes its own, so no rule waits on a real one. */
  readonly now: () => number;
  /** The kinds the adapter declares. A signal of any other kind is dropped. */
  readonly kinds: readonly PaneSignalKind[];
  /** An opaque id for a copy. A CSPRNG in the bridge; a counter in a test. */
  readonly mintId?: () => string;
}

/** What the store keeps per pane. */
interface PaneEntry {
  progress?: { readonly report: PaneProgressReport; readonly at: number };
}

/** 96 bits of a CSPRNG, as URL-safe text. */
export function mintClipboardId(): string {
  return randomBytes(12).toString("base64url");
}

export class PaneSignalStore {
  private readonly panes = new Map<string, PaneEntry>();
  /** Which panes an attached terminal showed in the newest snapshot. */
  private focused = new Set<string>();
  private readonly kinds: ReadonlySet<PaneSignalKind>;
  private readonly now: () => number;

  constructor(deps: PaneSignalDeps) {
    this.kinds = new Set(deps.kinds);
    this.now = deps.now;
  }

  /** Whether the adapter declares any signal: with none, the wrapper leaves the adapter as it is. */
  get active(): boolean {
    return this.kinds.size > 0;
  }

  /**
   * One signal from the watch. Returns whether the pane's published facts may have changed, so the
   * caller knows whether a re-read is worth it. Never throws.
   */
  take(paneId: string, signal: PaneSignal): boolean {
    if (!this.kinds.has(signal.kind)) return false;
    switch (signal.kind) {
      case "progress":
        return this.takeProgress(paneId, signal);
      default:
        return false;
    }
  }

  /** A progress report replaces the last; `remove` clears it. A repeat of the same report only renews its time. */
  private takeProgress(paneId: string, signal: Extract<PaneSignal, { kind: "progress" }>): boolean {
    const entry = this.entry(paneId);
    const before = entry.progress?.report;
    if (signal.state === "remove") {
      delete entry.progress;
      return before !== undefined;
    }
    const report: PaneProgressReport =
      signal.value === undefined ? { state: signal.state } : { state: signal.state, value: Math.round(Math.min(100, Math.max(0, signal.value))) };
    entry.progress = { report, at: this.now() };
    return before?.state !== report.state || before.value !== report.value;
  }

  private entry(paneId: string): PaneEntry {
    const found = this.panes.get(paneId);
    if (found !== undefined) return found;
    const made: PaneEntry = {};
    this.panes.set(paneId, made);
    return made;
  }

  /** The watch went down: anything a missed signal could have ended is dropped. */
  streamDown(): void {
    for (const entry of this.panes.values()) delete entry.progress;
  }

  /** The newest snapshot's panes: a pane that went takes all it had with it. */
  reconcile(live: readonly SignalPane[]): void {
    const ids = new Set(live.map((pane) => pane.paneId));
    for (const paneId of this.panes.keys()) if (!ids.has(paneId)) this.panes.delete(paneId);
    this.focused = new Set(live.filter((pane) => pane.focused).map((pane) => pane.paneId));
  }

  /** The facts a pane's snapshot row carries now. Expired ones are dropped on the way. */
  facts(paneId: string): PaneSignalFacts {
    const entry = this.panes.get(paneId);
    if (entry === undefined) return {};
    const at = this.now();
    const out: MutablePaneSignalFacts = {};
    if (entry.progress !== undefined) {
      if (at - entry.progress.at > PROGRESS_STALE_MS) delete entry.progress;
      else out.paneProgress = entry.progress.report;
    }
    return out;
  }

  /** Whether an attached terminal showed this pane in the newest snapshot. */
  isFocused(paneId: string): boolean {
    return this.focused.has(paneId);
  }

  /** How many panes hold anything: for a test, never a log. */
  get size(): number {
    return this.panes.size;
  }
}
