// THE DOOR'S OWN REFUSALS (the local door, ADR 0181).
//
// A door caller is a program of the same user, never the phone, so these codes are not the phone's
// catalogue (bridge/error-codes.ts, which the web app mirrors and translates). They are the client
// author's: `docs/local-door.md` lists them. The body has the catalogue's shape, `{ ok: false, error, code }`,
// so a client reads every refusal of the door and of the shared routes the same way.

/** Every code the door itself answers. */
export const DOOR_REFUSALS = {
  "door.agent_pane": { status: 403, error: "this caller runs in a pane where an agent works; an agent does not use the door for itself" },
  "door.caller_gone": { status: 403, error: "the process that opened this connection is gone or was replaced; connect again" },
  "door.request_id_required": { status: 400, error: "a write through the door names its request id (`id`)" },
  "door.keys_unbound": { status: 409, error: "this pane shows a dialog; keys through the door name the dialog's prompt (`expected_prompt`)" },
  "door.bad_request": { status: 400, error: "the door could not read this request" },
} as const;

export type DoorRefusal = keyof typeof DOOR_REFUSALS;

/** The JSON answer of one door refusal. */
export function doorRefusal(code: DoorRefusal): Response {
  const { status, error } = DOOR_REFUSALS[code];
  return new Response(JSON.stringify({ ok: false, error, code }), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}
