import { cleanup, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { createMemoryRouter, RouterProvider } from "react-router";

import type { AsksSend } from "@/hooks/use-asks-send";
import { groupAsks, reviewOf } from "@/lib/hill/asks";
import { orderByClock } from "@/lib/hill/asks-board";
import type { AskDraft } from "@/lib/hill/asks-drafts";
import type { HillDecision } from "@/lib/hill/wire";
import { askAddress, askDecision } from "@/test/asks-fixtures";
import { withHeaderHost } from "@/test/header-host";
import { HILL_T0 } from "@/test/hill-fixtures";

import { AskConfirmSheet } from "./ask-confirm-sheet";
import { AskSendSheet } from "./ask-send-sheet";
import { cardsOf } from "./ask-screen";
import { AsksBoard } from "./asks-board";
import { HillHeader } from "./hill-view";

// A program's ask (M109 spec 04, build 2) says "the program" where an agent's ask says "the agent": the card for its own
// answer, the confirm sheet's note, field and ask-back line, the Send sheet's heading, and the Hill's count line. An
// agent's ask keeps its words. The catalog keys are `asks.*.program`.

const PROGRAM_FROM: HillDecision["from"] = { kind: "client", address: null, trickId: null, trickKey: null, memberId: "m_lodge", harness: null, label: "nightly-report", host: "lodge", trickHost: null };

const PROGRAM_ASK = askDecision({ id: "ak_prog", title: "Run the report again?", decision: { from: PROGRAM_FROM } });
const AGENT_ASK = askDecision({ id: "ak_agent", title: "Keep the route?", address: askAddress("w1:p1"), label: "collie lead" });

function confirm(ask: ReturnType<typeof askDecision>, pick: Parameters<typeof AskConfirmSheet>[0]["pick"]) {
  render(<AskConfirmSheet ask={ask} pick={pick} draft={{ intent: null, text: "" }} onConfirm={vi.fn()} onClose={vi.fn()} />);
}

describe("the ask's own-answer card", () => {
  it("tells a program what to do, and an agent as before", () => {
    const own = (ask: ReturnType<typeof askDecision>) => cardsOf(ask).find((card) => card.kind === "own")?.line;
    expect(own(PROGRAM_ASK)).toBe("Describe what the program should do instead.");
    expect(own(AGENT_ASK)).toBe("Describe what the agent should do instead.");
  });
});

describe("the confirm sheet of a program's ask", () => {
  it("names the program in the note's label", async () => {
    confirm(PROGRAM_ASK, { kind: "option", intent: "keep", byKey: true });
    expect(await screen.findByRole("textbox", { name: "Note for the program (optional)" })).toBeInTheDocument();
  });

  it("keeps the agent's note label for an agent's ask", async () => {
    confirm(AGENT_ASK, { kind: "option", intent: "keep", byKey: true });
    expect(await screen.findByRole("textbox", { name: "Note for the agent (optional)" })).toBeInTheDocument();
  });

  it("tells the program what to do in the own-answer field", async () => {
    confirm(PROGRAM_ASK, { kind: "own", byKey: false });
    expect(await screen.findByPlaceholderText("Tell the program what to do")).toBeInTheDocument();
  });

  it("keeps the agent's own-answer placeholder", async () => {
    confirm(AGENT_ASK, { kind: "own", byKey: false });
    expect(await screen.findByPlaceholderText("Tell the agent what to do")).toBeInTheDocument();
  });

  it("says the program sends the ask again after Ask back", async () => {
    confirm(PROGRAM_ASK, { kind: "more", byKey: false });
    expect(await screen.findByRole("dialog")).toHaveTextContent("The program resends this ask with the context you need.");
  });

  it("keeps the agent's Ask back line", async () => {
    confirm(AGENT_ASK, { kind: "more", byKey: false });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("The agent resends this ask with the context you need.");
    expect(dialog).not.toHaveTextContent("program");
  });
});

describe("the Send sheet of a program's asks", () => {
  const drafts = new Map<string, AskDraft>([["ak_prog", { intent: "keep", text: "" }]]);
  const sheet = (program: boolean | undefined) => {
    render(<AskSendSheet open onClose={vi.fn()} name="nightly-report" program={program} review={reviewOf([PROGRAM_ASK], drafts)} clock={{ kind: "unknown" }} state={{ phase: "idle" }} onSend={vi.fn()} />);
  };

  it("says what the program gets, and not a word of a session", async () => {
    sheet(true);
    const dialog = await screen.findByRole("dialog", { name: "Send to nightly-report" });
    expect(dialog).toHaveTextContent("What the program receives");
    expect(dialog).not.toHaveTextContent("What the agent receives");
    expect(dialog.querySelectorAll('[data-slot="notice"]')).toHaveLength(0);
  });

  it("says what the agent gets when no program asked", async () => {
    sheet(undefined);
    expect(await screen.findByRole("dialog")).toHaveTextContent("What the agent receives");
  });
});

describe("the board's Send sheet", () => {
  const send = (): AsksSend => ({ state: { phase: "idle" }, send: vi.fn(() => Promise.resolve(true)), reset: vi.fn() });
  const open = (ask: ReturnType<typeof askDecision>, key: string) => {
    const live = { lead: undefined, panes: [] };
    const drafts = new Map<string, AskDraft>([[ask.id, { intent: "keep", text: "" }]]);
    render(<AsksBoard sessions={orderByClock(groupAsks([ask]), live, HILL_T0)} live={live} now={HILL_T0} drafts={drafts} onOpen={vi.fn()} send={send()} sendRequest={key} />);
  };

  it("opens a program's Send with the program's words", () => {
    open(PROGRAM_ASK, "client:nightly-report");
    expect(screen.getByRole("dialog", { name: "Send to nightly-report" })).toHaveTextContent("What the program receives");
  });

  it("opens an agent's Send with the agent's words", () => {
    open(AGENT_ASK, askAddress("w1:p1"));
    expect(screen.getByRole("dialog")).toHaveTextContent("What the agent receives");
  });
});

describe("the Hill's count line", () => {
  const line = (asks: { count: number; sessions: number; programs?: number }) => {
    cleanup();
    const router = createMemoryRouter([{ path: "/hill", element: withHeaderHost(<HillHeader count={0} onBack={() => {}} asks={asks} />) }], { initialEntries: ["/hill"] });
    render(<RouterProvider router={router} />);
    return document.querySelector('[data-slot="hill-count"]')?.textContent;
  };

  it("counts programs as programs, never as sessions", () => {
    expect(line({ count: 1, sessions: 0, programs: 1 })).toBe("1 open from 1 program");
    expect(line({ count: 4, sessions: 0, programs: 2 })).toBe("4 open from 2 programs");
  });

  it("names no sender count when both kinds are open, and leaves an agent-only board as it was", () => {
    expect(line({ count: 5, sessions: 2, programs: 1 })).toBe("5 open");
    expect(line({ count: 5, sessions: 2, programs: 0 })).toBe("5 open in 2 sessions");
    expect(line({ count: 5, sessions: 2 })).toBe("5 open in 2 sessions");
    expect(line({ count: 1, sessions: 1 })).toBe("1 open in 1 session");
  });
});

describe("a Send never mixes a program's ask with an agent's", () => {
  it("groups them apart, so the phone builds no sheet that holds both (the bridge refuses such a Send)", () => {
    const sessions = groupAsks([PROGRAM_ASK, AGENT_ASK]);
    expect(sessions.map((session) => [session.key, session.program, session.asks.map((ask) => ask.id)])).toEqual([
      [askAddress("w1:p1"), false, ["ak_agent"]],
      ["client:nightly-report", true, ["ak_prog"]],
    ]);
  });
});

// What the Send sheet shows under "What the program receives" is what the program reads through the API: the choice, the
// option's number and label, and the note or words (bridge/hill/client-ask.ts, `askChoiceOf`). Never the agent's typed
// message. An agent's ask keeps that message byte for byte.
describe("the Send preview of a program's ask", () => {
  const preview = (ask: ReturnType<typeof askDecision>, draft: AskDraft) => reviewOf([ask], new Map([[ask.id, draft]])).message;
  const MORE = { intent: "more-context", text: "" };

  it("says more context is needed, with the note, and holds no command", () => {
    const text = preview(PROGRAM_ASK, { ...MORE, text: "Which night?" });
    expect(text).toBe("More context needed: Which night?");
    expect(text).not.toContain("collie walky");
    expect(text).not.toContain("--replaces");
    expect(text).not.toContain("collie");
    expect(text).not.toContain("ak_prog");
  });

  it("says more context is needed, with no note", () => {
    const text = preview(PROGRAM_ASK, MORE);
    expect(text).toBe("More context needed.");
    expect(text).not.toContain("collie walky");
    expect(text).not.toContain("--replaces");
  });

  it("shows an option as the program reads it, and an own answer as its words", () => {
    expect(preview(PROGRAM_ASK, { intent: "drop", text: "" })).toBe("Option 2: Drop the old route");
    expect(preview(PROGRAM_ASK, { intent: "keep", text: "Not on Monday" })).toBe("Option 1: Keep both routes. Note: Not on Monday");
    expect(preview(PROGRAM_ASK, { intent: "own", text: "Run it at six" })).toBe("Your own answer: Run it at six");
  });

  it("lists no open ask that stays open: the program is told nothing of it", () => {
    const other = askDecision({ id: "ak_prog2", title: "Send the mail?", decision: { from: PROGRAM_FROM } });
    const text = reviewOf([PROGRAM_ASK, other], new Map([["ak_prog", { intent: "keep", text: "" }]])).message;
    expect(text).toBe("Option 1: Keep both routes");
  });

  it("renders the Send sheet with the program's preview", async () => {
    render(<AskSendSheet open onClose={vi.fn()} name="nightly-report" program review={reviewOf([PROGRAM_ASK], new Map([["ak_prog", { ...MORE, text: "Which night?" }]]))} clock={{ kind: "unknown" }} state={{ phase: "idle" }} onSend={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "Send to nightly-report" });
    expect(dialog.querySelector('[data-slot="ask-send-message"]')?.textContent).toBe("More context needed: Which night?");
  });

  it("keeps an agent's message byte for byte", () => {
    const tail = "Send the ask again with a better background: collie walky ask ... --replaces ak_agent";
    expect(preview(AGENT_ASK, { ...MORE, text: "Which route?" })).toBe(`ak_agent "Keep the route?": I need more context. Note: Which route? ${tail}`);
    expect(preview(AGENT_ASK, MORE)).toBe(`ak_agent "Keep the route?": I need more context. ${tail}`);
    expect(preview(AGENT_ASK, { intent: "drop", text: "" })).toBe('ak_agent "Keep the route?": drop (Drop the old route).');
  });
});
