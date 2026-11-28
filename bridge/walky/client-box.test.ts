// A program's mailbox and the lead's record of what it sent (M109 spec 04, decisions 2, 5 and 6).
// Neutral text only: tokens `abcdefgh` and `bcdefghi` write to the sessions `w1:p2` and `w1:p3`.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BOX_KEEP_MS, ClientBoxes, REPLIES_PER_MESSAGE, SENT_MAX, WAIT_CHECK_MS } from "./client-box.ts";
import { CLIENT_NOT_A_REPLY, CLIENT_OFF, CLIENT_REPLIES_FULL, type SendResult, type WalkyHold, type WalkyHost, type WalkyPane } from "./deliver.ts";
import { pane } from "./deliver.rig.ts";
import { WalkyLog } from "./log.ts";
import { WalkyService, type WalkySenderRef } from "./service.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

class Host implements WalkyHost {
  readonly sends: { pane: string; id: string; text: string; hold: WalkyHold | undefined }[] = [];
  readonly states = new Map<string, SendResult>();
  readonly cancels: string[] = [];
  answer: SendResult = { outcome: "sent" };
  constructor(public list: WalkyPane[]) {}
  panes(): readonly WalkyPane[] {
    return this.list;
  }
  async send(target: WalkyPane, sendId: string, text: string, hold?: WalkyHold): Promise<SendResult> {
    this.sends.push({ pane: target.paneId, id: sendId, text, hold });
    this.states.set(sendId, this.answer);
    return this.answer;
  }
  sendState(sendId: string): SendResult | null {
    return this.states.get(sendId) ?? null;
  }
  cancelHeld(_session: string, _paneId: string, sendId: string): void {
    this.cancels.push(sendId);
    if (this.states.get(sendId)?.outcome === "held") this.states.set(sendId, { outcome: "cancelled" });
  }
}

function rig(panes: WalkyPane[] = [pane("w1:p2"), pane("w1:p3", { instance: "bbbb" })]) {
  const root = mkdtempSync(join(tmpdir(), "walky-box-"));
  roots.push(root);
  const onSleep: (n: number) => void = () => undefined;
  const state = { clock: 1_786_000_000_000, sleeps: 0, onSleep };
  const live = new Set(["abcdefgh", "bcdefghi"]);
  const boxes = new ClientBoxes(join(root, "walky"), (id) => live.has(id), () => state.clock);
  const log = new WalkyLog(join(root, "walky"), () => state.clock);
  const host = new Host(panes);
  const service = new WalkyService({
    log,
    host,
    memberId: null,
    enabled: () => true,
    machine: "desk",
    keyPem: () => null,
    clients: boxes,
    now: () => state.clock,
    sleep: async (ms) => {
      state.clock += ms;
      state.sleeps += 1;
      state.onSleep(state.sleeps);
    },
  });
  return { root, service, host, log, state, live, boxes };
}

const client = (tokenId: string): WalkySenderRef => ({ kind: "client", client: { home: null, tokenId, name: `bot-${tokenId.slice(0, 2)}` } });
const agentAt = (target: WalkyPane): WalkySenderRef => ({ kind: "agent", pane: target });

/** A client's send as the client path makes it: the record first, then the message. */
async function clientSend(r: ReturnType<typeof rig>, tokenId: string, id: string, paneId: string) {
  r.boxes.noteSent(tokenId, { id, target: `local/${paneId}`, session: `ses_${paneId}`, at: r.state.clock });
  return r.service.send({ id, to: `local/${paneId}`, body: "Please say how many tests fail.", replyTo: null }, client(tokenId));
}

