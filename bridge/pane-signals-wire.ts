// A CREW MEMBER'S PANE SIGNALS, READ AGAIN BY THE LEAD (ADR 0206). A member's snapshot carries its panes'
// `paneProgress`, `ports`, `lastBellAt` and `clipboard` as its own store made them. The bytes came from another
// machine, so the lead keeps each only in the shape its own store makes, and drops anything else: what an older
// member sends, which has none of them. bridge/crew/merge.ts `untagPane` calls these.
//
// THE LEAD KEEPS NO TEXT A MEMBER WROTE. A port's link is the member's claim that the port is reachable on its
// tailnet, and nothing more: the lead keeps that one bit and builds the link itself from the member host it dials
// (the trust store's address for the member, {@link linkHostOf}). A member whose address names no DNS host (an IP
// literal, loopback) gets no link at all.
//
// AND A MEMBER SENDS THE TWO FIELDS AN OLDER LEAD WOULD LEAK ONLY TO A LEAD THAT READS THEM. A lead from before
// this feature copies a member's unknown pane fields through and has no client strip, so its phone would get the
// member's own `url` unchecked and its client tokens the `clipboard` mark. The lead states `paneSignals` in its
// `X-Crew-Lead-Reads` numbers (bridge/crew/lead-reads.ts); a member answering a lead that does not
// ({@link withoutLeadUnsafeSignals}) sends no `clipboard` and no port `url`.

import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import type { JsonValue } from "./json.ts";
import { isProgressReportState, type PaneClipboardMark, type PanePort, type PaneProgressReport } from "./mux/pane-signals.ts";

/** At most this many ports per pane, as the Rex reader caps them. */
const MEMBER_PORTS_MAX = 64;
/** A copy's id as the store mints it: URL-safe base64, at most 64 characters. */
const COPY_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A DNS host name: labels of letters, digits and inner hyphens, at least one letter somewhere. */
const DNS_HOST = /^(?=.*[a-z])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/** The `X-Crew-Lead-Reads` name a lead states when it reads the pane signals (bridge/crew/lead-reads.ts). */
export const CREW_PANE_SIGNALS_FIELD = "paneSignals";
/** The number this build's lead states for it. */
export const PANE_SIGNALS_READ_VERSION = 1;

/**
 * The host the lead dials for a member, from the trust store's address (`host:port`, `[v6]:port`, or a URL), as a
 * DNS name the lead may put in a link. Null for an IP literal, `localhost`, or anything it cannot read.
 */
export function linkHostOf(address: string): string | null {
  const bare = address.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/\/.*$/, "");
  if (bare.startsWith("[")) return null;
  const host = bare.replace(/:\d+$/, "").replace(/\.$/, "");
  if (host === "localhost" || !DNS_HOST.test(host) || /^[\d.]+$/.test(host)) return null;
  return host;
}

function wholeIn(value: number | undefined, low: number, high: number): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= low && value <= high ? value : undefined;
}

/** A member's progress: a known state word and a whole percent 0 to 100, or nothing. */
export function memberPaneProgress(value: JsonValue | undefined): PaneProgressReport | undefined {
  const record = asJsonObject(value);
  const state = asJsonString(record?.state);
  if (state === undefined || !isProgressReportState(state)) return undefined;
  const percent = wholeIn(asJsonNumber(record?.value), 0, 100);
  return percent === undefined || state === "indeterminate" ? { state } : { state, value: percent };
}

/**
 * A member's ports: whole port numbers. A row the member marked reachable (it carries a `url`, whatever its text)
 * gets a link the lead builds from `linkHost`, the member host the lead dials; with no such host, no row gets one.
 */
export function memberPorts(value: JsonValue | undefined, linkHost: string | null): PanePort[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: readonly JsonValue[] = value;
  const out: PanePort[] = [];
  for (const row of rows.slice(0, MEMBER_PORTS_MAX)) {
    const record = asJsonObject(row);
    const port = wholeIn(asJsonNumber(record?.port), 1, 65_535);
    if (port === undefined) continue;
    const reachable = asJsonString(record?.url) !== undefined;
    out.push(reachable && linkHost !== null ? { port, url: `http://${linkHost}:${String(port)}` } : { port });
  }
  return out.length === 0 ? undefined : out;
}

/** A member's bell time: a finite, positive number of milliseconds. */
export function memberBellAt(value: JsonValue | undefined): number | undefined {
  const at = asJsonNumber(value);
  return at !== undefined && Number.isFinite(at) && at > 0 ? at : undefined;
}

/** A member's copy mark: the store's id shape, a whole size, a time, and `tooLarge` only as `true`. */
export function memberClipboard(value: JsonValue | undefined): PaneClipboardMark | undefined {
  const record = asJsonObject(value);
  const id = asJsonString(record?.id);
  const bytes = wholeIn(asJsonNumber(record?.bytes), 0, Number.MAX_SAFE_INTEGER);
  const at = memberBellAt(record?.at);
  if (id === undefined || !COPY_ID.test(id) || bytes === undefined || at === undefined) return undefined;
  return record?.tooLarge === true ? { id, bytes, at, tooLarge: true } : { id, bytes, at };
}

// ── What a member sends a lead that does not read the pane signals ───────────

/** Whether the lead's `X-Crew-Lead-Reads` numbers include the pane signals. Absent or garbage is no. */
export function leadReadsPaneSignals(reads: ReadonlyMap<string, number> | null): boolean {
  return (reads?.get(CREW_PANE_SIGNALS_FIELD) ?? 0) >= PANE_SIGNALS_READ_VERSION;
}

/** The pane fields this file holds back from a lead that does not read them. */
interface LeadUnsafeFields {
  clipboard?: PaneClipboardMark;
  ports?: readonly PanePort[];
}

/** A row with no `clipboard` and no port `url`, or the same object when it carries neither. */
function withoutLeadUnsafeOf<T extends LeadUnsafeFields>(row: T): T {
  const linked = row.ports?.some((port) => port.url !== undefined) === true;
  if (row.clipboard === undefined && !linked) return row;
  const { clipboard: _copy, ports, ...rest } = row;
  const bare = ports?.map((port) => ({ port: port.port }));
  // SAFETY: `rest` is `row` less two optional fields of T, and `ports` goes back in the same element shape less
  // its optional `url`, so the result is still a T.
  return (bare === undefined ? rest : { ...rest, ports: bare }) as T;
}

/**
 * A member's crew snapshot as it leaves for a lead that does not read the pane signals: no pane carries a
 * `clipboard` mark, and no port carries a `url`. Progress, the bell time and the port numbers stay: an older
 * lead passes them through, and none of them is text a program wrote.
 */
export function withoutLeadUnsafeSignals<B extends { agents: readonly LeadUnsafeFields[]; shellPanes: readonly LeadUnsafeFields[] }>(body: B): B {
  return { ...body, agents: body.agents.map(withoutLeadUnsafeOf), shellPanes: body.shellPanes.map(withoutLeadUnsafeOf) };
}
