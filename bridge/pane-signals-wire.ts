// A CREW MEMBER'S PANE SIGNALS, READ AGAIN BY THE LEAD (ADR 0206). A member's snapshot carries its panes'
// `paneProgress`, `ports`, `lastBellAt` and `clipboard` as its own store made them. The bytes came from another
// machine, so the lead keeps each only in the shape its own store makes, and drops anything else: what an older
// member sends, which has none of them. bridge/crew/merge.ts `untagPane` calls these.

import { asJsonNumber, asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import type { JsonValue } from "./json.ts";
import { isProgressReportState, type PaneClipboardMark, type PanePort, type PaneProgressReport } from "./mux/pane-signals.ts";

/** At most this many ports per pane, as the Rex reader caps them. */
const MEMBER_PORTS_MAX = 64;
/** A copy's id as the store mints it: URL-safe base64, at most 64 characters. */
const COPY_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A link as the store builds it: `http://`, a DNS name, `:`, the port. */
const PORT_URL = /^http:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+):(\d{1,5})$/;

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

/** A member's ports: whole port numbers, each link kept only in the store's own shape and for its own port. */
export function memberPorts(value: JsonValue | undefined): PanePort[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: readonly JsonValue[] = value;
  const out: PanePort[] = [];
  for (const row of rows.slice(0, MEMBER_PORTS_MAX)) {
    const record = asJsonObject(row);
    const port = wholeIn(asJsonNumber(record?.port), 1, 65_535);
    if (port === undefined) continue;
    const url = asJsonString(record?.url);
    const link = url === undefined ? null : PORT_URL.exec(url.toLowerCase());
    out.push(link !== null && Number(link[2]) === port ? { port, url: `http://${link[1]!}:${String(port)}` } : { port });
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