describe("a reply to a program", () => {
  test("a reply reaches the sender's mailbox and no other client's", async () => {
    const r = rig();
    const p2 = r.host.list[0]!;
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await clientSend(r, "bcdefghi", "wt_aaaaaaaaaaa2", "w1:p2");
    await r.service.deliverer.settled();
    const answer = await r.service.send({ id: "wt_ccccccccccc1", to: null, body: "Three fail.", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    expect(answer).toMatchObject({ ok: true, receipts: [{ state: "delivered", target: "local/client~abcdefgh", via: "client" }] });
    const read = r.boxes.read("abcdefgh", 0);
    expect(read.replies).toHaveLength(1);
    expect(read.replies[0]).toMatchObject({ seq: 1, id: "wt_ccccccccccc1", replyTo: "wt_aaaaaaaaaaa1", session: "ses_w1:p2", from: "repo#w1:p2", body: "Three fail.", subject: null });
    expect(read.next).toBe(1);
    // Nothing went into a pane for the reply: the two nudges are the only typed lines.
    expect(r.host.sends).toHaveLength(2);
    // The same reply id again is one entry.
    await r.service.send({ id: "wt_ccccccccccc1", to: null, body: "Three fail.", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    expect(r.boxes.read("abcdefgh", 0).replies).toHaveLength(1);
    // A reply goes to the sender the log holds, whatever address the agent names: the second client's.
    const named = await r.service.send({ id: "wt_ccccccccccc2", to: "local/client~abcdefgh", body: "x", replyTo: "wt_aaaaaaaaaaa2" }, agentAt(p2));
    expect(named).toMatchObject({ ok: true, receipts: [{ state: "delivered", target: "local/client~bcdefghi" }] });
    // The other client's message, answered into the first client's address by a built message: refused, nothing written.
    const forged = r.service.compose({ id: "wt_ccccccccccc3", to: "local/client~abcdefgh", body: "x", replyTo: "wt_aaaaaaaaaaa2" }, agentAt(p2))!;
    const crossed = await r.service.deliverer.deliver(forged, { session: p2.session, paneId: p2.paneId, instance: p2.instance });
    expect(crossed).toMatchObject([{ state: "refused", reason: CLIENT_NOT_A_REPLY }]);
    expect(r.boxes.read("abcdefgh", 0).replies).toHaveLength(1);
    expect(r.boxes.read("bcdefghi", 0).replies.map((reply) => reply.id)).toEqual(["wt_ccccccccccc2"]);
  });

  test("an agent cannot address a client that did not write to it", async () => {
    const r = rig();
    const p2 = r.host.list[0]!;
    const p3 = r.host.list[1]!;
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await r.service.deliverer.settled();
    // A first message to a client, with no reply link.
    const first = await r.service.send({ id: "wt_ddddddddddd1", to: "local/client~abcdefgh", body: "hello", replyTo: null }, agentAt(p3));
    expect(first).toMatchObject({ ok: true, receipts: [{ state: "refused", reason: CLIENT_NOT_A_REPLY }] });
    // A reply link to a message the client sent to ANOTHER pane: the service knows no such parent here,
    // and a built message that claims it is refused by the record, which names w1:p2, not w1:p3.
    const other = await r.service.send({ id: "wt_ddddddddddd2", to: "local/client~abcdefgh", body: "hello", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p3));
    expect(other).toMatchObject({ ok: true, receipts: [{ state: "refused", reason: "unknown reply" }] });
    const built = r.service.compose({ id: "wt_ddddddddddd6", to: "local/client~abcdefgh", body: "hello", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p3))!;
    expect(await r.service.deliverer.deliver(built, { session: p3.session, paneId: p3.paneId, instance: p3.instance })).toMatchObject([{ state: "refused", reason: CLIENT_NOT_A_REPLY }]);
    // A client that sent nothing at all.
    const silent = r.service.compose({ id: "wt_ddddddddddd3", to: "local/client~bcdefghi", body: "hello", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2))!;
    expect(await r.service.deliverer.deliver(silent, { session: p2.session, paneId: p2.paneId, instance: p2.instance })).toMatchObject([{ state: "refused", reason: CLIENT_NOT_A_REPLY }]);
    // The operator cannot write into a mailbox either.
    const operator = await r.service.send({ id: "wt_ddddddddddd4", to: "local/client~abcdefgh", body: "hello", replyTo: "wt_aaaaaaaaaaa1" }, { kind: "operator", label: "cli" });
    expect(operator.ok && operator.receipts[0]?.state).toBe("refused");
    expect(r.boxes.read("abcdefgh", 0).replies).toEqual([]);
    expect(r.boxes.read("bcdefghi", 0).replies).toEqual([]);
    // A token that is off takes no reply, also to its own message.
    r.live.delete("abcdefgh");
    const off = await r.service.send({ id: "wt_ddddddddddd5", to: null, body: "late", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    expect(off).toMatchObject({ ok: true, receipts: [{ state: "refused", reason: CLIENT_OFF }] });
  });

  test("one message takes a bounded number of replies", async () => {
    const r = rig();
    const p2 = r.host.list[0]!;
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await r.service.deliverer.settled();
    for (let n = 0; n < REPLIES_PER_MESSAGE; n += 1) {
      const answer = await r.service.send({ id: `wt_eeeeeeeeeee${String(n)}`, to: null, body: `part ${String(n)}`, replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
      expect(answer.ok && answer.receipts[0]?.state).toBe("delivered");
    }
    const over = await r.service.send({ id: "wt_eeeeeeeeeeez", to: null, body: "one more", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    expect(over).toMatchObject({ ok: true, receipts: [{ state: "refused", reason: CLIENT_REPLIES_FULL }] });
  });
});

describe("token off takes a held message back", () => {
  test("after token off a held message is taken back and nothing is typed later", async () => {
    const r = rig();
    r.host.answer = { outcome: "held", reason: "turn_running" };
    // The token goes off while the message waits for the turn.
    r.state.onSleep = (n) => {
      if (n === 3) r.live.delete("abcdefgh");
    };
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await r.service.deliverer.settled();
    const receipt = r.service.status("wt_aaaaaaaaaaa1").receipts[0]!;
    expect(receipt).toMatchObject({ state: "refused", reason: CLIENT_OFF });
    // Taken back at the next check (one poll after the switch), not at the hold's one-hour clock.
    expect(r.state.sleeps).toBe(3);
    expect(r.host.cancels).toHaveLength(1);
    // Out of the agent's inbox, and the release check refuses it: nothing is typed later.
    expect(r.service.inbox("main", "w1:p2", "aaaa", false)).toEqual([]);
    expect(r.service.deliverer.stillMeant(r.host.sends[0]!.id, "main", "w1:p2")).toBe(false);
  });

  test("a message of a token that went off before its turn in the lane is not typed", async () => {
    const r = rig();
    r.live.delete("abcdefgh");
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await r.service.deliverer.settled();
    expect(r.host.sends).toEqual([]);
    expect(r.service.status("wt_aaaaaaaaaaa1").receipts[0]).toMatchObject({ state: "refused", reason: CLIENT_OFF });
  });

  test("an agent's held message is not touched by any token's switch", async () => {
    const r = rig();
    r.host.answer = { outcome: "held", reason: "turn_running" };
    r.state.onSleep = (n) => {
      if (n === 1) r.live.clear();
      if (n === 4) r.host.states.set([...r.host.states.keys()][0]!, { outcome: "sent" });
    };
    await r.service.send({ id: "wt_fffffffffff1", to: "local/w1:p2", body: "hi", replyTo: null }, agentAt(r.host.list[1]!));
    await r.service.deliverer.settled();
    expect(r.service.status("wt_fffffffffff1").receipts[0]?.state).toBe("delivered");
    expect(r.host.cancels).toEqual([]);
  });
});

describe("the mailbox", () => {
  test("a revoked token's open inbox wait ends", async () => {
    const r = rig();
    const started = Date.now();
    const wait = r.boxes.wait("abcdefgh", 0, 60_000);
    expect(r.boxes.waiting("abcdefgh")).toBe(1);
    r.live.delete("abcdefgh");
    const answer = await wait;
    expect(answer).toEqual({ replies: [], answers: [], next: 0, ended: true });
    expect(Date.now() - started).toBeLessThan(WAIT_CHECK_MS * 3);
    expect(r.boxes.waiting("abcdefgh")).toBe(0);
    // A drop (the revoke's own path) ends a wait at once and removes the file.
    r.live.add("bcdefghi");
    r.boxes.noteSent("bcdefghi", { id: "wt_aaaaaaaaaaa9", target: "local/w1:p2", session: "ses_x", at: r.state.clock });
    const second = r.boxes.wait("bcdefghi", 0, 60_000);
    r.live.delete("bcdefghi");
    r.boxes.drop("bcdefghi");
    expect((await second).ended).toBe(true);
    expect(readdirSync(join(r.root, "walky", "clients"))).toEqual([]);
  });

  test("a wait ends with the reply that came, and a read pages by the cursor", async () => {
    const r = rig();
    const p2 = r.host.list[0]!;
    await clientSend(r, "abcdefgh", "wt_aaaaaaaaaaa1", "w1:p2");
    await r.service.deliverer.settled();
    const wait = r.boxes.wait("abcdefgh", 0, 60_000);
    await r.service.send({ id: "wt_ccccccccccc1", to: null, body: "one", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    const answer = await wait;
    expect(answer.ended).toBe(false);
    expect(answer.replies.map((reply) => reply.body)).toEqual(["one"]);
    await r.service.send({ id: "wt_ccccccccccc2", to: null, body: "two", replyTo: "wt_aaaaaaaaaaa1" }, agentAt(p2));
    expect(r.boxes.read("abcdefgh", answer.next).replies.map((reply) => reply.body)).toEqual(["two"]);
    expect(r.boxes.read("abcdefgh", 2).replies).toEqual([]);
  });

  test("the box is private, its name hides the token id, and it keeps its caps and its week", async () => {
    const r = rig();
    for (let n = 0; n < SENT_MAX + 3; n += 1) r.boxes.noteSent("abcdefgh", { id: `wt_${String(n).padStart(12, "a")}`, target: "local/w1:p2", session: "ses_x", at: r.state.clock + n });
    const folder = join(r.root, "walky", "clients");
    const files = readdirSync(folder);
    expect(files).toHaveLength(1);
    expect(files[0]!.includes("abcdefgh")).toBe(false);
    // POSIX file modes do not exist on Windows.
    if (process.platform !== "win32") {
      expect(statSync(folder).mode & 0o777).toBe(0o700);
      expect(statSync(join(folder, files[0]!)).mode & 0o777).toBe(0o600);
    }
    const held: unknown = JSON.parse(readFileSync(join(folder, files[0]!), "utf8"));
    expect(held).toMatchObject({ v: 1, sent: expect.any(Array) });
    expect(readFileSync(join(folder, files[0]!), "utf8").match(/"id":/gu)).toHaveLength(SENT_MAX);
    expect(r.boxes.sentOf("abcdefgh", "wt_aaaaaaaaaaa0")).toBeNull();
    expect(r.boxes.sentOf("abcdefgh", `wt_${String(SENT_MAX + 2).padStart(12, "a")}`)).not.toBeNull();
    // A week on, the record is gone: an old message takes no reply.
    r.state.clock += BOX_KEEP_MS + SENT_MAX + 10;
    expect(r.boxes.matches("abcdefgh", `wt_${String(SENT_MAX + 2).padStart(12, "a")}`, "local/w1:p2")).toBe(false);
    // A fresh store reads the file back (a restart).
    const again = new ClientBoxes(join(r.root, "walky"), () => true, () => r.state.clock - BOX_KEEP_MS);
    expect(again.sentOf("abcdefgh", `wt_${String(SENT_MAX + 2).padStart(12, "a")}`)).not.toBeNull();
    // Not a token id: no file, no record.
    expect(() => r.boxes.noteSent("../x", { id: "wt_aaaaaaaaaaa1", target: "local/w1:p2", session: "ses_x", at: 0 })).toThrow();
    expect(existsSync(join(r.root, "walky", "clients", "..", "x"))).toBe(false);
  });
});
