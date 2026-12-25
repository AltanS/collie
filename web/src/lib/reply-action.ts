// The free-text reply: one Send Protocol request (M56 spec 06).
//
// This file used to hold the phone's own race guard for issue #34: a pre-flight read of the pane, a
// type-then-verify loop that polled the screen until the text showed in the input box, a sweep of a
// stranded draft and a settle wait before Enter. All of it lived on the phone because the bridge's old
// reply route typed, waited a fixed 350 ms and pressed Enter blind. The bridge now runs the Send
// Protocol on every text (bridge/surface/protocol.ts): it reads the screen fresh at S0, refuses a
// dialog, a draft or a screen it cannot read before any key, probes where it must, checks the box
// before Enter and answers with a receipt. So the phone reads nothing before a send and sends no key
// of its own. What remains here is the request id, the call and the outcome mapping.
//
// The per-harness draft and status readers stay, for display only: the stranded-draft preview, the
// echo suppression (lib/draft-match.ts) and the status line.

import { apiErrorFields, isApiErrorStatus, postSend } from "./api";
import { describeThrownError } from "./api-error-message";
import { requestIdFor, type IntentId } from "./durable-control";
import { t } from "./i18n";
import { isLive } from "./liveness";
import type { Scope } from "./scope";
import { isCommand, readSend, type SendReading, type SendReply } from "./send-protocol";
import type { SendMode, SendRequestBody, SendWhen } from "./surface/send";
import { mintRequestId } from "./worktree-name";

export interface ReplyArgs {
  readonly paneId: string;
  readonly text: string;
  /** Which machine and which named session the pane lives in. */
  readonly scope?: Scope | undefined;
  /** `send`, or `command` for a reserved lead, when absent. An offer names its own mode. */
  readonly mode?: SendMode;
  /** The rows the person saw, for a commit after an `unconfirmed` refusal. */
  readonly rowsHash?: string | null;
  /** The person's extra confirm after the cap's notice (M56 spec 09): true on that commit and no other. */
  readonly capAck?: boolean;
  /** A resend of an ended held row (M56 spec 15): the old request id. The text goes empty; the bridge takes the row's own. */
  readonly resendOf?: string | undefined;
  /** M69: `steer` takes the text into the running turn. Absent is today's send, queued during a turn. */
  readonly when?: SendWhen | undefined;
  /** The intent the last tap left without an answer: the same intent keeps its request id. */
  readonly held: IntentId | null;
  /** Test seam for the request id. */
  readonly mint?: () => string;
  /**
   * A send from an agent view, as the bridge takes it (lib/surface/send.ts `SendRequestBody.view`): the
   * view's key for typed text, plus the screen's rev and the control for a tap. The bridge builds the line.
   */
  readonly view?: SendRequestBody["view"];
  /** The text goes into a sign-in field (the Surface's `field: "secret"`): the bridge keeps no line of it. */
  readonly secret?: boolean;
  /**
   * The person's commit tap on a screen Collie could not read (M102 spec 01): true on that commit and no other.
   * The bridge refuses it on a sign-in field's send, so a secret send never carries it.
   */
  readonly override?: boolean;
}

export type ReplyOutcome =
  /**
   * The bridge answered. `reading.clear` is true only on `sent` or `effective`. `requestId` is the id the
   * request went under: a retry that got the stored receipt back carries the same one (ADR 0123 counts
   * a send once by it).
   */
  | { readonly status: "answered"; readonly reply: SendReply; readonly reading: SendReading; readonly requestId: string }
  /**
   * No answer arrived (a dropped link, a timeout, a body the phone cannot read). The intent comes
   * back: the next tap on the same text asks for the same request id, so a lost answer never sends
   * twice.
   */
  | { readonly status: "noAnswer"; readonly error: string; readonly intent: IntentId }
  /**
   * Nothing was asked: the bridge has not answered a read for this pane lately (M46 spec 11), so the
   * screen the person acted on may be old. No queue and no retry: a person sends again once the pane
   * reads live.
   */
  | { readonly status: "refused"; readonly reason: "offline"; readonly error: string }
  /**
   * A send from an agent view that the bridge refused before the Send Protocol (409 `{ error, code, view }`):
   * an answer, never retried. `code` is the bridge's (`stale_view`, `busy`, `question`, `view_off`...), or
   * null when the body named none.
   */
  | { readonly status: "refused"; readonly reason: "view"; readonly error: string; readonly code: string | null };

