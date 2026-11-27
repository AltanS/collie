import { describe, expect, it } from "vitest";

import { hillDecision, HILL_T0 } from "@/test/hill-fixtures";
import { t } from "../i18n";
import { asJsonObject, type JsonObject, type JsonValue } from "../json";
import type { WalkyLivePanes } from "../walky-names";
import { closedAskWhy, groupAsks, isProgramAsk, openAsksOf, programsLast, sessionFacts, sessionKeyOf, type AskDecision } from "./asks";
import { readHillDecision, readHillList } from "./reader";
import type { HillDecision } from "./wire";

// A program's ask on the phone (M109 spec 04, build 2): its own sender kind, its own group after the sessions', and
// the caption "A program asks: {name}". The bridge side is bridge/hill/client-ask*.test.ts.

const live: WalkyLivePanes = { panes: [], lead: "lodge" };

let n = 0;
function decision(from: HillDecision["from"], over: Partial<HillDecision> = {}): AskDecision {
  n += 1;
  const base = hillDecision({ id: `ak_${String(n).padStart(12, "0")}`, title: `Question ${String(n)}?`, from, at: HILL_T0 + n * 1000, ...over });
  return { ...base, ask: { words: false, files: [], root: null, mark: "fresh" } };
}

const PROGRAM: HillDecision["from"] = { kind: "client", address: null, trickId: null, trickKey: null, memberId: "m_lodge", harness: null, label: "nightly-report", host: "lodge", trickHost: null };
const AGENT: HillDecision["from"] = { kind: "agent", address: "lodge/w6:p3#tok1", trickId: null, trickKey: null, memberId: null, harness: "claude", label: "agent one", host: "lodge", trickHost: null };

/** A decision as the bridge serves it, as JSON. */
function served(d: HillDecision): JsonValue {
  // SAFETY: a HillDecision is plain JSON data (wire.ts): strings, numbers, booleans, null, arrays and objects.
  return JSON.parse(JSON.stringify(d)) as JsonValue;
}

describe("a program's ask on the phone", () => {
  it("a client's ask shows on the phone as a program's, with the token's stored name", () => {
    const program = decision(PROGRAM);
    const agent = decision(AGENT);
    const read = readHillDecision(served(program));
    expect(read?.from).toEqual(PROGRAM);
    expect(isProgramAsk(program)).toBe(true);
    expect(sessionKeyOf(program)).toBe("client:nightly-report");
    // Its own group, after every agent session's, whatever the order before.
    const sessions = programsLast(groupAsks(openAsksOf([program, agent])));
    expect(sessions.map((session) => [session.key, session.program])).toEqual([
      ["lodge/w6:p3#tok1", false],
      ["client:nightly-report", true],
    ]);
    const facts = sessionFacts(sessions[1]!, live);
    expect(facts).toMatchObject({ name: "nightly-report", program: true, gone: false, pane: null, status: null, line: t("asks.program.line") });
    expect(t("asks.program.caption", { name: facts.name })).toBe("A program asks: nightly-report");
    expect(t("asks.program.section")).toBe("Programs");
    // An agent session's facts say it is no program.
    expect(sessionFacts(sessions[0]!, live).program).toBe(false);
  });

  it("an older reader drops the new sender kind", () => {
    // An older phone build lists only `agent`, `trick` and `collie`. It reads `client` as it reads any kind it does not
    // know: the one decision is left out and the rest of the list stands. A kind this build does not know shows it.
    const program = decision(PROGRAM);
    const agent = decision(AGENT);
    const json = asJsonObject(served(program));
    const unknown: JsonObject = { ...json, from: { ...asJsonObject(json?.from), kind: "robot" } };
    expect(readHillDecision(unknown)).toBeNull();
    const list = readHillList({ rev: 3, open: [unknown, served(agent)], closed: [], closedTotal: 0 });
    expect(list?.open.map((d) => d.id)).toEqual([agent.id]);
    // And this build keeps the program's.
    expect(readHillList({ rev: 3, open: [served(program), served(agent)], closed: [], closedTotal: 0 })?.open.map((d) => d.id)).toEqual([program.id, agent.id]);
  });

  it("a program's ask that closed unanswered says only that it is closed, never that the agent took it back", () => {
    const base = { closedReason: "by the poster", supersededBy: null, answer: null } as const;
    expect(closedAskWhy({ ...base, state: "withdrawn", from: { kind: "client" } })).toEqual({ kind: "closed" });
    expect(closedAskWhy({ ...base, state: "expired", from: { kind: "client" } })).toEqual({ kind: "closed" });
    expect(closedAskWhy({ ...base, state: "withdrawn", from: { kind: "agent" } })).toMatchObject({ kind: "takenBack" });
    expect(closedAskWhy({ ...base, state: "answered", answer: { rid: "r", intent: "option-1", label: "Run it again now", text: null, by: "phone", at: 1, delivery: "none", trick: "none" }, from: { kind: "client" } })).toEqual({ kind: "answered", label: "Run it again now" });
  });
});
