// THE OWNER'S CLIENT: ITS RULES FOR A WRITE (M109 spec 04a).
//
// A client token of kind `owner` (`collie token mint --owner`) is the person's own client, `collie-tui`
// first. It reaches the rows of bridge/api/http-routes.ts marked `owner` (`apiFrontGate` and `guard` decide
// that); this module holds what a WRITE from it must carry before any route runs, in the TCP front door's
// `fetch`, as the local door's `doorFetch` holds its own:
//
//   - EVERY MACHINE OF THE CREW (spec 04b, the owner's decision of 2026-11-26). A write with a host selector
//     (`?host=`) is checked here like any other, then forwarded by the lead on the client path
//     (`/crew/v1/client/<route>`, bridge/crew/forward.ts), which the member takes on the strength of the crew
//     link. A member that does not announce that path is `409 owner.member_too_old`, before any dial. The host
//     is part of every receipt's digest, so one id never answers for two machines. A later scope that names a
//     token's machines would be checked here, before `routes()`.
//   - THE DOOR'S RULES ON THE DOOR'S WRITE ROWS (bridge/door/routes.ts, `repeat`). A reply and keys name an
//     `id`; keys, raw text and a bare Enter keep a receipt for ten minutes, keyed on the token's id, the pane
//     and the id with a digest of the body. A reply that submits text, a send, a cancel and an answer are
//     idempotent by their own ids in the routes, as on the door.
//   - A REQUEST ID ON A START, A CLOSE, A STOP AND A MOVE. `POST /api/launch`, `/api/pane/<id>/close`,
//     `/api/tab/<id>/close`, `/api/pane/<id>/abort`, `/api/order` (ADR 0202) and `/api/pane/<id>/parent` (ADR 0205) name a `requestId`. The same id with the same method,
//     path, query and body answers the first 2xx answer and acts once; with anything else it is
//     `409 owner.id_reused`. One store per token id, so a token's id never answers for another token.
//   - THE PHONE'S LIMITS ON A START. A one-off line (`run`) and a sign-in start (`signIn`) are a paired
//     device's: `403 owner.not_from_token`. Every other launch input is the phone's, checked by the route
//     against `launchers.toml` as for the phone.
//   - UPLOADS TAKE NO REQUEST ID (`POST /api/pane/<id>/upload`, issue #938). The body is `multipart/form-data`,
//     not JSON, so `ownerWriteOf` returns `null` and `OwnerWrites.handle` streams it straight to the route
//     (and to `/crew/v1/client/` across a crew) without cloning or parsing it as JSON. An upload saves a
//     bounded temporary file under `<stateDir>/uploads` (swept after 48 hours) and changes no session state.
//
// IN MEMORY, AND THE GAP IS THE DOOR'S (bridge/door/key-receipts.ts): a bridge restart forgets these
// receipts, so a retry after a restart inside the ten minutes acts again. A launch keeps its own receipt on
// disk as well (`launch-receipts.json`, ADR 0091), so a retried launch never opens a second pane; a second
// close finds the pane gone and answers that; a second Stop presses the interrupt key again. A paired
// device's calls are not touched by any of this.

import { DoorKeyReceipts, KEY_RECEIPT_MAX } from "./door/key-receipts.ts";
import { doorRouteOf } from "./door/routes.ts";
import type { JsonObject, JsonValue } from "./json.ts";
import { asJsonBoolean, asJsonObject, asJsonString, parseJson } from "../web/src/lib/json.ts";
import { REQUEST_ID } from "../web/src/lib/surface/send.ts";

/** Every code the owner's client's write rules answer. The body has the catalogue's shape, `{ ok, error, code }`. */
export const OWNER_REFUSALS = {
  "owner.member_too_old": {
    status: 409,
    error: "this crew member has not said it takes a client token's write from its lead: it runs an older Collie, or the lead has not heard from it since it started; update Collie on that member",
  },
  "owner.id_required": { status: 400, error: "a reply and keys from a client token name their request id (`id`)" },
  "owner.request_id_required": { status: 400, error: "a start, a close and a stop from a client token name their request id (`requestId`)" },
  "owner.id_reused": { status: 409, error: "this request id was used with another request in the last ten minutes; a new request takes a new id" },
  "owner.not_from_token": { status: 403, error: "not from a client token: a one-off line (`run`) and a sign-in start (`signIn`) need a paired device" },
} as const;

