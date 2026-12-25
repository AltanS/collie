// THE HOST NAME A PORT'S LINK MAY CARRY (ADR 0206, addendum "Counsel round"). A link `http://<name>:<port>` opens
// a program's port on a phone, so `<name>` must be THIS machine. `cfg.tailscaleHosts` holds the names a person
// pairs through, and one of them can be a reverse proxy on another machine: a link with that name would open
// another host's port. So a name from the list is used only once it is PROVEN: it resolves, and every address it
// resolves to is one that a network interface of this machine holds (loopback does not count: no other device
// reaches it). Until a name is proven, ports show with no link.
//
// WHAT THE BRIDGE KNOWS OF ITSELF. The bridge does not ask Tailscale for its own name: `collie start` reads
// `Self.DNSName` from `tailscale status --json` and puts it first in COLLIE_TAILSCALE_HOSTS, but an operator's own
// value wins and is never probed over, so the bridge cannot tell a name Tailscale gave from one a person typed.
// Every candidate therefore goes through the same lookup.
//
// OFF THE EVENT PATH. One check at start, then again every {@link LINK_HOST_RETRY_MS} while no name is proven,
// and every {@link LINK_HOST_RECHECK_MS} once one is. A snapshot reads {@link LinkHostProof.current}, a field; it
// never waits on a lookup. A lookup that has not answered in {@link LINK_HOST_LOOKUP_TIMEOUT_MS} proves nothing.
// Nothing here throws and nothing here logs.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { isConcreteTailnetIp, normalizeIpLiteral } from "./pane-signals-store.ts";

/** Which IP families a proven link host name resolved to, so a v4-only bind never links through an IPv6-only name. */
export interface LinkHostFamilies {
  readonly v4: boolean;
  readonly v6: boolean;
}

/** How soon a check runs again while no name is proven. */
export const LINK_HOST_RETRY_MS = 10 * 60 * 1000;
/** How soon a proven name is checked again. */
export const LINK_HOST_RECHECK_MS = 60 * 60 * 1000;
/** A lookup that has not answered after this long proves nothing. */
export const LINK_HOST_LOOKUP_TIMEOUT_MS = 5000;

const HOST_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export interface LinkHostDeps {
  /** The names to try, in order: the first proven one is used. */
  readonly names: readonly string[];
  /** Every address a name resolves to. A test passes a fake; the bridge {@link resolveAll}. */
  readonly resolve: (name: string) => Promise<readonly string[]>;
  /** This machine's interface addresses, normalised (`hostInterfaceAddresses` in bridge/server.ts). */
  readonly ownAddresses: () => ReadonlySet<string>;
  /** Runs `fn` once after `ms`; the answer cancels it. */
  readonly setTimer: (fn: () => void, ms: number) => () => void;
  /** The proven name or its resolved IP families changed. */
  readonly onChange?: () => void;
}

/** The dotted DNS names of `cfg.tailscaleHosts`, lower case, each once, with no port: the names worth a check. */
export function linkHostCandidates(hosts: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of hosts) {
    const host = raw.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
    if (HOST_NAME.test(host) && !/^[\d.]+$/.test(host) && !out.includes(host)) out.push(host);
  }
  return out;
}

/** Every address `name` resolves to, through the system resolver (`node:dns`), as plain strings. */
export async function resolveAll(name: string): Promise<readonly string[]> {
  const rows = await lookup(name, { all: true, verbatim: true });
  return rows.map((row) => row.address);
}

export class LinkHostProof {
  private proven: string | undefined;
  private provenFamilies: LinkHostFamilies | undefined;
  private cancel: (() => void) | null = null;
  private stopped = false;
  private started = false;

  constructor(private readonly deps: LinkHostDeps) {}

  /** The proven name, or undefined: then no port gets a link. Read on the snapshot path; never waits. */
  current(): string | undefined {
    return this.proven;
  }

  /** The IP families the proven name resolved to, or undefined while no name is proven. */
  families(): LinkHostFamilies | undefined {
    return this.provenFamilies;
  }

  /** The first check, now; a second call does nothing. Its answer comes later; nothing waits on it. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.check();
  }

  /** No further checks. The proven name stays as it is. */
  stop(): void {
    this.stopped = true;
    this.cancel?.();
    this.cancel = null;
  }

  /** One round: the first name that proves wins, and the next round is armed. Never throws. */
  async check(): Promise<void> {
    let found: string | undefined;
    let foundFamilies: LinkHostFamilies | undefined;
    for (const name of this.deps.names) {
      const families = await this.holds(name);
      if (families !== null) {
        found = name;
        foundFamilies = families;
        break;
      }
    }
    if (this.stopped) return;
    const changed =
      found !== this.proven ||
      foundFamilies?.v4 !== this.provenFamilies?.v4 ||
      foundFamilies?.v6 !== this.provenFamilies?.v6;
    if (changed) {
      this.proven = found;
      this.provenFamilies = foundFamilies;
      try {
        this.deps.onChange?.();
      } catch {
        // A listener's fault stays here.
      }
    }
    this.cancel?.();
    this.cancel = this.deps.setTimer(() => void this.check(), found === undefined ? LINK_HOST_RETRY_MS : LINK_HOST_RECHECK_MS);
  }

  /** The proven address families when every address `name` resolves to is a concrete non-loopback, non-link-local address this machine holds, else null. */
  private async holds(name: string): Promise<LinkHostFamilies | null> {
    const addresses = await this.resolveBounded(name);
    if (addresses.length === 0) return null;
    const own = new Set<string>();
    try {
      for (const rawOwn of this.deps.ownAddresses()) {
        const normalized = normalizeIpLiteral(rawOwn);
        if (normalized !== null && isConcreteTailnetIp(normalized)) own.add(normalized);
      }
    } catch {
      return null;
    }
    let v4 = false;
    let v6 = false;
    for (const raw of addresses) {
      const address = normalizeIpLiteral(raw);
      if (address === null || !isConcreteTailnetIp(address) || !own.has(address)) return null;
      const family = isIP(address);
      if (family === 4) v4 = true;
      else if (family === 6) v6 = true;
      else return null;
    }
    return v4 || v6 ? { v4, v6 } : null;
  }

  /** The addresses, or none when the lookup fails, throws or has not answered in time. */
  private resolveBounded(name: string): Promise<readonly string[]> {
    let work: Promise<readonly string[]>;
    try {
      work = this.deps.resolve(name);
    } catch {
      return Promise.resolve([]);
    }
    return new Promise((resolve) => {
      const cancel = this.deps.setTimer(() => resolve([]), LINK_HOST_LOOKUP_TIMEOUT_MS);
      const settle = (addresses: readonly string[]): void => {
        cancel();
        resolve(addresses);
      };
      void work.then(
        (addresses) => settle(Array.isArray(addresses) ? addresses : []),
        () => settle([]),
      );
    });
  }
}
