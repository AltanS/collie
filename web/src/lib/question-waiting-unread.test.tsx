import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CardWaitingCtx, ItemView } from "@/components/chat-cards";
import type { Block } from "./blocks";
import { itemsOf } from "./chat-items";
import { en } from "./i18n/messages/en";
import { waitingQuestionNote } from "./question-waiting";
import type { ChatEntry, ToolCall } from "./types";

// The one state that "Answer in the card below" cannot cover: a question is running and the screen
// shows a dialog the dock cannot answer, whether Collie cannot read it or can only read it. The newest
// running question card then says how to answer it, and nothing else about the notes moves.

const UNREAD = en["chat.question.unreadDialog"];
const READ_ONLY = en["chat.question.readOnlyDialog"];
const BELOW = en["chat.question.answerBelow"];
const WAITING = en["chat.question.waiting"];

const ask: ToolCall = {
  kind: "question",
  name: "question",
  summary: "Which?",
  questions: [{ question: "Which?", multiple: false, options: [{ label: "A" }, { label: "B" }] }],
};

const entry = (seq: number, ids: string[]): ChatEntry => ({
  uuid: `u${seq}`,
  ts: "2026-10-01T08:00:00.000Z",
  role: "assistant",
  seq,
  parts: ids.map((id) => ({ kind: "tool", name: "question", summary: "Which?", id, call: ask })),
});

const raw: Block = { kind: "raw", lines: [] };
const unreadBlock: Block = { kind: "unread-dialog", cancel: { key: "Escape", agent: "pi", signature: "s" }, lines: [] };
const readOnlyBlock: Block = {
  kind: "read-only-dialog",
  readOnly: { family: "permission", title: "Exec(sleep)", signature: "dialog rows" },
  lines: [],
};
const selectBlock: Block = {
  kind: "prompt-select",
  prompt: { question: "Which?", options: [], family: "select", coreSignature: "c", signature: "s" },
  lines: [],
};
const permissionBlock: Block = {
  kind: "prompt-select",
  prompt: { question: "Allow?", options: [], family: "permission", coreSignature: "c", signature: "s" },
  lines: [],
};

/** The stream's cards for these entries, drawn with the notes the host gives them. */
function drawn(entries: ChatEntry[], notes: ReturnType<typeof waitingQuestionNote>) {
  return render(
    <CardWaitingCtx.Provider value={notes}>
      {entries.flatMap((e) => itemsOf(e)).map((item) => <ItemView key={item.id} item={item} />)}
    </CardWaitingCtx.Provider>,
  );
}

describe("waitingQuestionNote with a dialog Collie cannot read", () => {
  const one = [entry(1, ["q1"])];

  it("puts the unread note on the running question when the Surface says unreadable", () => {
    expect(waitingQuestionNote(one, [raw], true)).toEqual({ q1: { id: "q1", note: UNREAD } });
  });

  it("puts it there when the dock shows the unread-dialog card, whatever the Surface says", () => {
    expect(waitingQuestionNote(one, [unreadBlock], false)).toEqual({ q1: { id: "q1", note: UNREAD } });
  });

  it("gives the note to the newest running question only", () => {
    const two = [entry(1, ["q1"]), entry(2, ["q2"])];
    expect(waitingQuestionNote(two, [raw], true)).toEqual({ q2: { id: "q2", note: UNREAD } });
    const inOneTurn = [entry(1, ["q1", "q2"])];
    expect(waitingQuestionNote(inOneTurn, [unreadBlock], false)).toEqual({ q2: { id: "q2", note: UNREAD } });
  });

  it("says the read-only note when the dock shows a dialog it read but cannot answer", () => {
    expect(waitingQuestionNote(one, [readOnlyBlock], false)).toEqual({ q1: { id: "q1", note: READ_ONLY } });
    expect(waitingQuestionNote(one, [readOnlyBlock], true)).toEqual({ q1: { id: "q1", note: READ_ONLY } });
    expect(READ_ONLY).not.toBe(UNREAD);
  });

  it("adds nothing with no dialog on the screen", () => {
    expect(waitingQuestionNote(one, [raw], false)).toEqual({});
    expect(waitingQuestionNote(one, [], false)).toEqual({});
  });

  it("keeps the card-below note when the dock reads the question, whatever the Surface says", () => {
    expect(waitingQuestionNote(one, [selectBlock], false)).toEqual({ q1: { id: "q1", note: BELOW } });
    expect(waitingQuestionNote(one, [selectBlock], true)).toEqual({ q1: { id: "q1", note: BELOW } });
  });

  it("adds nothing when the dock reads some other dialog", () => {
    expect(waitingQuestionNote(one, [permissionBlock], true)).toEqual({});
  });

  it("adds nothing for a question that is done", () => {
    const done: ChatEntry = {
      ...entry(1, ["q1"]),
      parts: [{ kind: "tool", name: "question", summary: "Which?", id: "q1", call: ask, result: { text: "ok" } }],
    };
    expect(waitingQuestionNote([done], [raw], true)).toEqual({});
  });
});

describe("the question cards with that note", () => {
  const entries = [entry(1, ["q1"]), entry(2, ["q2"])];

  it("says the unread note on the newest card and the old sentence on an older one", () => {
    drawn(entries, waitingQuestionNote(entries, [raw], true));
    expect(screen.getAllByText(UNREAD)).toHaveLength(1);
    expect(screen.getAllByText(WAITING)).toHaveLength(1);
    // The note sits on the newest card.
    expect(screen.getByText(UNREAD).closest("[data-waiting]")?.getAttribute("data-waiting")).toBe("q2");
  });

  it("says Waiting for an answer with no dialog on the screen", () => {
    drawn(entries, waitingQuestionNote(entries, [raw], false));
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.getAllByText(WAITING)).toHaveLength(2);
  });

  it("says Answer in the card below when the dock reads the dialog", () => {
    const one = [entry(1, ["q1"])];
    drawn(one, waitingQuestionNote(one, [selectBlock], true));
    expect(screen.getByText(BELOW)).toBeInTheDocument();
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(screen.queryByText(WAITING)).toBeNull();
  });

  it("keeps the option rows as they are, with no button", () => {
    const one = [entry(1, ["q1"])];
    drawn(one, waitingQuestionNote(one, [raw], true));
    expect(screen.getByText("A")).toBeInTheDocument();
    expect(screen.getByText("B")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
