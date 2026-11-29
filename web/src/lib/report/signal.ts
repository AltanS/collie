// The trouble signal (M86 spec 05): when the phone shows one of its two trouble cards, "Cannot read a
// dialog" or "Send not landing", it tells the bridge it talks to, once, and the bridge's next daily
// ping carries the count. The signal holds four names: which card, the agent program, its version and
// the multiplexer; a dialog signal may add `screen`, the short hash of the dialog's key-hint row
// (lib/report/screen.ts), and `outline`, the short hash of the dialog's skeleton of row classes and
// interface words (lib/report/outline.ts); a send signal may add `stage`, one closed reason code
// (lib/report/trouble.ts `TROUBLE_STAGES`). Never a pane id, a host name, a path, a request id, the
// screen itself, a row with the person's text, or what was typed.
//
// THE NAMES ARE THE REPORT'S OWN. The agent program and its version come from {@link harnessOf}, the
// same rule the report sheet titles its issue with (lib/report/body.ts), over the same two reads the
// sheet makes (the pane's send receipts and `GET /api/report/context`); with no receipt that names a
// version, the version is the context's `harnessVersion`, the bridge's own read of the binary. The
// multiplexer is that context's `mux`, and on a crew member's pane the member's own, from the lead's
// `/api/config` for that host. A harness is data here, never a branch.
//
// FIRE AND FORGET. One request per card instance or per streak, and at most one per kind, pane and UTC
// day on this device (once.ts), because a card that re-mounts is the same trouble. Never retried; a
// failed read or a failed send is dropped. With the count off on the bridge, the bridge drops it too.
// This file is pure; the one request is `signalTrouble` in store.ts.

import type { SendReceiptRow } from "../surface/send";
import type { ReportContext } from "./context";
import { SCREEN_HASH } from "./screen";
import { troubleStage } from "./trouble";

/** Which trouble card showed. */
export type TroubleKind = "dialog" | "send";

/** The body of `POST /api/telemetry/trouble`, exactly. */
export interface TroubleSignal {
  readonly kind: TroubleKind;
  readonly harness: string;
  readonly version: string | null;
  readonly mux: string;
  /** A dialog signal's screen hash, 8 lower-case hex characters. Absent on a send signal and when the row did not look like key hints. */
  readonly screen?: string;
  /** A dialog signal's outline hash (lib/report/outline.ts), 8 lower-case hex characters. Absent on a send signal and when the card had no rows. */
  readonly outline?: string;
  /** A send signal's stage, one of `TROUBLE_STAGES` (lib/report/trouble.ts). Absent on a dialog signal and when the streak's newest send named none. */
  readonly stage?: string;
}

const HARNESS_WORD = /^[a-z0-9-]{1,24}$/;
/** The multiplexer is a plain word in the same shape, the bridge's own name for it. No list: the frontend reads capabilities, never a name. */
const MUX_WORD = /^[a-z0-9-]{1,24}$/;
const VERSION_WORD = /^v?\d+(\.\d+){1,3}([-+][0-9A-Za-z.+-]+)?$/;
const VERSION_MAX = 40;

/** Whether a value is a hash in the 8 hex shape `screen` and `outline` share. */
const isHash = (value: string | null | undefined): value is string => value !== null && value !== undefined && SCREEN_HASH.test(value);

/** The report's words for "no agent" (no pane) and "a plain shell": both count as `other`. */
const NOT_AN_AGENT: ReadonlySet<string> = new Set(["no pane", "shell"]);

/**
 * The signal, cleaned to the shape the bridge accepts. The harness word is lower case, digits and
 * dashes, at most 24 characters, else `other`; the version looks like one and is at most 40
 * characters, else null; the multiplexer word (the bridge's own, passed through) has the same shape, else `other`. The
 * screen and outline hashes ride a `dialog` signal only, and only in their shape; the stage rides a `send`
 * signal only, and only as a word of the closed list; otherwise the key is absent. Null for a kind that is
 * neither card. Pure.
 */
export function troubleSignal(a: {
  readonly kind: string;
  readonly harness: string | null | undefined;
  readonly version: string | null | undefined;
  readonly mux: string | null | undefined;
  readonly screen?: string | null | undefined;
  readonly outline?: string | null | undefined;
  readonly stage?: string | null | undefined;
}): TroubleSignal | null {
  if (a.kind !== "dialog" && a.kind !== "send") return null;
  const word = a.harness?.trim().toLowerCase() ?? "";
  const harness = NOT_AN_AGENT.has(word) || !HARNESS_WORD.test(word) ? "other" : word;
  const raw = a.version?.trim() ?? "";
  const version = raw.length <= VERSION_MAX && VERSION_WORD.test(raw) ? raw : null;
  const muxWord = a.mux?.trim().toLowerCase() ?? "";
  const mux = MUX_WORD.test(muxWord) ? muxWord : "other";
  const signal: TroubleSignal = { kind: a.kind, harness, version, mux };
  if (a.kind === "send") {
    const stage = troubleStage(a.stage);
    return stage === null ? signal : { ...signal, stage };
  }
  const withScreen: TroubleSignal = isHash(a.screen) ? { ...signal, screen: a.screen } : signal;
  return isHash(a.outline) ? { ...withScreen, outline: a.outline } : withScreen;
}

// ── The report's own facts ───────────────────────────────────────────────────

/** The report's word for a receipt's or a context's harness: `no pane` with none, `shell` for a plain one. */
export function harnessWord(harness: string | null | undefined): string {
  if (harness === null || harness === undefined) return "no pane";
  return harness === "" ? "shell" : harness;
}

/** Which agent a report is about, and its version. */
export interface HarnessFacts {
  readonly harness: string;
  readonly version: string | null;
}

/** What {@link harnessOf} reads: the sends newest first, the bridge's context, and the dialog card's agent. */
export interface HarnessSources {
  readonly sends: readonly Pick<SendReceiptRow, "harness" | "version">[];
  readonly context: Pick<ReportContext, "harness" | "harnessVersion"> | null;
  readonly dialog?: { readonly agent: string } | undefined;
}

/**
 * The newest receipt names the harness and its version; the context names the pane's agent when none
 * does, and the unread-dialog card's adapter when the context did not answer. When no receipt names a
 * version, the context's `harnessVersion` fills it, but only for the agent the context names: a
 * receipt from another agent on the same pane keeps its null.
 */
export function harnessOf(input: HarnessSources): HarnessFacts {
  const newest = input.sends[0];
  const known = input.context?.harnessVersion ?? null;
  if (newest !== undefined) {
    const harness = harnessWord(newest.harness);
    const sameAgent = input.context !== null && harnessWord(input.context.harness) === harness;
    return { harness, version: newest.version ?? (sameAgent ? known : null) };
  }
  if (input.context !== null && input.context.harness !== null) return { harness: harnessWord(input.context.harness), version: known };
  return { harness: harnessWord(input.context?.harness ?? input.dialog?.agent), version: null };
}

/** The sends a report lists: the streak's own when the card named them and they are still there, else all. */
export function reportedSends(rows: readonly SendReceiptRow[], requestIds: readonly string[] | undefined): SendReceiptRow[] {
  if (requestIds === undefined || requestIds.length === 0) return [...rows];
  const named = rows.filter((row) => requestIds.includes(row.requestId));
  return named.length > 0 ? named : [...rows];
}