export type OwnerRefusal = keyof typeof OWNER_REFUSALS;

/** The JSON answer of one refusal. */
export function ownerRefusal(code: OwnerRefusal): Response {
  const { status, error } = OWNER_REFUSALS[code];
  return new Response(JSON.stringify({ ok: false, error, code }), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

const PANE_INPUT = /^\/api\/pane\/([^/]+)\/(reply|keys)$/u;
const ONCE_PATHS: readonly RegExp[] = [/^\/api\/launch$/u, /^\/api\/pane\/[^/]+\/(?:close|abort|parent)$/u, /^\/api\/tab\/[^/]+\/close$/u, /^\/api\/order$/u];

/**
 * Which rule a request of the owner's client meets: `door` on a write row of the local door's table, `once`
 * on a start, a close, a stop, a move or a parent choice, and null on everything else (reads, Files, Changes,
 * `claude-commands`, `files/exist`, `seen`, and `POST /api/pane/<id>/upload`: multipart upload saves a bounded
 * temporary file under `<stateDir>/uploads` swept in 48 hours and changes no session state, so it takes no
 * JSON body or request id).
 */
export function ownerWriteOf(pathname: string, method: string): "door" | "once" | null {
  if (doorRouteOf(pathname, method)?.write === true) return "door";
  if (method === "POST" && ONCE_PATHS.some((re) => re.test(pathname))) return "once";
  return null;
}

/** Whether a launch field names something: any value but nothing, `null` or `false`. */
function named(value: JsonValue | undefined): boolean {
  return value !== undefined && value !== null && value !== false;
}

/** Whether a launch body names a one-off line or a sign-in start. */
function namesRunOrSignIn(fields: JsonObject): boolean {
  return named(fields.run) || named(fields.signIn);
}

/** A request id as the Send Protocol spells one, or undefined. */
function requestIdOf(value: JsonValue | undefined): string | undefined {
  const id = asJsonString(value);
  return id !== undefined && REQUEST_ID.test(id) ? id : undefined;
}

export class OwnerWrites {
  constructor(private readonly receipts: DoorKeyReceipts = new DoorKeyReceipts(Date.now, KEY_RECEIPT_MAX, () => ownerRefusal("owner.id_reused"))) {}

  /**
   * Run `routes` for a request of the owner's client whose token id is `tokenId`, after its write rules.
   * A request no rule names goes straight through.
   */
  async handle(req: Request, url: URL, tokenId: string, routes: () => Promise<Response>): Promise<Response> {
    const { pathname } = url;
    const rule = ownerWriteOf(pathname, req.method);
    if (rule === null) return routes();
    const raw = await req.clone().text();
    const fields = asJsonObject(parseJson(raw)) ?? {};
    const who = `ct:${tokenId}`;
    if (rule === "door") {
      const input = PANE_INPUT.exec(pathname);
      if (input === null || req.method !== "POST") return routes();
      const id = requestIdOf(fields.id);
      if (id === undefined) return ownerRefusal("owner.id_required");
      // The door's split (bridge/server.ts `doorFetch`): a reply that submits text, or names a protocol mode,
      // is one Send Protocol request, idempotent by its id there. Raw text, a bare Enter and keys take the receipt.
      const text = asJsonString(fields.text);
      const protocol = input[2] === "reply" && ((asJsonBoolean(fields.submit) !== false && text !== undefined && text !== "") || fields.mode !== undefined);
      if (protocol) return routes();
      // The query is in the digest, so the same id for the same pane id on another machine (`?host=`) or
      // session is another request: `owner.id_reused`, never the first machine's answer.
      return this.receipts.once({ uid: who, paneId: input[1] ?? "", id, body: `${url.search}\n${raw}` }, routes);
    }
    const requestId = requestIdOf(fields.requestId);
    if (requestId === undefined) return ownerRefusal("owner.request_id_required");
    if (pathname === "/api/launch" && namesRunOrSignIn(fields)) return ownerRefusal("owner.not_from_token");
    // One id space per token: the same id on another route, pane, session or body is another request.
    return this.receipts.once({ uid: who, paneId: "", id: requestId, body: `${req.method} ${pathname}${url.search}\n${raw}` }, routes);
  }
}
