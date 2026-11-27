import { describe, expect, test } from "bun:test";

import { idOf } from "../api/ids.ts";
import { mcpClientDoor } from "../server.ts";
import { ClientBoxes } from "./client-box.ts";
import { ClientSend, type MemberSend } from "./client-send.ts";
import { pane } from "./deliver.rig.ts";

// `send_message` by the session id alone (M109 spec 04, build 2): the MCP door finds the machine from the id. This
// machine's own session is delivered here; a crew member's session goes to that member by the client path; an id of
// no known machine is refused before anything else. Neutral names: the lead `desk`, the member `laptop`.

const BOT = { kind: "client" as const, id: "abcdefgh", name: "build-bot", level: "send" as const };

function rig() {
  const toMember: MemberSend[] = [];
  const local: string[] = [];
  const target = pane("w1:p2");
  const send = new ClientSend({
    sessions: { machine: () => "desk", panes: () => [{ muxSession: "main", paneId: "w1:p2" }], instanceOf: () => "aaaa" },
    memberId: () => "desk",
    walky: {
      send: async (input) => {
        local.push(input.id);
        return { ok: true, receipts: [{ id: input.id, target: "desk/w1:p2", state: "delivered", verified: "local", at: 0, by: "solo" }] };
      },
      status: () => ({ receipts: [], message: null, elsewhere: [] }),
      paneAt: () => target,
    },
    enabled: () => true,
    boxes: new ClientBoxes(null, () => true),
    inline: () => false,
    toMember: async (one) => {
      toMember.push(one);
      return { ok: true, body: { ok: true, id: one.id, session: one.session, state: "delivered", form: "nudge" } };
    },
    knowsMember: (member) => member === "laptop",
    memberTakes: () => true,
  });
  const door = mcpClientDoor(BOT, send, () => () => undefined);
  if (door === undefined) throw new Error("no door for a send token");
  return { door, toMember, local };
}

describe("send_message by the session id", () => {
  test("MCP: send_message reaches a member's session by its id; an id of no known machine is refused", async () => {
    const r = rig();
    const member = idOf("laptop", "w1:p5", "bbbb");
    const sent = await r.door.send({ session: member, text: "Please run the unit tests.", subject: null, requestId: "req-00000001" });
    expect(sent).toMatchObject({ ok: true, body: { state: "delivered" } });
    expect(r.toMember).toMatchObject([{ member: "laptop", session: member, paneId: "w1:p5", text: "Please run the unit tests.", client: { id: "abcdefgh", name: "build-bot" } }]);
    expect(r.local).toEqual([]);
    // A machine this lead does not know: refused, nothing sent anywhere.
    const stranger = await r.door.send({ session: idOf("elsewhere", "w1:p5", "bbbb"), text: "hi", subject: null, requestId: "req-00000002" });
    expect(stranger).toMatchObject({ ok: false, code: "send.unknown_machine", status: 404 });
    // An id that is no session id at all.
    expect(await r.door.send({ session: "ses_not-an-id", text: "hi", subject: null, requestId: "req-00000003" })).toMatchObject({ ok: false, code: "api.session_unknown" });
    expect(r.toMember).toHaveLength(1);
    expect(r.local).toEqual([]);
  });

  test("this machine's own session is delivered here, with no dial", async () => {
    const r = rig();
    const answer = await r.door.send({ session: idOf("desk", "w1:p2", "aaaa"), text: "hi", subject: null, requestId: "req-00000004" });
    expect(answer.ok).toBe(true);
    expect(r.local).toHaveLength(1);
    expect(r.toMember).toEqual([]);
  });
});
