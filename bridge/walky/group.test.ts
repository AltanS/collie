import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PaneWire, SessionSummary } from "../types.ts";
import { borderVerdict, OUTSIDE_YOUR_SPACE, type BorderInput } from "./border.ts";
import { canonicalMessage } from "./canonical.ts";
import { checkCrewMessage, crewTargets } from "./crew.ts";
import { sendIdOf, type SendResult, type WalkyHold, type WalkyHost, type WalkyPane } from "./deliver.ts";
import { WalkyLog } from "./log.ts";
import { readMessage, readSpace } from "./parse.ts";
import { OUT_OF_SCOPE } from "./refusals.ts";
import { WalkyService, type WalkyServiceDeps } from "./service.ts";
import { groupOfSession, groupOfSpace, sameSpace, spaceOf, spaceOfPane, type WalkySpace } from "./space.ts";
import type { WalkyMessage, WalkyReceipt, WalkyTarget } from "./types.ts";

// A walky space does not cross groups (2026-11-24). On Herdr one Collie instance serves several Herdr
// sessions: each is a group, and the same workspace name in two groups of one instance is two spaces.
// The instance's first group (the primary session) keys as before, so a multiplexer with one group
// changes nothing; across machines the group is not compared, so the same name on two machines stays
// one space. In these tests session `main` is the primary and `research` a second Herdr session.

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** The space `work` in the first group of member `memberId`, and in its group `research`. */
const workOf = (memberId: string, group: string | null = null, spaceId = "w1"): WalkySpace => spaceOf({ memberId, spaceId, spaceLabel: "work", spaceNamed: true, group });

describe("the key", () => {
  test("the first group keys as before: the name alone, and an unnamed space as machine and id", () => {
    expect(workOf("desk")).toEqual({ key: "work", named: true, label: "work" });
    expect(spaceOf({ memberId: "desk", spaceId: "w3", spaceLabel: "w3", group: null }).key).toBe("desk\u0000w3");
    expect(spaceOfPane("desk", { workspaceId: "w1", workspaceLabel: "work", workspaceNamed: true })).toEqual(workOf("desk"));
  });

  test("another group puts its name before the space's, so one name in two groups is two keys", () => {
    const research = workOf("desk", "research");
    expect(research).toEqual({ key: "research\u0001work", named: true, label: "work" });
    expect(sameSpace(research, workOf("desk"))).toBe(false);
    // An unnamed space of the same id in two groups (Herdr counts ids per session) is two spaces too.
    expect(sameSpace(spaceOf({ memberId: "desk", spaceId: "w1", spaceLabel: "w1", group: "research" }), spaceOf({ memberId: "desk", spaceId: "w1", spaceLabel: "w1" }))).toBe(false);
  });

  test("across machines the group is not compared: the same name on two machines is one space", () => {
    expect(sameSpace(workOf("desk", "research"), workOf("laptop"), true)).toBe(true);
    expect(sameSpace(workOf("desk", "research"), workOf("laptop", "other"), true)).toBe(true);
    // On one machine the strict comparison holds, and it is the default.
    expect(sameSpace(workOf("desk", "research"), workOf("desk"), false)).toBe(false);
    // An unnamed space stays on its machine, whatever its group.
    const unnamed = (memberId: string, group: string | null) => spaceOf({ memberId, spaceId: "w1", spaceLabel: "w1", group });
    expect(sameSpace(unnamed("desk", "research"), unnamed("laptop", "research"), true)).toBe(false);
  });

  test("a group name is encoded, so it never holds a separator, and reads back for words", () => {
    const odd = workOf("desk", "a\u0001b c");
    expect(odd.key).toBe("a%01b%20c\u0001work");
    expect(groupOfSpace(odd)).toBe("a\u0001b c");
    expect(groupOfSpace(workOf("desk"))).toBeNull();
    expect(groupOfSpace(spaceOf({ memberId: "desk", spaceId: "w1", spaceLabel: "w1", group: "research" }))).toBe("research");
    // A key from the wire that does not decode names no group.
    expect(groupOfSpace({ key: "%E0\u0001work", named: true, label: "work" })).toBeNull();
  });

  test("a label holding the group separator is no name: it cannot pose as another group's key", () => {
    const forged = spaceOf({ memberId: "desk", spaceId: "w1", spaceLabel: "research\u0001work", spaceNamed: true });
    expect(forged.named).toBe(false);
    expect(sameSpace(forged, workOf("desk", "research"))).toBe(false);
  });

  test("the group of a session: none for the primary, or an empty or missing tag", () => {
    expect(groupOfSession("main", "main")).toBeNull();
    expect(groupOfSession(undefined, "main")).toBeNull();
    expect(groupOfSession("", "main")).toBeNull();
    expect(groupOfSession("research", "main")).toBe("research");
  });

  test("a grouped key is a key every bridge since 1.29.0 reads: the wire shape and the crew's checks hold", () => {
    expect(readSpace({ key: "research\u0001work", named: true, label: "work" })).toEqual(workOf("desk", "research"));
    const unnamed = spaceOf({ memberId: "desk", spaceId: "w1", spaceLabel: "w1", group: "research" });
    expect(unnamed.key).toBe("desk\u0000research\u0001w1");
    expect(readSpace({ ...unnamed })).toEqual(unnamed);
    const message: WalkyMessage = {
      v: 1,
      id: "wt_aaaaaaaaaaa1",
      kind: "agent",
      from: { memberId: "desk", address: "desk/w1:p1#aaaa", harness: "agent-x", label: "repo#main", space: unnamed },
      to: "laptop/w1:p2",
      replyTo: null,
      at: 1,
      body: "hello",
      signer: "desk",
      signature: "c2ln",
    };
    expect(checkCrewMessage(message)).toBeNull();
    // The signed line is the key as JSON: one line, the separator escaped.
    expect(canonicalMessage(message).split("\n")).toContain('space "desk\\u0000research\\u0001w1"');
    expect(readMessage(JSON.parse(JSON.stringify(message)))?.from.space).toEqual(unnamed);
  });
});

