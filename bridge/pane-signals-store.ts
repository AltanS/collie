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

import type { MuxListenPort, MuxPortList, PaneClipboardMark, PanePort, PaneProgressReport, PaneSignal, PaneSignalKind } from "./mux/pane-signals.ts";

/** A progress report with no newer one is dropped after this long (the lead's rule, 2026-12-04). */
export const PROGRESS_STALE_MS = 15 * 60 * 1000;

/** The largest copy the bridge keeps the text of, in UTF-8 bytes. A larger one is marked `tooLarge`, with no text. */
export const CLIPBOARD_MAX_BYTES = 256 * 1024;

/** How long a copy's text is kept, in memory only. After this its id answers "gone". */
export const CLIPBOARD_KEEP_MS = 10 * 60 * 1000;

/** What the clipboard route gets for an id: the copy's raw text, or `gone` (another id, a newer copy, expired, too large). */
export type ClipboardTake = { readonly kind: "text"; readonly text: string } | { readonly kind: "gone" };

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

/**
 * Where this machine is reachable on the tailnet, from `cfg.tailscaleHosts` ({@link tailnetOf}): the one name
 * a link is built from, and the addresses a bind may name to count as reachable.
 */
export interface Tailnet {
  /** The machine's tailnet DNS name, or undefined: then no port gets a link. */
  readonly name?: string;
  /** The machine's tailnet IP addresses, with no brackets. */
  readonly addresses: ReadonlySet<string>;
}

/** No tailnet: every port is listed, none gets a link. */
export const NO_TAILNET: Tailnet = { addresses: new Set() };

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * The tailnet facts from `cfg.tailscaleHosts` (`host.tailnet.ts.net,100.64.0.1,[fd7a::1]`, each perhaps with a
 * `:port`). The first entry that is a dotted DNS name is the name; IP literals are the addresses.
 */
export function tailnetOf(hosts: readonly string[]): Tailnet {
  let name: string | undefined;
  const addresses = new Set<string>();
  for (const raw of hosts) {
    const host = raw.trim();
    const bracketed = /^\[([0-9a-f:.]+)\](?::\d+)?$/i.exec(host);
    if (bracketed !== null) {
      addresses.add(bracketed[1]!.toLowerCase());
      continue;
    }
    const bare = host.replace(/:\d+$/, "");
    if (IPV4.test(bare)) addresses.add(bare);
    else if (bare.includes(":")) addresses.add(host.toLowerCase());
    else if (name === undefined && HOST_NAME.test(bare)) name = bare.toLowerCase();
  }
  return name === undefined ? { addresses } : { name, addresses };
}

/** Whether a bind on `address` answers on the tailnet: every interface, or one of this machine's tailnet addresses. */
function reachable(address: string, tailnet: Tailnet): boolean {
  const plain = address.toLowerCase();
  return plain === "0.0.0.0" || plain === "::" || tailnet.addresses.has(plain);
}

/**
 * The ports the phone sees of one list: one row per port number (an IPv4 and an IPv6 bind of the same port are
 * one), a link only for a bind the tailnet reaches, sorted. A socket the bridge's own process holds is left out.
 * The address and the pid end here.
 */
