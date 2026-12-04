import { asJsonNumber, asJsonString } from "@/lib/json";
import type { AgentView, PanePort } from "@/lib/types";

// THE PANE SIGNALS, READ FOR DRAWING (ADR 0206). A program in a pane may tell its terminal a progress, the
// ports it listens on, and that it copied text. The bridge keeps and caps each one, but a crew member's pane
// arrives as that machine sent it, so a field of the wrong shape reads as absent here and nothing is drawn
// from half a shape. Nothing in this file knows a multiplexer: a signal shows because its field is on the pane.

/** A progress the pane reports, ready to draw. `value` is 0 to 100, or null when the program gave no number. */
export interface SignalProgress {
  state: "set" | "indeterminate" | "pause" | "error";
  value: number | null;
}

/** The pane's progress, or null when it reports none or the report is not one the bridge would have kept. */
export function paneSignalProgress(pane: Pick<AgentView, "paneProgress">): SignalProgress | null {
  const report = pane.paneProgress;
  if (report === undefined || report === null) return null;
  const given = asJsonNumber(report.value);
  const value = given === undefined || given < 0 || given > 100 ? null : given;
  switch (report.state) {
    case "set":
    case "pause":
    case "error":
      return { state: report.state, value };
    case "indeterminate":
      return { state: "indeterminate", value: null };
    default:
      return null;
  }
}

/** A progress that carries a number: the text a row and the pane view say beside the bar, as a whole percent. */
export function signalPercent(progress: SignalProgress | null): number | null {
  return progress === null || progress.value === null ? null : Math.round(progress.value);
}

/** Whether an address may be a link: `http://` or `https://` and nothing else (never `javascript:`, `data:` or a bare host). */
export function isWebUrl(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

/** One port to draw. `url` is the bridge's own address for a bind the phone can reach, and absent for a local one. */
export interface ShownPort {
  port: number;
  url?: string;
}

/** The pane's listening ports in port order. A `url` that is not an http or https address is dropped: that chip is local. */
export function paneSignalPorts(pane: Pick<AgentView, "ports">): ShownPort[] {
  const list: readonly (PanePort | null | undefined)[] = Array.isArray(pane.ports) ? pane.ports : [];
  const shown = new Map<number, ShownPort>();
  for (const entry of list) {
    const port = asJsonNumber(entry?.port);
    if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const url = asJsonString(entry?.url);
    const known = shown.get(port);
    // A port twice keeps the entry that can be opened.
    if (known?.url !== undefined) continue;
    shown.set(port, url !== undefined && isWebUrl(url) ? { port, url } : { port });
  }
  return [...shown.values()].toSorted((a, b) => a.port - b.port);
}

/**
 * The copy a pane holds: the bridge's id for it, its size in bytes (absent when the mark has no usable number), and
 * whether it is over the cap (nothing to fetch). Null when none.
 */
export interface ShownCopy {
  id: string;
  tooLarge: boolean;
  bytes?: number;
}

export function paneSignalCopy(pane: Pick<AgentView, "clipboard">): ShownCopy | null {
  const mark = pane.clipboard;
  if (mark === undefined || mark === null) return null;
  const id = asJsonString(mark.id);
  if (id === undefined || id === "") return null;
  const bytes = asJsonNumber(mark.bytes);
  const shown: ShownCopy = { id, tooLarge: mark.tooLarge === true };
  if (bytes !== undefined && Number.isFinite(bytes) && bytes >= 0) shown.bytes = bytes;
  return shown;
}
