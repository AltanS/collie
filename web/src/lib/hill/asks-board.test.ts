import { describe, expect, it } from "vitest";

import { askAddress, askDecision, askPane } from "@/test/asks-fixtures";
import { HILL_T0 } from "@/test/hill-fixtures";

import { groupAsks } from "./asks";
import { askedWords, boardCountWords, clockWords, contextFacts, contextSummary, deckOf, headerLine, markWords, neighboursOf, nextUpHeading, orderByClock, pickChipOf, sendLineWords, sessionClock, sessionFootWords, sortSessionAsks, wordCount } from "./asks-board";

const NOW = HILL_T0 + 3_600_000;

function sessionsOf(...asks: ReturnType<typeof askDecision>[]) {
  return groupAsks(asks);
}

describe("the clock of a session", () => {
  it("is working while the pane works, whatever its cache says", () => {
    expect(sessionClock(askPane("w1:p1", { status: "working", cache: { warmMinutes: 4, now: NOW } }), NOW)).toEqual({ kind: "working" });
  });

  it("is warm with the minutes left, cold, or unknown", () => {
    expect(sessionClock(askPane("w1:p1", { cache: { warmMinutes: 4, now: NOW } }), NOW)).toEqual({ kind: "warm", msLeft: 240_000 });
    expect(sessionClock(askPane("w1:p1", { cache: "cold" }), NOW)).toEqual({ kind: "cold" });
    expect(sessionClock(askPane("w1:p1"), NOW)).toEqual({ kind: "unknown" });
    expect(sessionClock(null, NOW)).toEqual({ kind: "unknown" });
  });

  it("says each clock in words, and nothing for an unknown one", () => {
    expect(clockWords({ kind: "working" })).toBe("working");
    expect(clockWords({ kind: "cold" })).toBe("cold");
    expect(clockWords({ kind: "warm" })).toBe("warm");
    expect(clockWords({ kind: "warm", msLeft: 38 * 60_000 })).toBe("warm, 38 min left");
    expect(clockWords({ kind: "warm", msLeft: 30_000 })).toBe("warm, under 1 min left");
    expect(clockWords({ kind: "unknown" })).toBeNull();
  });
});

describe("the order of the sessions", () => {
  const live = {
    lead: undefined,
    panes: [
      askPane("w1:p1", { cache: "cold" }),
      askPane("w1:p2", { cache: { warmMinutes: 40, now: NOW } }),
      askPane("w1:p3", { cache: { warmMinutes: 5, now: NOW } }),
      askPane("w1:p4", { status: "working" }),
      askPane("w1:p5"),
    ],
  };
  const asks = ["w1:p1", "w1:p2", "w1:p3", "w1:p4", "w1:p5"].map((pane, at) => askDecision({ address: askAddress(pane), label: pane, at: HILL_T0 + at }));

  it("puts warm first with the fewest minutes left, then working, then unknown, then cold", () => {
    const order = orderByClock(sessionsOf(...asks), live, NOW).map((session) => session.label);
    expect(order).toEqual(["w1:p3", "w1:p2", "w1:p4", "w1:p5", "w1:p1"]);
  });

  it("keeps the place of a session the page drew before, and puts a new one on top", () => {
    const first = orderByClock(sessionsOf(...asks.slice(0, 3)), live, NOW);
    const held = first.map((session) => session.key);
    const again = orderByClock(sessionsOf(...asks), live, NOW, held);
    expect(again.map((session) => session.label)).toEqual(["w1:p4", "w1:p5", "w1:p3", "w1:p2", "w1:p1"]);
  });

  it("lets a session with no ask left drop out", () => {
    const held = orderByClock(sessionsOf(...asks), live, NOW).map((session) => session.key);
    const left = orderByClock(sessionsOf(...asks.slice(1)), live, NOW, held);
    expect(left.map((session) => session.label)).not.toContain("w1:p1");
  });
});

describe("the asks of one session", () => {
  it("sinks the unchecked ones to the end, each part in age order", () => {
    const a = askDecision({ title: "a", at: HILL_T0 + 1 });
    const b = askDecision({ title: "b", at: HILL_T0 + 2, mark: "unchecked" });
    const c = askDecision({ title: "c", at: HILL_T0 + 3 });
    const d = askDecision({ title: "d", at: HILL_T0, mark: "unchecked" });
    expect(sortSessionAsks([c, b, a, d]).map((ask) => ask.title)).toEqual(["a", "c", "d", "b"]);
  });

  it("sinks an ended ask with the unchecked ones, in age order", () => {
    const a = askDecision({ title: "a", at: HILL_T0 + 1, endedAt: HILL_T0 + 9 });
    const b = askDecision({ title: "b", at: HILL_T0 + 2, mark: "unchecked" });
    const c = askDecision({ title: "c", at: HILL_T0 + 3 });
    expect(sortSessionAsks([c, b, a]).map((ask) => ask.title)).toEqual(["c", "a", "b"]);
  });
});

