// THE EVENTS ROUTE OVER HTTP (M109 spec 02). `GET /api/events?after=<cursor>&wait=<seconds>` is a thin HTTP
// face of the operation table's `events` row (bridge/api/operations.ts): the same cursor, the same event
// shapes (bridge/api/event-wire.ts), the same `wait` of 0 to 25 seconds, the same `gap` and `reset` markers
// for a cursor that is too old. This file does not copy the row: it builds the one thing the row needs from
// its caller, an {@link OperationContext}, and runs the row.
//
// WHAT IS NEW HERE is only the caller's side of a wait:
//   - at most {@link HTTP_WAITS_PER_TOKEN} waits open per token at once; the fifth answers 429;
//   - a token that stops working while a wait is open (revoked, switched off, expired) ends that wait:
//     {@link END_CHECK_MS} is the tick that asks again, so it ends within two seconds and never later;
//   - the caller going away (the request's signal) ends it too.
//
// NO TEXT IN AN EVENT: the row answers ids and states only. A test (http-events.test.ts) holds every event
// type's fields to an allowlist, so an event that gains a text field fails there before it reaches a client.

import type { JsonObject } from "../json.ts";
import { asJsonString } from "../../web/src/lib/json.ts";
import { WAIT_MAX_SECONDS } from "./limits.ts";
import type { OperationContext, TableRow } from "./operations.ts";

/** The most `events` waits open at once for one token. */
export const HTTP_WAITS_PER_TOKEN = 4;

/** How often an open wait asks whether its token still works, in ms. */
export const END_CHECK_MS = 1000;

/** The open waits of each token, by an opaque key. In memory: a restart drops every wait with it. */
export class HttpWaitLedger {
  private readonly open = new Map<string, number>();

  /** One slot for `key`, or null at the cap. The release gives it back once. */
  claim(key: string): (() => void) | null {
    const held = this.open.get(key) ?? 0;
    if (held >= HTTP_WAITS_PER_TOKEN) return null;
    this.open.set(key, held + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const now = (this.open.get(key) ?? 1) - 1;
      if (now <= 0) this.open.delete(key);
      else this.open.set(key, now);
    };
  }

  /** How many waits are open for `key`: for a test. */
  held(key: string): number {
    return this.open.get(key) ?? 0;
  }
}

/** What the route answers: a JSON body, or one line of plain text (the refusals of a client are plain text). */
export type EventsAnswer =
  | { readonly status: 200; readonly body: JsonObject }
  | { readonly status: 400 | 403 | 429 | 500 | 503; readonly text: string; readonly retryAfterSeconds?: number };

export interface EventsRequest {
  readonly url: URL;
  /** Aborts when the caller goes away. */
  readonly signal: AbortSignal;
  /** The token's key in the ledger: opaque, never the token. */
  readonly key: string;
  /** Whether the caller still holds a working credential. Asked every {@link END_CHECK_MS} while a wait is open. */
  readonly stillValid: () => boolean;
}

/** The `events` row's arguments, from the query. A value the row cannot read goes in as text, and the row refuses it. */
function inputOf(url: URL): { readonly ok: true; readonly input: JsonObject } | { readonly ok: false; readonly reason: string } {
  for (const name of ["after", "wait"]) {
    if (url.searchParams.getAll(name).length > 1) return { ok: false, reason: `${name} is given twice; give each query field once` };
  }
  const input: JsonObject = {};
  const after = url.searchParams.get("after");
  if (after !== null) input.after = after;
  const wait = url.searchParams.get("wait");
  if (wait !== null) input.wait = /^[0-9]{1,3}$/u.test(wait) ? Number(wait) : wait;
  return { ok: true, input };
}

/** Answer one `GET /api/events` with the table's `events` row. Never throws for the caller's input. */
export async function answerEvents(row: TableRow, ledger: HttpWaitLedger, req: EventsRequest): Promise<EventsAnswer> {
  if (req.url.searchParams.has("host")) return { status: 400, text: "events are per machine in this build: ?host= is not supported" };
  const parsed = inputOf(req.url);
  if (!parsed.ok) return { status: 400, text: parsed.reason };
  const input = parsed.input;

  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  req.signal.addEventListener("abort", onAbort, { once: true });
  if (req.signal.aborted) controller.abort();
  let ended = false;
  const wants = input.wait !== undefined && input.wait !== 0;
  const tick = wants
    ? setInterval(() => {
        if (req.stillValid()) return;
        ended = true;
        controller.abort();
      }, END_CHECK_MS)
    : undefined;
  const ctx: OperationContext = {
    signal: controller.signal,
    offered: ["events"],
    standing: () => !ended && req.stillValid(),
    claimWait: () => ledger.claim(req.key),
  };
  try {
    const result = await row.run(input, ctx);
    if (result.ok) return { status: 200, body: result.answer };
    switch (result.code) {
      case "api.bad_request": {
        const reason = asJsonString(result.detail?.reason);
        return { status: 400, text: reason ?? `wait must be a whole number of seconds from 0 to ${String(WAIT_MAX_SECONDS)}` };
      }
      case "api.too_many_waits":
        return { status: 429, text: `too many waits are open for this token (at most ${String(HTTP_WAITS_PER_TOKEN)}); let one end first`, retryAfterSeconds: 1 };
      case "api.closing":
        return ended || !req.stillValid() ? { status: 403, text: "this token no longer works" } : { status: 503, text: "the wait ended because the request closed" };
      default:
        return { status: 500, text: "events failed" };
    }
  } finally {
    if (tick !== undefined) clearInterval(tick);
    req.signal.removeEventListener("abort", onAbort);
  }
}