describe("the border", () => {
  /** An agent's message from `sender` in `from`, to the pane `target` (session `main` of its bridge) in `space`. */
  const input = (sender: string, from: WalkySpace, target: string, space: WalkySpace): BorderInput => ({
    message: { kind: "agent", replyTo: null, from: { address: sender, space: from } },
    sender,
    target: { address: target, space, pane: { session: "main", paneId: target.slice(target.indexOf("/") + 1), instance: "bbbb" }, instance: "bbbb" },
    replyParent: null,
    signerVersion: "current",
  });

  test("on one machine a pane of another group with the same space name is outside; `--outside` still reaches it", () => {
    const research = input("desk/w1:p1#aaaa", workOf("desk", "research"), "desk/w1:p2", workOf("desk"));
    expect(borderVerdict(research)).toEqual({ refuse: OUTSIDE_YOUR_SPACE });
    expect(borderVerdict({ ...research, message: { ...research.message, outside: true } })).toEqual({ via: "outside" });
    expect(borderVerdict(input("desk/w1:p1#aaaa", workOf("desk", "research"), "desk/w1:p2", workOf("desk", "research")))).toEqual({ via: "in" });
  });

  test("across machines the same name passes as `in`, whatever group either side is in", () => {
    expect(borderVerdict(input("laptop/w1:p1#aaaa", workOf("laptop", "research"), "desk/w1:p2", workOf("desk")))).toEqual({ via: "in" });
    expect(borderVerdict(input("laptop/w1:p1#aaaa", workOf("laptop"), "desk/w1:p2", workOf("desk", "research")))).toEqual({ via: "in" });
  });

  test("a sender pane of this bridge in another session is not `in`, even when the keys are equal (a key logged before the group joined it)", () => {
    const old = input("desk/w1:p1#aaaa", workOf("desk"), "desk/w1:p2", workOf("desk"));
    expect(borderVerdict({ ...old, senderSession: "research" })).toEqual({ refuse: OUTSIDE_YOUR_SPACE });
    expect(borderVerdict({ ...old, senderSession: null })).toEqual({ refuse: OUTSIDE_YOUR_SPACE });
    expect(borderVerdict({ ...old, senderSession: "main" })).toEqual({ via: "in" });
    // Across machines the session of this bridge says nothing.
    expect(borderVerdict({ ...input("laptop/w1:p1#aaaa", workOf("laptop"), "desk/w1:p2", workOf("desk")), senderSession: "research" })).toEqual({ via: "in" });
  });
});