describe("the deck", () => {
  it("walks the sessions in board order, each one's asks in their order", () => {
    const live = { lead: undefined, panes: [askPane("w1:p1", { cache: "cold" }), askPane("w1:p2", { cache: { warmMinutes: 9, now: NOW } })] };
    const asks = [askDecision({ id: "ak_a", address: askAddress("w1:p1") }), askDecision({ id: "ak_b", address: askAddress("w1:p2") }), askDecision({ id: "ak_c", address: askAddress("w1:p2"), at: HILL_T0 + 5 })];
    const deck = deckOf(orderByClock(groupAsks(asks), live, NOW));
    expect(deck.map((ask) => ask.id)).toEqual(["ak_b", "ak_c", "ak_a"]);
    expect(neighboursOf(deck, "ak_b")).toEqual({ previous: null, next: "ak_c" });
    expect(neighboursOf(deck, "ak_a")).toEqual({ previous: "ak_c", next: null });
    expect(neighboursOf(deck, "ak_zzz")).toEqual({ previous: null, next: null });
  });
});

describe("the words of the pages", () => {
  it("counts the words of a background", () => {
    expect(wordCount("")).toBe(0);
    expect(wordCount("  one   two\nthree ")).toBe(3);
  });

  it("sums up what is behind an ask, and says nothing when it holds nothing", () => {
    expect(contextSummary({ words: 165, images: 2, files: 1 })).toBe("165 words · 2 images · 1 file");
    expect(contextSummary({ words: 0, images: 1, files: 0 })).toBe("1 image");
    expect(contextSummary({ words: 0, images: 0, files: 0 })).toBeNull();
    const ask = askDecision({ body: "one two", files: [{ path: "a.md" }, { path: "b.md" }] });
    expect(contextFacts(ask)).toEqual({ words: 2, images: 0, files: 2 });
  });

  it("writes the header line and the age of an ask", () => {
    expect(askedWords(HILL_T0, HILL_T0 + 14 * 3_600_000)).toBe("asked 14 h ago");
    expect(headerLine(HILL_T0, { kind: "cold" }, HILL_T0 + 14 * 3_600_000)).toBe("asked 14 h ago · cold");
    expect(headerLine(HILL_T0, { kind: "unknown" }, HILL_T0 + 14 * 3_600_000)).toBe("asked 14 h ago");
  });

  it("writes the three marks", () => {
    const fresh = askDecision({ mark: "fresh" });
    expect(markWords("fresh", fresh)).toMatch(/^Asked \d{1,2}:\d{2}/u);
    expect(markWords("carried", askDecision({ mark: "carried", confirmedAt: HILL_T0 + 60_000 }))).toMatch(/^Still open\. The agent saw it \d{1,2}:\d{2}/u);
    expect(markWords("carried", askDecision({ mark: "carried" }))).toBe("Still open. The agent saw it.");
    expect(markWords("unchecked", askDecision({ mark: "unchecked" }))).toBe("You wrote in this session since. Not checked.");
  });

  it("writes the send line so that it always has words", () => {
    expect(sendLineWords(0, 4)).toEqual({ words: "No answers yet", action: null });
    expect(sendLineWords(2, 4)).toEqual({ words: "2 of 4 picked", action: "Send 2" });
  });

  it("counts a card's questions, the picked ones and the unchecked ones", () => {
    expect(boardCountWords(1, 0, 0)).toBe("1 question");
    expect(boardCountWords(4, 0, 0)).toBe("4 questions");
    expect(boardCountWords(4, 2, 0)).toBe("2 of 4 picked");
    expect(boardCountWords(4, 2, 1)).toBe("2 of 4 picked · 1 not checked");
  });
});

describe("what an ended session's list says", () => {
  const ended = () => askDecision({ id: "ak_e", at: HILL_T0, endedAt: HILL_T0 + 5 });
  const live = () => askDecision({ id: "ak_l", at: HILL_T0 + 1 });

  it("says the ended sentence in the foot of an ended session, in place of the count", () => {
    expect(sessionFootWords([ended(), live()], 1, 0)).toBe("Session ended. Resume it to answer.");
    expect(sessionFootWords([ended()], 1, 1)).toBe("Session ended. Resume it to answer.");
  });

  it("keeps the count in the foot of a live session", () => {
    expect(sessionFootWords([live(), askDecision({ id: "ak_m", at: HILL_T0 + 2 })], 1, 0)).toBe("1 of 2 picked");
    expect(sessionFootWords([live(), askDecision({ id: "ak_m", at: HILL_T0 + 2 })], 1, 1)).toBe("1 of 2 picked · 1 not checked");
  });

  it("says Picked, neutral, for a pick on an ended ask", () => {
    expect(pickChipOf(ended(), "Keep both routes")).toEqual({ words: "Picked: Keep both routes", tone: "neutral" });
  });

  it("says Picked, green, for a pick on a live ask, and turns it green again after the resume", () => {
    expect(pickChipOf(live(), "Keep both routes")).toEqual({ words: "Picked: Keep both routes", tone: "ok" });
    const resumed = askDecision({ id: "ak_e", at: HILL_T0 });
    expect(pickChipOf(resumed, "Keep both routes")).toEqual({ words: "Picked: Keep both routes", tone: "ok" });
  });

  it("heads the Next up card with the ask, or the count of picks, or the ended sentence when the session ended", () => {
    const session = (asks: ReturnType<typeof askDecision>[]) => groupAsks(asks)[0]!;
    expect(nextUpHeading({ kind: "ask", ask: live(), session: session([live()]) })).toBe(live().title);
    expect(nextUpHeading({ kind: "send", session: session([live()]), answered: 2, total: 4 })).toBe("2 of 4 picked");
    expect(nextUpHeading({ kind: "send", session: session([ended(), live()]), answered: 2, total: 4 })).toBe("Session ended. Resume it to answer.");
  });
});
