// PANE SIGNALS — what a program in a pane tells its terminal beyond the screen: a bell, a request for a
// notification, a progress report, the ports it listens on, and a copy to the clipboard (issues 897, 898,
// 899; ADR 0206). One shape every adapter may report and the bridge reads, so no route and no client asks
// which multiplexer a pane is on.
//
// TWO HALVES, KEPT APART.
//
//  • The RAW signal ({@link PaneSignal}) is what an adapter hands the watch's `onPaneSignal`: the
//    multiplexer's words, read defensively and nothing more. Its text fields (a notification's title and
//    body, a copy's text) are UNTRUSTED PROGRAM TEXT, and an address and a pid ride along for the bridge's
//    own filter. None of it is a wire shape.
//  • The WIRE facts ({@link PaneProgressReport}, {@link PanePort}, {@link PaneClipboardMark}) are what the
//    bridge's store (bridge/pane-signals-store.ts) keeps and puts on a pane: numbers, a state word, a port
//    and a link the bridge built itself, an opaque id. No program text and no address, pid, process name,
//    path or user name is ever one of them.
//
// Which signals an adapter sends is a declared FACT (`MuxCapabilityDeclaration.paneSignals`), published per
// session under `mux` in `/api/config`, so the phone reacts to the declaration and never to a mux name.

/** Every kind of signal, in the order the docs list them. */
export const PANE_SIGNAL_KINDS = ["bell", "notification", "progress", "ports", "clipboard"] as const;
export type PaneSignalKind = (typeof PANE_SIGNAL_KINDS)[number];

/** Whether a word is a signal kind. */
export function isPaneSignalKind(value: string): value is PaneSignalKind {
  return PANE_SIGNAL_KINDS.some((kind) => kind === value);
}

/** The four progress states a pane shows. `remove` is no state: it clears the report. */
export const PROGRESS_REPORT_STATES = ["set", "indeterminate", "pause", "error"] as const;
export type ProgressReportState = (typeof PROGRESS_REPORT_STATES)[number];

/** Whether a word is a shown progress state. */
export function isProgressReportState(value: string): value is ProgressReportState {
  return PROGRESS_REPORT_STATES.some((state) => state === value);
}

/** How complete a port list is: every process looked at, some not, or the multiplexer cannot list them. */
export type MuxPortStatus = "ok" | "partial" | "unsupported";

/** One listening port, as the multiplexer reported it. RAW: `address` and `pid` never leave the bridge. */
export interface MuxListenPort {
  readonly port: number;
  /** An IP literal with no brackets (`127.0.0.1`, `::`, `fe80::1%1`). */
  readonly address: string;
  /** The process holding the socket, when the multiplexer could tell. Only for the bridge's own filter. */
  readonly pid?: number;
}

/** One signal, as an adapter read it off its multiplexer. RAW: see the header. */
export type PaneSignal =
  | { readonly kind: "bell" }
  /** OSC 9 or OSC 777. Both texts are the program's, uncleaned; `title` is empty for OSC 9. */
  | { readonly kind: "notification"; readonly title: string; readonly body: string }
  /** OSC 9;4. `value` 0 to 100 when the program gave one. */
  | { readonly kind: "progress"; readonly state: ProgressReportState | "remove"; readonly value?: number }
  /** The WHOLE list each time: replace, never merge. */
  | { readonly kind: "ports"; readonly status: MuxPortStatus; readonly ports: readonly MuxListenPort[] }
  /**
   * OSC 52. `text` when the multiplexer put it in the event; `bytes` its size when it said; `ref` the
   * multiplexer's own handle for reading a copy too large for the event ({@link MuxClipboardRead}).
   */
  | { readonly kind: "clipboard"; readonly text?: string; readonly bytes?: number; readonly ref?: number };

/** What an adapter's `readClipboard` answers: the text read, up to the asked cap, and the copy's full size. */
export interface MuxClipboardRead {
  readonly text: string;
  /** The whole copy in bytes. More than the text's own bytes when the read stopped at the cap. */
  readonly total: number;
}

/** What an adapter's `readPorts` answers: the same list a `ports` signal carries. */
export interface MuxPortList {
  readonly status: MuxPortStatus;
  readonly ports: readonly MuxListenPort[];
}

// ── The wire ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A pane's progress, as the phone draws it (`paneProgress`): a state word, and a whole percent when the
 * program gave one. Numbers only, no program text. Absent when there is none, or it went stale.
 */
export interface PaneProgressReport {
  readonly state: ProgressReportState;
  readonly value?: number;
}

/**
 * One port a program in the pane listens on (`ports`). `url` only for a bind the phone can reach over the
 * tailnet, built by the bridge from its own machine name and this integer, never from program text.
 */
export interface PanePort {
  readonly port: number;
  readonly url?: string;
}

/**
 * THAT a pane holds a copy (`clipboard`), never what it holds. `id` is the bridge's own opaque id (random,
 * not the multiplexer's number), `bytes` the copy's size, `at` when it was taken (epoch ms). `tooLarge`:
 * the copy is over the bridge's cap, so there is no text to fetch.
 */
export interface PaneClipboardMark {
  readonly id: string;
  readonly bytes: number;
  readonly at: number;
  readonly tooLarge?: true;
}