// ── Delivery on one bridge with two Herdr sessions ──────────────────────────────────────────────

class FakeHost implements WalkyHost {
  readonly sends: { pane: string; id: string }[] = [];
  readonly states = new Map<string, SendResult>();
  answer: SendResult = { outcome: "sent" };
  constructor(public list: WalkyPane[]) {}
  panes(): readonly WalkyPane[] {
    return this.list;
  }
  async send(target: WalkyPane, sendId: string, _text: string, _hold?: WalkyHold): Promise<SendResult> {
    this.sends.push({ pane: target.paneId, id: sendId });
    this.states.set(sendId, this.answer);
    return this.answer;
  }
  sendState(sendId: string): SendResult | null {
    return this.states.get(sendId) ?? null;
  }
  cancelHeld(): void {}
}

/** A bridge over `panes`. `root` and `start`: the state dir and clock of a bridge that ran before, for a restart. */
function rig(panes: WalkyPane[], over: Partial<WalkyServiceDeps> = {}, root = mkdtempSync(join(tmpdir(), "walky-group-")), start = 1_786_000_000_000) {
  roots.push(root);
  const clock = { now: start };
  const log = new WalkyLog(join(root, "walky"), () => clock.now);
  const host = new FakeHost(panes);
  const service = new WalkyService({
    log,
    host,
    memberId: null,
    enabled: () => true,
    machine: "desk",
    keyPem: () => null,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
    },
    ...over,
  });
  return { service, host, log, root, clock };
}

/** A pane in session `session`, keyed as index.ts keys it: under its group when that is not `main`. */
function herdrPane(session: string, paneId: string, label: string, memberId = "local", over: Partial<WalkyPane> = {}): WalkyPane {
  const space = spaceOfPane(memberId, { workspaceId: "w1", workspaceLabel: "work", workspaceNamed: true }, groupOfSession(session, "main"));
  return { session, paneId, agent: true, harness: "agent-x", label, state: "idle", activeAt: null, instance: `${paneId.slice(-1)}aaa`, terminal: true, off: false, space, ...over };
}

const agentOf = (pane: WalkyPane) => ({ kind: "agent" as const, pane });
const send = (id: string, to: string) => ({ id, to, body: "hello", replyTo: null });
const targetsOf = (answer: Awaited<ReturnType<WalkyService["send"]>>) => (answer.ok ? answer.receipts.map((receipt) => `${receipt.target} ${receipt.state}${receipt.reason === undefined ? "" : `: ${receipt.reason}`}`) : [answer.error]);

/** Workspace `work` in session `main` (w1:p1, w1:p2) and in session `research` (w1:p5, w1:p6). Pane ids differ: Herdr's may not. */
const twoSessions = () => [
  herdrPane("main", "w1:p1", "repo#main"),
  herdrPane("main", "w1:p2", "repo#feat"),
  herdrPane("research", "w1:p5", "repo#main"),
  herdrPane("research", "w1:p6", "repo#notes"),
];

