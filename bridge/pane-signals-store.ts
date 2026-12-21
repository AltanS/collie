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
//   • ports: a port and a link the bridge built from its own tailnet name and the integer. Ports bound
//     only to loopback are dropped; the address otherwise decides only whether there is a link, and it
//     and the pid never leave this file.
//   • a copy: its text, at most {@link CLIPBOARD_MAX_BYTES}, for {@link CLIPBOARD_KEEP_MS}, under an id
//     made here from a CSPRNG. The phone learns the id, the size and the time; the text leaves only
//     through the clipboard route, to a paired device that may write to the pane.
//   • a bell and a notification are not kept: the store hands each to its listener (the activity ledger,
//     the push) and forgets it.
//
// NOTHING HERE LOGS, and no method returns program text except {@link PaneSignalStore.clipboardText} and the
// notification listener, whose callers are the clipboard route and bridge/pane-notify.ts.

import { randomBytes } from "node:crypto";
import { isIP } from "node:net";

import type { LinkHostFamilies } from "./link-host.ts";
import type { MuxListenPort, MuxPortList, PaneClipboardMark, PanePort, PaneProgressReport, PaneSignal, PaneSignalKind } from "./mux/pane-signals.ts";

/** A progress report with no newer one is dropped after this long (the lead's rule, 2026-12-04). */
export const PROGRESS_STALE_MS = 15 * 60 * 1000;

/** The largest copy the bridge keeps the text of, in UTF-8 bytes. A larger one is marked `tooLarge`, with no text. */
export const CLIPBOARD_MAX_BYTES = 256 * 1024;

/** How long a copy's text is kept, in memory only. After this its id answers "gone". */
export const CLIPBOARD_KEEP_MS = 10 * 60 * 1000;

/** The most text all kept copies together may hold, in UTF-8 bytes: past it the oldest copies go first. */
export const CLIPBOARD_TOTAL_MAX_BYTES = 8 * 1024 * 1024;

/** At most this many ports per pane, the lowest numbers first (the crew reader keeps the same number). */
export const PANE_PORTS_MAX = 64;

/** A pane's bell stamps the activity ledger at most once in this long. */
export const BELL_STAMP_MS = 1000;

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

/** No tailnet: every non-loopback port is listed, none gets a link. */
export const NO_TAILNET: Tailnet = { addresses: new Set() };

const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const IPV6_ZONE = /^[a-z0-9._-]+$/i;

/**
 * Normalize a literal IPv4 or IPv6 address to canonical form: validate via `isIP`, strip a valid IPv6
 * zone id (`%utun4`), canonicalize IPv6 compression (`::01` -> `::1`), and unwrap any IPv4-mapped IPv6
 * (`::ffff:100.x.y.z`, `0:0:0:0:0:ffff:6465:203` -> `100.x.y.z`). Returns null for invalid inputs.
 */