/** The mode of a text with no offer behind it: a reserved lead is a command, everything else a send. */
export function modeFor(text: string): SendMode {
  return isCommand(text) ? "command" : "send";
}

/**
 * The rows hash of a `submit` of this very text whose answer never came, or null. That submit may have gone out, so
 * the next plain send of the text repeats it under its own id, and the bridge answers from its receipt. A plain send
 * is another intent and would type the words again (2026-12-23). The fields are the ones {@link sendText} joins.
 */
export function unansweredSubmit(held: IntentId | null, text: string): string | null {
  if (held === null) return null;
  const [mode, rowsHash = "", cap, override, resendOf, when, view, ...rest] = held.key.split("\u0000");
  if (mode !== "submit" || rowsHash === "" || [cap, override, resendOf, when, view].some((field) => field !== "")) return null;
  return rest.join("\u0000") === text ? rowsHash : null;
}

/** One Send Protocol request for a text, and what its answer means. Never throws. */
export async function sendText(args: ReplyArgs): Promise<ReplyOutcome> {
  // The backstop behind every disabled Send: a UI that slipped through (a stale render, a handler held
  // across an outage) still cannot reach the bridge from a pane it has not just read.
  if (!isLive(args.paneId, args.scope)) {
    return { status: "refused", reason: "offline", error: t("composer.send.reconnect") };
  }
  const mode = args.mode ?? modeFor(args.text);
  const rowsHash = args.rowsHash ?? null;
  const capAck = args.capAck === true;
  const override = args.override === true && rowsHash !== null && args.secret !== true;
  // The extra confirm is its own intent: it must not replay the commit the cap refused.
  const resendOf = args.resendOf;
  const viewKey = args.view === undefined ? "" : JSON.stringify(args.view);
  // A sign-in code never enters the intent's key: the composer keeps a code's lost intent in memory for the next tap,
  // and the code itself is kept nowhere but its field. The composer drops that intent whenever the field's text
  // changes, so the text is bound there, not here (the M102 review 2, D).
  const textKey = args.secret === true ? "\u0001secret" : args.text;
  const intent = requestIdFor(args.held, `${mode}\u0000${rowsHash ?? ""}\u0000${capAck ? "cap" : ""}\u0000${override ? "override" : ""}\u0000${resendOf ?? ""}\u0000${args.when ?? ""}\u0000${viewKey}\u0000${textKey}`, args.mint ?? mintRequestId);
  const body: SendRequestBody = args.view === undefined ? { id: intent.requestId, pane: args.paneId, text: args.text, mode } : { id: intent.requestId, pane: args.paneId, text: args.text, mode, view: args.view };
  try {
    const reply = await postSend({ ...body, rowsHash: rowsHash ?? undefined, capAck: capAck ? true : undefined, resendOf, when: args.when, secret: args.secret === true ? true : undefined, override: override ? true : undefined }, args.scope);
    return { status: "answered", reply, reading: readSend(reply, mode), requestId: intent.requestId };
  } catch (e) {
    // A view send the bridge refused before the Send Protocol answers 409 with `{ error, code, view: true }`.
    // It is an answer, not a lost one: never retried under the same id.
    if (args.view !== undefined && isApiErrorStatus(e, 409)) return { status: "refused", reason: "view", error: describeThrownError(e), code: apiErrorFields(e)?.code ?? null };
    return { status: "noAnswer", error: describeThrownError(e), intent };
  }
}