describe("two Herdr sessions with a workspace of the same name", () => {
  test("`here` reaches only the sender's own group", async () => {
    const panes = twoSessions();
    const r = rig(panes);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa1", "here"), agentOf(panes[0]!)))).toEqual(["local/w1:p2 accepted"]);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa2", "here"), agentOf(panes[2]!)))).toEqual(["local/w1:p6 accepted"]);
  });

  test("a folder send stays in the group; `--outside` reaches the other group's folder too", async () => {
    const panes = twoSessions();
    const r = rig(panes);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa1", "repo"), agentOf(panes[0]!)))).toEqual(["local/w1:p2 accepted"]);
    expect(targetsOf(await r.service.send({ ...send("wt_aaaaaaaaaaa2", "repo"), outside: true }, agentOf(panes[0]!)))).toEqual(["local/w1:p2 accepted", "local/w1:p5 accepted", "local/w1:p6 accepted"]);
  });

  test("a direct send to the other group's pane is refused `outside your space`, and `--outside` takes it", async () => {
    const panes = twoSessions();
    const r = rig(panes);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa1", "local/w1:p5"), agentOf(panes[0]!)))).toEqual([`local/w1:p5 refused: ${OUTSIDE_YOUR_SPACE}`]);
    expect(targetsOf(await r.service.send({ ...send("wt_aaaaaaaaaaa2", "local/w1:p5"), outside: true }, agentOf(panes[0]!)))).toEqual(["local/w1:p5 accepted"]);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa3", "local/w1:p6"), agentOf(panes[2]!)))).toEqual(["local/w1:p6 accepted"]);
  });

  test("`who` rows carry the two keys apart", () => {
    const r = rig(twoSessions());
    expect(r.service.who().map((row) => `${row.address} ${row.space.key}`)).toEqual([
      "local/w1:p1#1aaa work",
      "local/w1:p2#2aaa work",
      "local/w1:p5#5aaa research\u0001work",
      "local/w1:p6#6aaa research\u0001work",
    ]);
  });

  test("one group only: every pane keys as before, and `here` reaches all of them", async () => {
    const panes = [herdrPane("main", "w1:p1", "repo#main"), herdrPane("main", "w1:p2", "repo#feat"), herdrPane("main", "w1:p3", "other#main")];
    expect(panes.every((pane) => pane.space.key === "work")).toBe(true);
    const r = rig(panes);
    expect(targetsOf(await r.service.send(send("wt_aaaaaaaaaaa1", "here"), agentOf(panes[0]!)))).toEqual(["local/w1:p2 accepted", "local/w1:p3 accepted"]);
  });
});