export function panePorts(list: readonly MuxListenPort[], tailnet: Tailnet, ownPid: number): PanePort[] {
  const linked = new Map<number, boolean>();
  for (const entry of list) {
    if (entry.pid === ownPid) continue;
    const open = tailnet.name !== undefined && reachable(entry.address, tailnet);
    linked.set(entry.port, (linked.get(entry.port) ?? false) || open);
  }
  return [...linked.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(([port, open]) => (open ? { port, url: `http://${tailnet.name ?? ""}:${String(port)}` } : { port }));
}

export interface PaneSignalDeps {
  /** The clock. A test passes its own, so no rule waits on a real one. */
  readonly now: () => number;
  /** The kinds the adapter declares. A signal of any other kind is dropped. */
  readonly kinds: readonly PaneSignalKind[];
  /** An opaque id for a copy. A CSPRNG in the bridge; a counter in a test. */
  readonly mintId?: () => string;
  /** This machine on the tailnet, for the links of ports. None: no port gets a link. */
  readonly tailnet?: Tailnet;
  /** The bridge's own process id: its own sockets are never listed. */
  readonly ownPid?: number;
  /** A bell that marks the pane (the activity ledger's `noteBell`). */
  readonly onBell?: (paneId: string) => void;
  /** Whether the pane is quiet (`quietWhenDone`, ADR 0204: a child the multiplexer recorded): its bell marks nothing. */
  readonly quiet?: (paneId: string) => boolean;
  /** A program's notification, its raw text, to the push (bridge/pane-notify.ts). The store keeps none of it. */
  readonly onNotification?: (paneId: string, title: string, body: string) => void;
}

/** What the store keeps per pane. */
interface PaneEntry {
  progress?: { readonly report: PaneProgressReport; readonly at: number };
  ports?: readonly PanePort[];
  clipboard?: ClipEntry;
}

/** One pane's newest copy. `text` absent while it is read from the multiplexer, and for a copy too large. */
interface ClipEntry {
  readonly id: string;
  bytes: number;
  readonly at: number;
  text?: string;
  tooLarge?: true;
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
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
  private readonly tailnet: Tailnet;
  private readonly ownPid: number;
  private readonly onBell: (paneId: string) => void;
  private readonly quiet: (paneId: string) => boolean;
  private readonly onNotification: (paneId: string, title: string, body: string) => void;
  private readonly mintId: () => string;
  /** Panes whose port list the store has not read yet: new ones, and all of them after the watch went down. */
  private readonly portsUnknown = new Set<string>();

  constructor(deps: PaneSignalDeps) {
    this.kinds = new Set(deps.kinds);
    this.now = deps.now;
    this.tailnet = deps.tailnet ?? NO_TAILNET;
    this.ownPid = deps.ownPid ?? -1;
    this.onBell = deps.onBell ?? (() => undefined);
    this.quiet = deps.quiet ?? (() => false);
    this.onNotification = deps.onNotification ?? (() => undefined);
    this.mintId = deps.mintId ?? mintClipboardId;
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
      case "ports":
        return this.takePorts(paneId, signal);
      case "bell":
        return this.takeBell(paneId);
      case "clipboard":
        return this.takeClipboard(paneId, signal);
      case "notification":
        // Handed on and forgotten: nothing on the pane's row changes.
        this.onNotification(paneId, signal.title, signal.body);
        return false;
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

  /**
   * A copy whose text came in the event: kept up to {@link CLIPBOARD_MAX_BYTES}, else marked too large. It
   * replaces the pane's last copy, whose id then answers "gone". A copy with no text (too large for the event)
   * goes through {@link beginClipboard} instead, because its text must be read from the multiplexer.
   */
  private takeClipboard(paneId: string, signal: Extract<PaneSignal, { kind: "clipboard" }>): boolean {
    if (signal.text === undefined) {
      if (signal.bytes === undefined || signal.bytes <= CLIPBOARD_MAX_BYTES) return false;
      this.entry(paneId).clipboard = { id: this.mintId(), bytes: signal.bytes, at: this.now(), tooLarge: true };
      return true;
    }
    const bytes = utf8Bytes(signal.text);
    const clip: ClipEntry = { id: this.mintId(), bytes, at: this.now() };
    if (bytes > CLIPBOARD_MAX_BYTES) clip.tooLarge = true;
    else clip.text = signal.text;
    this.entry(paneId).clipboard = clip;
    return true;
  }

  /**
   * A copy whose text the multiplexer holds (its `ref`) and the bridge must read now, because the multiplexer
   * keeps it only a short while. The pane's last copy goes at once; the new one shows when {@link fillClipboard}
   * lands. Returns the new copy's id, or undefined when copies are not declared.
   */
  beginClipboard(paneId: string, bytes: number | undefined): string | undefined {
    if (!this.kinds.has("clipboard")) return undefined;
    const id = this.mintId();
    this.entry(paneId).clipboard = { id, bytes: bytes ?? 0, at: this.now() };
    return id;
  }

  /**
   * The text read for copy `id`. `total` is the copy's whole size: over the cap, the copy is marked too large and
   * the text dropped. A newer copy in between wins: this one is dropped. Returns whether the row changed.
   */
  fillClipboard(paneId: string, id: string, text: string, total: number): boolean {
    const clip = this.panes.get(paneId)?.clipboard;
    if (clip === undefined || clip.id !== id) return false;
    const bytes = Math.max(total, utf8Bytes(text));
    clip.bytes = bytes;
    if (bytes > CLIPBOARD_MAX_BYTES) clip.tooLarge = true;
    else clip.text = text;
    return true;
  }

  /** The read for copy `id` failed: the copy goes, as if there had been none. */
  dropClipboard(paneId: string, id: string): void {
    const entry = this.panes.get(paneId);
    if (entry?.clipboard?.id === id) delete entry.clipboard;
  }

  /**
   * The text of the pane's copy `id`, RAW: the caller cleans it (bridge/pane-clipboard.ts). `gone` for any id
   * but the newest copy's, for an expired copy, and for one too large or still being read. The only method
   * that returns a copy's text.
   */
  clipboardText(paneId: string, id: string): ClipboardTake {
    const clip = this.livingClip(paneId);
    if (clip === undefined || clip.id !== id || clip.text === undefined) return { kind: "gone" };
    return { kind: "text", text: clip.text };
  }

  /** The pane's copy while it is younger than {@link CLIPBOARD_KEEP_MS}; an older one is dropped on the way. */
  private livingClip(paneId: string): ClipEntry | undefined {
    const entry = this.panes.get(paneId);
    const clip = entry?.clipboard;
    if (entry === undefined || clip === undefined) return undefined;
    if (this.now() - clip.at <= CLIPBOARD_KEEP_MS) return clip;
    delete entry.clipboard;
    return undefined;
  }

  /**
   * A bell, by a terminal's own rule: a bell from the pane an attached terminal has in front marks nothing,
   * because the person at that terminal heard it. Every other bell marks the pane. "In front" is the
   * newest snapshot's `focused` (on Rex: a client attached, the block shown, and the window's focused block).
   * A quiet pane (`quietWhenDone`, a child the multiplexer recorded) gets no mark either: this is the one place a bell is stamped,
   * for this machine's panes and, on a member, for the panes it sends its lead.
   */
  private takeBell(paneId: string): boolean {
    if (this.focused.has(paneId) || this.quiet(paneId)) return false;
    this.onBell(paneId);
    return true;
  }

  /**
   * A pane's whole port list (an event, or a read the wrapper made for a pane it had no list of). It replaces
   * the last; `unsupported` (the program ended) and an empty list clear it.
   */
  takePorts(paneId: string, list: MuxPortList): boolean {
    if (!this.kinds.has("ports")) return false;
    this.portsUnknown.delete(paneId);
    const entry = this.entry(paneId);
    const before = JSON.stringify(entry.ports ?? []);
    const ports = list.status === "unsupported" ? [] : panePorts(list.ports, this.tailnet, this.ownPid);
    if (ports.length === 0) delete entry.ports;
    else entry.ports = ports;
    return JSON.stringify(ports) !== before;
  }

  /** The panes whose port list is worth one read now; each is named once until the watch goes down again. */
  takePortsUnknown(): string[] {
    if (!this.kinds.has("ports")) return [];
    const ids = [...this.portsUnknown];
    this.portsUnknown.clear();
    return ids;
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
    // A port list missed while the watch was down is read again once the panes are seen.
    this.lastLive.forEach((paneId) => this.portsUnknown.add(paneId));
  }

  /** The pane ids of the newest snapshot. */
  private lastLive = new Set<string>();

  /** The newest snapshot's panes: a pane that went takes all it had with it. */
  reconcile(live: readonly SignalPane[]): void {
    const ids = new Set(live.map((pane) => pane.paneId));
    for (const paneId of this.panes.keys()) if (!ids.has(paneId)) this.panes.delete(paneId);
    for (const paneId of this.portsUnknown) if (!ids.has(paneId)) this.portsUnknown.delete(paneId);
    // A pane seen for the first time may already hold a port: an event comes only on a change.
    for (const paneId of ids) if (!this.lastLive.has(paneId)) this.portsUnknown.add(paneId);
    this.lastLive = ids;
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
    if (entry.ports !== undefined) out.ports = entry.ports;
    const clip = this.livingClip(paneId);
    // A copy shows once its text is held, or it is known too large; never while it is read.
    if (clip !== undefined && (clip.text !== undefined || clip.tooLarge === true)) {
      out.clipboard = clip.tooLarge === true ? { id: clip.id, bytes: clip.bytes, at: clip.at, tooLarge: true } : { id: clip.id, bytes: clip.bytes, at: clip.at };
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