export function normalizeIpLiteral(address: string): string | null {
  const trimmed = address.trim().toLowerCase();
  if (trimmed === "") return null;
  const pct = trimmed.indexOf("%");
  let base = trimmed;
  let family: number;
  if (pct >= 0) {
    const zone = trimmed.slice(pct + 1);
    if (!IPV6_ZONE.test(zone)) return null;
    base = trimmed.slice(0, pct);
    family = isIP(base);
    if (family !== 6) return null;
  } else {
    family = isIP(base);
    if (family === 0) return null;
  }
  if (family === 4) return base;
  let canonical: string;
  try {
    canonical = new URL(`http://[${base}]`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (mapped !== null) {
    const hi = Number.parseInt(mapped[1]!, 16);
    const lo = Number.parseInt(mapped[2]!, 16);
    return `${String((hi >> 8) & 0xff)}.${String(hi & 0xff)}.${String((lo >> 8) & 0xff)}.${String(lo & 0xff)}`;
  }
  return canonical;
}

/** Whether a canonical IP literal is loopback (`127.0.0.0/8` or `::1`; all mapped/expanded forms already unwrap). */
function isLoopbackIp(plain: string): boolean {
  return plain === "::1" || plain.startsWith("127.");
}

/**
 * Whether a canonical IPv6 literal is link-local (`fe80::/10`): link-local addresses are scoped to one
 * interface, so stripping their zone id cannot safely match them across interfaces or produce a tailnet link.
 */
function isLinkLocalIpv6(plain: string): boolean {
  return /^fe[89ab][0-9a-f]:/.test(plain);
}

/** Whether a canonical IP literal is eligible as a tailnet bind/address (neither loopback nor IPv6 link-local). */
export function isTailnetEligibleIp(plain: string): boolean {
  return !isLoopbackIp(plain) && !isLinkLocalIpv6(plain);
}

/** Whether a canonical IP literal is a concrete tailnet host address (neither loopback, link-local, nor wildcard). */
export function isConcreteTailnetIp(plain: string): boolean {
  return isTailnetEligibleIp(plain) && plain !== "0.0.0.0" && plain !== "::";
}

/**
 * The tailnet facts from `cfg.tailscaleHosts` (`host.tailnet.ts.net,100.64.0.1,[fd7a::1]`, each perhaps with a
 * `:port`). The first entry that is a dotted DNS name is the name; concrete non-loopback, non-link-local IP
 * literals are the addresses.
 */
export function tailnetOf(hosts: readonly string[]): Tailnet {
  let name: string | undefined;
  const addresses = new Set<string>();
  for (const raw of hosts) {
    const host = raw.trim();
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
    if (bracketed !== null) {
      const ip = normalizeIpLiteral(bracketed[1]!);
      if (ip !== null && isConcreteTailnetIp(ip)) addresses.add(ip);
      continue;
    }
    const bare = host.replace(/:\d+$/, "");
    const ip = bare.includes(":") ? normalizeIpLiteral(host) : normalizeIpLiteral(bare);
    if (ip !== null) {
      if (isConcreteTailnetIp(ip)) addresses.add(ip);
      continue;
    }
    const dns = bare.replace(/\.$/, "");
    if (name === undefined && HOST_NAME.test(dns) && !/^[\d.]+$/.test(dns)) name = dns.toLowerCase();
  }
  return name === undefined ? { addresses } : { name, addresses };
}

/** Which IP families a canonical bind address answers on the tailnet: every interface, or one of this machine's tailnet addresses. */
function reachableFamilies(plain: string | null, tailnet: Tailnet): LinkHostFamilies {
  if (plain === null || !isTailnetEligibleIp(plain)) return { v4: false, v6: false };
  if (plain === "::") return { v4: true, v6: true };
  if (plain === "0.0.0.0") return { v4: true, v6: false };
  if (!tailnet.addresses.has(plain)) return { v4: false, v6: false };
  const family = isIP(plain);
  return { v4: family === 4, v6: family === 6 };
}

/** Infer reachable families from `tailnet.addresses` when no explicit DNS proof families are supplied. */
function familiesOfTailnet(tailnet: Tailnet): LinkHostFamilies {
  let v4 = false;
  let v6 = false;
  for (const raw of tailnet.addresses) {
    const ip = normalizeIpLiteral(raw);
    if (ip === null || !isConcreteTailnetIp(ip)) continue;
    const family = isIP(ip);
    if (family === 4) v4 = true;
    else if (family === 6) v6 = true;
  }
  return v4 || v6 ? { v4, v6 } : { v4: true, v6: true };
}

/** One port the store keeps: the number, and which IP families its binds answer on the tailnet. The address ends here. */
interface PortRow {
  readonly port: number;
  readonly v4: boolean;
  readonly v6: boolean;
}

/**
 * One list as the store keeps it: one row per port number (an IPv4 and an IPv6 bind of the same port are one),
 * tracking which IP families answer on the tailnet. A socket the bridge's own process holds is left out first,
 * and a port whose every remaining bind is provably loopback (`127.0.0.0/8`, `::1`, or IPv4-mapped loopback) is
 * dropped (ADR 0209, superseding ADR 0206 in part; issue 915). Any non-loopback bind, including link-local or an
 * unparseable address (fail-open, unlinked), keeps the port. Exposed rows are filtered before sorting and capping
 * at {@link PANE_PORTS_MAX}, the lowest numbers. The address and the pid end here.
 */
function portRows(list: readonly MuxListenPort[], tailnet: Tailnet, ownPid: number): PortRow[] {
  const open = new Map<number, { v4: boolean; v6: boolean; exposed: boolean }>();
  for (const entry of list) {
    if (entry.pid === ownPid) continue;
    const prev = open.get(entry.port) ?? { v4: false, v6: false, exposed: false };
    const plain = normalizeIpLiteral(entry.address);
    const loopbackProven = plain !== null && isLoopbackIp(plain);
    const reach = reachableFamilies(plain, tailnet);
    open.set(entry.port, { v4: prev.v4 || reach.v4, v6: prev.v6 || reach.v6, exposed: prev.exposed || !loopbackProven });
  }
  return [...open.entries()]
    .filter(([, row]) => row.exposed)
    .toSorted(([a], [b]) => a - b)
    .slice(0, PANE_PORTS_MAX)
    .map(([port, reach]) => ({ port, v4: reach.v4, v6: reach.v6 }));
}

/** The rows as the phone sees them: a link `http://<name>:<port>` when the proven name resolves to a family the bind answers. */
function shownPorts(rows: readonly PortRow[], name: string | undefined, families: LinkHostFamilies | undefined): PanePort[] {
  return rows.map((row) => {
    if (name === undefined || families === undefined) return { port: row.port };
    const matches = (row.v4 && families.v4) || (row.v6 && families.v6);
    return matches ? { port: row.port, url: `http://${name}:${String(row.port)}` } : { port: row.port };
  });
}

/** The ports the phone sees of one list, with `tailnet.name` as the link's host ({@link portRows}). */
export function panePorts(list: readonly MuxListenPort[], tailnet: Tailnet, ownPid: number, families?: LinkHostFamilies): PanePort[] {
  return shownPorts(portRows(list, tailnet, ownPid), tailnet.name, families ?? familiesOfTailnet(tailnet));
}

/** Calls `fn`, and swallows what it throws: a listener's fault never leaves the store's event path. */
function quietly(fn: () => void): void {
  try {
    fn();
  } catch {
    // Nothing is logged: the listener's arguments can be program text.
  }
}

export interface PaneSignalDeps {
  /** The clock. A test passes its own, so no rule waits on a real one. */
  readonly now: () => number;
  /** The kinds the adapter declares. A signal of any other kind is dropped. */
  readonly kinds: readonly PaneSignalKind[];
  /** An opaque id for a copy. A CSPRNG in the bridge; a counter in a test. */
  readonly mintId?: () => string;
  /** This machine on the tailnet: its addresses decide whether a bind is reachable. None: no port gets a link. */
  readonly tailnet?: Tailnet;
  /**
   * The host name a port's link is built from, read at each snapshot: the name the bridge PROVED to be this
   * machine (bridge/link-host.ts), or undefined, and then no port gets a link. Absent: `tailnet.name` (tests).
   */
  readonly linkName?: () => string | undefined;
  /**
   * Which IP families {@link linkName} resolved to (`LinkHostProof.families()`), so an IPv4-only bind is not
   * linked through an IPv6-only DNS name. Absent: inferred from `tailnet.addresses`.
   */
  readonly linkFamilies?: () => LinkHostFamilies | undefined;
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
  ports?: readonly PortRow[];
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
  private readonly linkName: () => string | undefined;
  private readonly linkFamilies: () => LinkHostFamilies | undefined;
  /** Panes whose port list the store has not read yet: new ones, and all of them after the watch went down. */
  private readonly portsUnknown = new Set<string>();
  /** Per pane, a count of the port lists taken: a seed read that started before a newer list is not taken. */
  private readonly portsStamps = new Map<string, number>();
  /** Per pane, when its bell last stamped the ledger. */
  private readonly bellStamps = new Map<string, number>();
  /** Who hears of a pane whose row changed off the event path (an evicted copy, a new link name). */
  private changed: (paneId: string) => void = () => undefined;

  constructor(deps: PaneSignalDeps) {
    this.kinds = new Set(deps.kinds);
    this.now = deps.now;
    this.tailnet = deps.tailnet ?? NO_TAILNET;
    this.ownPid = deps.ownPid ?? -1;
    this.onBell = deps.onBell ?? (() => undefined);
    this.quiet = deps.quiet ?? (() => false);
    this.onNotification = deps.onNotification ?? (() => undefined);
    this.mintId = deps.mintId ?? mintClipboardId;
    this.linkName = deps.linkName ?? (() => this.tailnet.name);
    this.linkFamilies = deps.linkFamilies ?? (() => familiesOfTailnet(this.tailnet));
  }

  /** The wrapper's poke for a pane whose row changed off the event path. One listener; a later one replaces it. */
  listen(changed: (paneId: string) => void): void {
    this.changed = changed;
  }

  private tell(paneId: string): void {
    quietly(() => this.changed(paneId));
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
        // Handed on and forgotten: nothing on the pane's row changes. A throw in the push stays here.
        quietly(() => this.onNotification(paneId, signal.title, signal.body));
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
    // A value that is no finite number is dropped here too, not only at the parser: the state stays.
    const report: PaneProgressReport =
      signal.value === undefined || !Number.isFinite(signal.value) ? { state: signal.state } : { state: signal.state, value: Math.round(Math.min(100, Math.max(0, signal.value))) };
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
    this.fitCopies(paneId);
    return true;
  }

  /**
   * All kept copies together hold at most {@link CLIPBOARD_TOTAL_MAX_BYTES} of text: past it, the oldest copies
   * of OTHER panes go first, each pane told. `paneId`'s own copy is the newest, and one copy is at most
   * {@link CLIPBOARD_MAX_BYTES}, so it always fits.
   */
  private fitCopies(paneId: string): void {
    const held: { readonly paneId: string; readonly at: number; readonly bytes: number }[] = [];
    let total = 0;
    for (const [id, entry] of this.panes) {
      const clip = entry.clipboard;
      if (clip?.text === undefined) continue;
      total += clip.bytes;
      if (id !== paneId) held.push({ paneId: id, at: clip.at, bytes: clip.bytes });
    }
    for (const oldest of held.toSorted((a, b) => a.at - b.at)) {
      if (total <= CLIPBOARD_TOTAL_MAX_BYTES) return;
      const entry = this.panes.get(oldest.paneId);
      if (entry === undefined) continue;
      delete entry.clipboard;
      total -= oldest.bytes;
      this.tell(oldest.paneId);
    }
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
    if (clip.text !== undefined) this.fitCopies(paneId);
    return true;
  }

  /** The read for copy `id` failed: the copy goes, as if there had been none. Returns whether it went. */
  dropClipboard(paneId: string, id: string): boolean {
    const entry = this.panes.get(paneId);
    if (entry?.clipboard?.id !== id) return false;
    delete entry.clipboard;
    return true;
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
    // At most one stamp per pane in {@link BELL_STAMP_MS}: a program that rings in a loop costs one write a second.
    const at = this.now();
    const last = this.bellStamps.get(paneId);
    if (last !== undefined && at - last < BELL_STAMP_MS) return false;
    this.bellStamps.set(paneId, at);
    quietly(() => this.onBell(paneId));
    return true;
  }

  /**
   * A pane's whole port list (an event, or a read the wrapper made for a pane it had no list of). It replaces
   * the last; `unsupported` (the program ended) and an empty list clear it. `seededAt` is the
   * {@link portsStamp} a seed read started at: a list taken since then is newer, and the seed's is dropped.
   */
  takePorts(paneId: string, list: MuxPortList, seededAt?: number): boolean {
    if (!this.kinds.has("ports")) return false;
    const stamp = this.portsStamp(paneId);
    if (seededAt !== undefined && seededAt !== stamp) return false;
    this.portsStamps.set(paneId, stamp + 1);
    this.portsUnknown.delete(paneId);
    const entry = this.entry(paneId);
    const before = JSON.stringify(entry.ports ?? []);
    const rows = list.status === "unsupported" ? [] : portRows(list.ports, this.tailnet, this.ownPid);
    if (rows.length === 0) delete entry.ports;
    else entry.ports = rows;
    return JSON.stringify(rows) !== before;
  }

  /** How many port lists the pane has taken: a seed read passes it back to {@link takePorts}. */
  portsStamp(paneId: string): number {
    return this.portsStamps.get(paneId) ?? 0;
  }

  /** The panes whose port list is worth one read now; each is named once until the watch goes down again. */
  takePortsUnknown(): string[] {
    if (!this.kinds.has("ports")) return [];
    const ids = [...this.portsUnknown];
    this.portsUnknown.clear();
    return ids;
  }

  /** A seed read of the pane's list failed or timed out: the pane is named again at the next snapshot. */
  portsStillUnknown(paneId: string): void {
    if (this.kinds.has("ports") && this.lastLive.has(paneId)) this.portsUnknown.add(paneId);
  }

  /** The link name or its proven families may have changed (bridge/link-host.ts): every pane with a reachable port is told. */
  relink(): void {
    for (const [paneId, entry] of this.panes) if (entry.ports?.some((row) => row.v4 || row.v6) === true) this.tell(paneId);
  }

  private entry(paneId: string): PaneEntry {
    const found = this.panes.get(paneId);
    if (found !== undefined) return found;
    const made: PaneEntry = {};
    this.panes.set(paneId, made);
    return made;
  }

  /** The watch went down: anything a missed signal could have ended is dropped. Returns the panes whose row changed. */
  streamDown(): string[] {
    const dropped: string[] = [];
    for (const [paneId, entry] of this.panes) {
      if (entry.progress === undefined) continue;
      delete entry.progress;
      dropped.push(paneId);
    }
    // A port list missed while the watch was down is read again once the panes are seen.
    this.lastLive.forEach((paneId) => this.portsUnknown.add(paneId));
    return dropped;
  }

  /** When the next fact expires (epoch ms, the first moment it is past its time), or undefined when none will. */
  nextExpiry(): number | undefined {
    let next: number | undefined;
    for (const entry of this.panes.values()) {
      const progress = entry.progress === undefined ? undefined : entry.progress.at + PROGRESS_STALE_MS + 1;
      const copy = entry.clipboard === undefined ? undefined : entry.clipboard.at + CLIPBOARD_KEEP_MS + 1;
      for (const at of [progress, copy]) if (at !== undefined && (next === undefined || at < next)) next = at;
    }
    return next;
  }

  /** Drops every fact past its time now. Returns the panes whose row changed. */
  expire(): string[] {
    const at = this.now();
    const changed: string[] = [];
    for (const [paneId, entry] of this.panes) {
      let dropped = false;
      if (entry.progress !== undefined && at - entry.progress.at > PROGRESS_STALE_MS) {
        delete entry.progress;
        dropped = true;
      }
      if (entry.clipboard !== undefined && at - entry.clipboard.at > CLIPBOARD_KEEP_MS) {
        delete entry.clipboard;
        dropped = true;
      }
      if (dropped) changed.push(paneId);
    }
    return changed;
  }

  /** The pane ids of the newest snapshot. */
  private lastLive = new Set<string>();

  /** The newest snapshot's panes: a pane that went takes all it had with it. */
  reconcile(live: readonly SignalPane[]): void {
    const ids = new Set(live.map((pane) => pane.paneId));
    for (const paneId of this.panes.keys()) if (!ids.has(paneId)) this.panes.delete(paneId);
    for (const paneId of this.portsUnknown) if (!ids.has(paneId)) this.portsUnknown.delete(paneId);
    for (const paneId of this.bellStamps.keys()) if (!ids.has(paneId)) this.bellStamps.delete(paneId);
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
    if (entry.ports !== undefined) out.ports = shownPorts(entry.ports, this.linkName(), this.linkFamilies());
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