describe("a message logged by the build before this one", () => {
  // The old build keyed every pane by its name alone. Here it ran over the same panes, the sender in
  // `research` signed `work`, and the message waited in the log (held for a draft) across the update.
  const oldPanes = () => {
    const panes = twoSessions();
    return [panes[0]!, panes[1]!, { ...panes[2]!, space: workOf("local") }, panes[3]!];
  };
  /** The old build takes one message from `sender` to `local/w1:p2` and holds it; then the new build starts on the same state. */
  async function acrossTheUpdate(senderAt: number) {
    const before = rig(oldPanes());
    before.host.answer = { outcome: "held", reason: "draft_present" };
    // The old build took it: equal keys were one space then.
    expect(targetsOf(await before.service.send(send("wt_aaaaaaaaaaa1", "local/w1:p2"), agentOf(before.host.list[senderAt]!)))).toEqual(["local/w1:p2 accepted"]);
    const after = rig(twoSessions(), {}, before.root, before.clock.now + 60_000);
    return { after, sendId: sendIdOf("wt_aaaaaaaaaaa1", "local/w1:p2") };
  }

  test("a held message from another group's pane, under the old key, ends refused before it is typed: it never crosses", async () => {
    const { after, sendId } = await acrossTheUpdate(2);
    expect(after.service.deliverer.stillMeant(sendId, "main", "w1:p2")).toBe(false);
    // The Send Protocol's release check asked `stillMeant` and dropped the send, as it answers then; the
    // restart picks the send up again, and the second look names why.
    after.host.states.set(sendId, { outcome: "refused", reason: "pane_gone" });
    expect(after.service.deliverer.recover()).toBe(1);
    await after.service.deliverer.settled();
    expect(after.service.status("wt_aaaaaaaaaaa1").receipts[0]).toMatchObject({ state: "refused", reason: OUTSIDE_YOUR_SPACE });
    expect(after.log.inbox("main", "w1:p2", "2aaa")).toEqual([]);
    expect(after.host.sends).toEqual([]);
  });

  test("a held message between two panes of one group, under the old key, still goes: nothing is stranded", async () => {
    const { after, sendId } = await acrossTheUpdate(0);
    expect(after.service.deliverer.stillMeant(sendId, "main", "w1:p2")).toBe(true);
  });

  test("a logged message under the old key with no record of its sender pane: the pane by its address decides, and none is no pass", () => {
    const before = rig(twoSessions());
    // A record as a log from before sender panes were kept holds it, or a scope's leg a lead brought back: no sender placement.
    const message: WalkyMessage = { v: 1, id: "wt_aaaaaaaaaaa1", kind: "agent", from: { memberId: "local", address: "local/w1:p5#5aaa", harness: "agent-x", label: "repo#main", space: workOf("local") }, to: "local/w1:p2", replyTo: null, at: 1, body: "hello", signer: null, signature: null };
    const own: WalkyMessage = { ...message, id: "wt_aaaaaaaaaaa2", from: { ...message.from, address: "local/w1:p1#1aaa" } };
    for (const one of [message, own]) before.log.record(one, "local/w1:p2", { session: "main", paneId: "w1:p2", instance: "2aaa" }, { id: one.id, target: "local/w1:p2", state: "accepted", verified: "local", at: 1, by: "solo" }, null);
    const after = rig(twoSessions(), {}, before.root, before.clock.now + 60_000);
    const sendId = sendIdOf(message.id, "local/w1:p2");
    // The sender pane is in `research`: not the target's session.
    expect(after.service.deliverer.stillMeant(sendId, "main", "w1:p2")).toBe(false);
    // A sender of the first group, by its address, still passes.
    expect(after.service.deliverer.stillMeant(sendIdOf(own.id, "local/w1:p2"), "main", "w1:p2")).toBe(true);
    // The sender pane is gone: this bridge cannot place it, so it is not counted in the target's space.
    after.host.list = twoSessions().filter((pane) => pane.paneId !== "w1:p5");
    expect(after.service.deliverer.stillMeant(sendId, "main", "w1:p2")).toBe(false);
  });

  test("on a bridge with one session the key alone decides: nothing changed there, and a sender gone is no reason to refuse", () => {
    const before = rig([herdrPane("main", "w1:p1", "repo#main"), herdrPane("main", "w1:p2", "repo#feat")]);
    const message: WalkyMessage = { v: 1, id: "wt_aaaaaaaaaaa1", kind: "agent", from: { memberId: "local", address: "local/w1:p9#9aaa", harness: "agent-x", label: "repo#main", space: workOf("local") }, to: "local/w1:p2", replyTo: null, at: 1, body: "hello", signer: null, signature: null };
    before.log.record(message, "local/w1:p2", { session: "main", paneId: "w1:p2", instance: "2aaa" }, { id: message.id, target: "local/w1:p2", state: "accepted", verified: "local", at: 1, by: "solo" }, null);
    const after = rig([herdrPane("main", "w1:p2", "repo#feat")], {}, before.root, before.clock.now + 60_000);
    expect(after.service.deliverer.stillMeant(sendIdOf(message.id, "local/w1:p2"), "main", "w1:p2")).toBe(true);
  });

  test("a message this build logged keeps its key's word: its sender's pane may close before it is typed", async () => {
    const r = rig(twoSessions());
    r.host.answer = { outcome: "held", reason: "draft_present" };
    await r.service.send(send("wt_aaaaaaaaaaa1", "local/w1:p6"), agentOf(r.host.list[2]!));
    r.host.list = twoSessions().filter((pane) => pane.paneId !== "w1:p5");
    expect(r.service.deliverer.stillMeant(sendIdOf("wt_aaaaaaaaaaa1", "local/w1:p6"), "research", "w1:p6")).toBe(true);
  });
});

// ── The crew ─────────────────────────────────────────────────────────────────────────────────────

const wire = (paneId: string, over: Partial<PaneWire> = {}): PaneWire =>
  // SAFETY: a test fixture carrying the fields `crewTargets` reads; the rest of the wire shape is irrelevant here.
  ({ paneId, agent: "agent-x", status: "idle", cwd: "/home/a/repo", workspaceId: "w1", workspaceLabel: "work", workspaceNamed: true, gitHead: { kind: "branch", name: "main" }, ...over }) as PaneWire;
const summary = (name: string, isPrimary: boolean): SessionSummary => ({ name, isPrimary, reachable: true, agents: 1, working: 0, blocked: 0 });

