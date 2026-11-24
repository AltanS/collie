// THE DOOR'S OWN REFUSALS (the local door, ADR 0181).
//
// A door caller is a program of the same user, never the phone, so these codes are not the phone's
// catalogue (bridge/error-codes.ts, which the web app mirrors and translates). They are the client
// author's: `docs/local-door.md` lists them. The body has the catalogue's shape, `{ ok: false, error, code }`,
// so a client reads every refusal of the door and of the shared routes the same way.

/** Every code the door itself answers. */
export const DOOR_REFUSALS = {
  "door.agent_pane": {
    status: 403,
    error: "this caller runs in a pane where an agent works, and an agent does not use the door for itself; run the client in a terminal or a shell pane where no agent works",
  },
  "door.caller_gone": { status: 403, error: "the process that opened this connection is gone or was replaced; connect again" },
  "door.caller_unreadable": {
    status: 403,
    error: "a process of your user above this caller hides its environment, so the door cannot tell whether an agent started it; reads pass, writes do not",
  },
  "door.request_id_required": { status: 400, error: "a write through the door names its request id (`id`)" },
  "door.id_reused": { status: 409, error: "this request id was used with another body in the last ten minutes; a new request takes a new id" },
  "door.keys_unbound": { status: 409, error: "this pane shows a dialog; keys through the door name the dialog's prompt (`expected_prompt`)" },
  "door.local_only": {
    status: 409,
    error: "writes through the door reach this instance's own panes only; write to a crew member's panes through that member's own door on its machine, or from a paired device",
  },
  "door.bad_request": { status: 400, error: "the door could not read this request" },
} as const;

export type DoorRefusal = keyof typeof DOOR_REFUSALS;

/** What a refusal may name beside its code: the pane the guard matched. */
export interface DoorRefusalDetail {
  readonly paneId?: string;
  readonly session?: string;
}

/** The JSON answer of one door refusal. */
export function doorRefusal(code: DoorRefusal, detail: DoorRefusalDetail = {}): Response {
  const { status, error } = DOOR_REFUSALS[code];
  return new Response(JSON.stringify({ ok: false, error, code, ...detail }), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}
