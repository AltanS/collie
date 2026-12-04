// THE TEXT OF A COPY, FOR THE PHONE (ADR 0206). `POST /api/pane/:id/clipboard` with `{ id }` answers `{ text }`:
// the text a program in the pane put on the clipboard (OSC 52), which the bridge took at the event and keeps
// in memory for ten minutes (bridge/pane-signals-store.ts).
//
// WHO GETS IT. A paired device that may write to the pane: the pane gate asks `write` (bridge/server.ts
// `paneGateLevel`), so a read-only device is refused, and the HTTP rights table's pane catch-all is a `device`
// row with no owner mark, so no client token at any level reaches it, the owner's included.
//
// THE TEXT. Exactly the pipeline of the pane's screen text: escape sequences and control bytes out, line
// breaks and tabs kept, and the secret mask (`COLLIE_REDACT`, bridge/redact.ts) when it is on. No rule of its own
// for direction marks: the screen keeps them, and so does a copy.
//
// WHAT IS LOGGED. The audit line names the pane, the copy's id and its size. Never a byte of the text.

import type { AuditLog } from "./audit.ts";
import { asJsonObject, asJsonString } from "../web/src/lib/json.ts";
import type { JsonValue } from "./json.ts";
import type { PaneSignalStore } from "./pane-signals-store.ts";
import { redactText } from "./redact.ts";

/** What the route answers: the text, or that the copy is gone. */
export type ClipboardAnswer = { readonly status: 200; readonly body: { readonly text: string } } | { readonly status: 404 | 400; readonly body: { readonly error: string } };

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);
// A string escape (OSC, DCS, SOS, PM, APC) up to its end (BEL or ST), or to the end of the text when it never ends.
const STRING_ESCAPE = new RegExp(`${ESC}[\\]PX^_][\\s\\S]*?(?:${BEL}|${ESC}\\\\|$)`, "g");
// A control sequence (ESC [ or the 8-bit CSI) with its parameters, and every other two-character escape.
const CONTROL_ESCAPE = new RegExp(`(?:${ESC}\\[|${String.fromCodePoint(0x9b)})[0-?]*[ -/]*[@-~]|${ESC}[ -~]?`, "g");
/** C0 but tab and line feed, DEL, and C1: out. A carriage return before a line feed is folded into it first. */
function isDroppedControl(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a) return false;
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/** A copy's text, cleaned as the pane's screen text is: escapes and control bytes out, line breaks and tabs kept. */
export function cleanCopy(text: string, redact: boolean): string {
  const unescaped = text.replace(STRING_ESCAPE, "").replace(CONTROL_ESCAPE, "").replace(/\r\n/g, "\n");
  let plain = "";
  for (const char of unescaped) if (!isDroppedControl(char.codePointAt(0) ?? 0)) plain += char;
  return redact ? redactText(plain) : plain;
}

/** The copy id the body names, or undefined when the body names none (a string of at most 64 characters). */
export function copyIdOf(body: JsonValue | undefined): string | undefined {
  const id = asJsonString(asJsonObject(body)?.id);
  return id !== undefined && id.length > 0 && id.length <= 64 ? id : undefined;
}

export interface ClipboardRouteDeps {
  readonly signals: Pick<PaneSignalStore, "clipboardText"> | undefined;
  readonly audit: Pick<AuditLog, "record">;
  readonly redact: boolean;
}

/** One request of the route, decided. `device` is the paired device's label for the audit line. */
export function clipboardAnswer(deps: ClipboardRouteDeps, call: { paneId: string; session: string; device: string | null; body: JsonValue | undefined }): ClipboardAnswer {
  const id = copyIdOf(call.body);
  if (id === undefined) return { status: 400, body: { error: "clipboard.bad_body" } };
  const take = deps.signals?.clipboardText(call.paneId, id) ?? { kind: "gone" };
  if (take.kind === "gone") return { status: 404, body: { error: "clipboard.gone" } };
  const text = cleanCopy(take.text, deps.redact);
  deps.audit.record({ action: "pane.clipboard", paneId: call.paneId, session: call.session, device: call.device, detail: { copyId: id, bytes: Buffer.byteLength(take.text, "utf8") } });
  return { status: 200, body: { text } };
}