describe("the lead's list of a member's panes", () => {
  test("a member's pane in a second session keys under its group, as the member keys it itself", () => {
    const targets = crewTargets(
      [
        {
          memberId: "laptop",
          name: "laptop",
          reachable: true,
          body: { sessions: [summary("main", true), summary("research", false)], agents: [wire("w1:p1", { session: "main" }), wire("w1:p5", { session: "research" })], shellPanes: [], workspaces: [], tabs: [] },
        },
      ],
      true,
    );
    expect(targets.map((row) => `${row.address} ${row.space.key}`)).toEqual(["laptop/w1:p1 work", "laptop/w1:p5 research\u0001work"]);
    expect(targets[1]!.space).toEqual(workOf("laptop", "research"));
  });

  test("a member too old to widen tags no pane and lists no primary: every pane keys as before", () => {
    const targets = crewTargets([{ memberId: "laptop", name: "laptop", reachable: true, body: { sessions: [], agents: [wire("w1:p1"), wire("w1:p2")], shellPanes: [], workspaces: [], tabs: [] } }], true);
    expect(targets.map((row) => row.space.key)).toEqual(["work", "work"]);
  });

  test("a member whose list flags no primary: the first session listed is the first group, as the merge narrows to it", () => {
    const targets = crewTargets(
      [{ memberId: "laptop", name: "laptop", reachable: true, body: { sessions: [{ name: "main", reachable: true, agents: 1, working: 0, blocked: 0 }, { name: "research", reachable: true, agents: 1, working: 0, blocked: 0 }], agents: [wire("w1:p1", { session: "main" }), wire("w1:p5", { session: "research" })], shellPanes: [], workspaces: [], tabs: [] } }],
      true,
    );
    expect(targets.map((row) => row.space.key)).toEqual(["work", "research\u0001work"]);
  });
});

