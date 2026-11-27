// A PROGRAM'S MESSAGE ACROSS THE CREW (M109 spec 04, build 1): the lead's half of the client path for it.
//
// A `send` token lives on the lead. Its message to a session of a member goes by the client path
// (`POST /crew/v1/client/pane/<pane>/message`, bridge/crew/forward.ts) with the lead's label of the client, to a
// member whose last `hello` announced client path version 2. Any other member is refused before any dial
// (`409 send.member_too_old`). The lead derived the message id, counted the caps and wrote the record of the
// message in the token's box (client-send.ts) before it dials; the member resolves the session, checks it as it
// checks its own client and types it by the same delivery. The agent's reply is an agent's walky message to the
// client's address on the lead, `<lead>/client~<id>`; it comes back on the walky crew seam, and the lead's box
// takes it only when its record of the message matches (client-box.ts).
//
// The same route carries the take-back (decision 6): `{off: true}` tells the member that the client named by the
// label stopped working, and its held messages there are taken back at their next check.
//
// The body is the only place the text goes: no audit line, no console line holds it. The forward's own audit line
// names the route, the member and the outcome.

import { asJsonObject, asJsonString, parseJson } from "../../web/src/lib/json.ts";
import type { ClientRecord } from "../client-mark.ts";
import type { ForwardDeps } from "../crew/forward.ts";
import type { HostResolution, HostSelector } from "../crew/registry.ts";
import type { JsonObject } from "../json.ts";
import { refusal, SEND_REFUSALS, type ClientAnswer, type MemberSend, type SendRefusal, type SendingClient } from "./client-send.ts";

/** What the door needs of the crew lead (bridge/crew/lead.ts `CrewLead`). */
export interface ClientCrewLead {
  resolve(host: HostSelector, session?: string): HostResolution | undefined;
  takesClientMessage(memberId: string): boolean;
  forward(req: Request, url: URL, resolved: Extract<HostResolution, { kind: "peer" }>, opts: { readonly audit?: ForwardDeps["audit"] | undefined; readonly client?: ClientRecord | null }): Promise<Response>;
}

export interface ClientCrewDoor {
  readonly knowsMember: (member: string) => boolean;
  readonly memberTakes: (member: string) => boolean;
  readonly toMember: (send: MemberSend) => Promise<ClientAnswer>;
  readonly offToMember: (member: string, client: SendingClient, paneId: string) => Promise<boolean>;
}

/** The fields of a member's answer the lead hands on, and nothing else. */
const ANSWER_FIELDS = ["id", "session", "state", "reason", "form"] as const;

function isSendRefusal(code: string): code is SendRefusal {
  return Object.hasOwn(SEND_REFUSALS, code);
}

/** The lead's door to its members for a program's message. */
export function clientCrewDoor(lead: ClientCrewLead, audit: ForwardDeps["audit"]): ClientCrewDoor {
  const peerOf = (member: string): Extract<HostResolution, { kind: "peer" }> | null => {
    const resolved = lead.resolve({ kind: "member", id: member });
    return resolved?.kind === "peer" ? resolved : null;
  };
  const post = async (member: string, paneId: string, client: SendingClient, body: JsonObject): Promise<Response | null> => {
    const resolved = peerOf(member);
    if (resolved === null) return null;
    const url = new URL(`http://collie.invalid/api/pane/${encodeURIComponent(paneId)}/message`);
    url.searchParams.set("host", member);
    const req = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // A client that is no owner: the label carries its name and id, never the token.
    const label: ClientRecord = { name: client.name, id: client.id };
    return lead.forward(req, url, resolved, { audit, client: label });
  };
  return {
    knowsMember: (member) => peerOf(member) !== null,
    memberTakes: (member) => lead.takesClientMessage(member),
    toMember: async (send) => {
      const res = await post(send.member, send.paneId, send.client, { id: send.id, session: send.session, text: send.text, subject: send.subject }).catch(() => null);
      if (res === null) return refusal("send.member_unreachable");
      const answer = asJsonObject(parseJson(await res.text().catch(() => "")));
      if (answer === undefined) return refusal("send.member_unreachable");
      if (answer.ok === true && res.status === 200 && answer.id === send.id) {
        const body: JsonObject = { ok: true };
        for (const key of ANSWER_FIELDS) {
          const value = asJsonString(answer[key]);
          if (value !== undefined) body[key] = value;
        }
        return { ok: true, body };
      }
      const code = asJsonString(answer.code);
      if (code === undefined || !isSendRefusal(code)) return refusal("send.member_unreachable");
      const reason = asJsonString(answer.reason);
      return refusal(code, reason === undefined ? {} : { reason });
    },
    offToMember: async (member, client, paneId) => {
      const res = await post(member, paneId, client, { off: true }).catch(() => null);
      if (res === null) return false;
      await res.body?.cancel();
      return res.status === 200;
    },
  };
}