describe("version skew in a crew: the failure is always outside the space", () => {
  /** A row the lead's sweep holds for a member's pane. */
  const far = (memberId: string, paneId: string, space: WalkySpace, label = "repo#main"): WalkyTarget => ({ address: `${memberId}/${paneId}#bbbb`, memberId, machine: memberId, harness: "agent-x", label, state: "idle", space });
  const fromMember = (memberId: string, paneId: string, space: WalkySpace, to = "here"): WalkyMessage => ({
    v: 1,
    id: "wt_aaaaaaaaaaa1",
    kind: "agent",
    from: { memberId, address: `${memberId}/${paneId}#bbbb`, harness: "agent-x", label: "repo#main", space },
    to,
    replyTo: null,
    at: 1_786_000_000_000,
    body: "hello",
    signer: memberId,
    signature: "c2ln",
  });
  const leadRig = (remote: readonly WalkyTarget[], legs: string[]) =>
    rig([herdrPane("main", "w1:p1", "repo#main", "desk")], {
      memberId: "desk",
      knownMembers: () => ["desk", "laptop", "other"],
      remoteTargets: () => remote,
      routeRemote: async (m, members, panes): Promise<WalkyReceipt[]> => {
        legs.push(`${members} ${(panes ?? []).join(",")}`);
        return (panes ?? []).map((paneId) => ({ id: m.id, target: `${members}/${paneId}`, state: "accepted", verified: "lead", at: 1, by: members }));
      },
    });

  test("lead new, member new: `here` from a member's second session reaches that session on its machine and the name on every other", async () => {
    const legs: string[] = [];
    const r = leadRig([far("laptop", "w1:p1", workOf("laptop")), far("laptop", "w1:p5", workOf("laptop", "research")), far("laptop", "w1:p6", workOf("laptop", "research")), far("other", "w2:p1", workOf("other"))], legs);
    const receipts = await r.service.receive(fromMember("laptop", "w1:p5", workOf("laptop", "research")), "origin", false, "laptop");
    expect(receipts.map((receipt) => receipt.target)).toEqual(["desk/w1:p1", "laptop/w1:p6", "other/w2:p1"]);
    expect(legs).toEqual(["laptop w1:p6", "other w2:p1"]);
  });

  test("lead new, member old: the member signs its old key, and the lead's list keeps it out of the first group on its own machine", async () => {
    const legs: string[] = [];
    // The member in `research` signs `work`, the key its build gives every pane. The lead's sweep knows its session.
    const r = leadRig([far("laptop", "w1:p1", workOf("laptop")), far("laptop", "w1:p5", workOf("laptop", "research")), far("laptop", "w1:p6", workOf("laptop", "research")), far("other", "w2:p1", workOf("other"))], legs);
    const receipts = await r.service.receive(fromMember("laptop", "w1:p5", workOf("laptop")), "origin", false, "laptop");
    // Not laptop/w1:p1 (the first group's `work`, which the old key names): that would cross. Its own
    // group's pane is not reached either, the signed key does not name it: outside, the safe failure.
    expect(receipts.map((receipt) => receipt.target)).toEqual(["desk/w1:p1", "other/w2:p1"]);
    expect(legs).toEqual(["other w2:p1"]);
  });

  test("lead new, member old and not yet in the sweep: with any group on that machine, none of its panes is reached", async () => {
    const legs: string[] = [];
    const r = leadRig([far("laptop", "w1:p1", workOf("laptop")), far("laptop", "w1:p6", workOf("laptop", "research"))], legs);
    const receipts = await r.service.receive(fromMember("laptop", "w1:p5", workOf("laptop")), "origin", false, "laptop");
    expect(receipts.map((receipt) => receipt.target)).toEqual(["desk/w1:p1"]);
    expect(legs).toEqual([]);
  });

  test("lead old, member new: the old lead's list has no group, so a member's second session reaches nobody through it", () => {
    // What a lead before this change compares: the exact keys, its own rows keyed by name alone.
    const oldLeadRows = [workOf("laptop"), workOf("other")];
    const signed = workOf("laptop", "research");
    expect(oldLeadRows.some((row) => row.key === signed.key)).toBe(false);
  });

  test("lead old, member new: a routed `here` from the first group meets the member's own check, which keeps its second session out", async () => {
    // The old lead legs every `work` pane of the member, its second session's too. The member reads the pane now.
    const r = rig([herdrPane("main", "w1:p1", "repo#main", "laptop"), herdrPane("research", "w1:p5", "repo#main", "laptop")], { memberId: "laptop" });
    const message = fromMember("laptop", "w1:p9", workOf("laptop"));
    expect((await r.service.receive(message, "lead", true, "desk", "w1:p1")).map((receipt) => `${receipt.target} ${receipt.state}`)).toEqual(["laptop/w1:p1 accepted"]);
    expect((await r.service.receive(message, "lead", true, "desk", "w1:p5")).map((receipt) => `${receipt.target} ${receipt.state} ${receipt.reason ?? ""}`)).toEqual([`laptop/w1:p5 refused ${OUT_OF_SCOPE}`]);
  });

  test("an old member's message to a new member's pane on another machine: the name decides, as before", async () => {
    const r = rig([herdrPane("main", "w1:p1", "repo#main", "desk"), herdrPane("research", "w1:p5", "repo#main", "desk")], { memberId: "desk" });
    for (const paneId of ["w1:p1", "w1:p5"]) {
      const message = { ...fromMember("laptop", "w1:p9", workOf("laptop"), `desk/${paneId}`), id: paneId === "w1:p1" ? "wt_aaaaaaaaaaa1" : "wt_aaaaaaaaaaa2" };
      expect((await r.service.receive(message, "origin", true, "laptop")).map((receipt) => `${receipt.target} ${receipt.state} ${receipt.via}`)).toEqual([`desk/${paneId} accepted in`]);
    }
  });

  test("a new member's message from a second session to an old member: the old member compares the whole key, and the message is outside", () => {
    // An old bridge's border, rule 2: the keys are equal, exactly.
    const oldIn = (a: WalkySpace, b: WalkySpace) => a.key === b.key;
    expect(oldIn(workOf("desk", "research"), workOf("laptop"))).toBe(false);
    expect(oldIn(workOf("desk"), workOf("laptop"))).toBe(true);
  });
});
