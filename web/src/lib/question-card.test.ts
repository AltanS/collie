import { describe, expect, it } from "vitest";

import type { Block } from "./blocks";
import type { PromptFamily } from "./harness/prompt-model";
import { withoutQuestionCard } from "./question-card";
import type { Ask } from "./types";

// Which screen cards step back for a question the pane also carries as data.

const ASK: Ask = {
  id: "quest-1",
  kind: "questions",
  toolCallId: "quest-1",
  revision: 1,
  title: "Which colour?",
  itemId: "",
  options: [],
  fields: [{ id: "q1", label: "Which colour?", kind: "choice", options: [{ id: "q1.o1", label: "Deep red" }, { id: "q1.o2", label: "Blue" }] }],
};
const prompt = (family: PromptFamily, labels: string[]): Block => ({
  kind: "prompt-select",
  prompt: { question: "?", options: labels.map((label, at) => ({ label, keys: [String(at + 1)] })), family, coreSignature: "c", signature: "s" },
  lines: [],
});
const wizard: Block = { kind: "wizard", wizard: { phase: "question", steps: [], question: "?", options: [], signature: "s" }, lines: [] };

describe("withoutQuestionCard", () => {
  it("changes nothing, not even the list, without a question or without its card", () => {
    const blocks = [wizard];
    expect(withoutQuestionCard(blocks, undefined)).toBe(blocks);
    const other = [prompt("permission", ["Yes", "No"])];
    expect(withoutQuestionCard(other, ASK)).toBe(other);
  });

  it("takes out the question's own card: a wizard, or a select that carries its labels above the dialog's own rows", () => {
    expect(withoutQuestionCard([wizard], ASK)).toEqual([]);
    expect(withoutQuestionCard([prompt("select", ["Deep  red", "Blue", "Type something."])], ASK)).toEqual([]);
  });

  it("keeps every other dialog: a permission, and a select with other rows", () => {
    for (const block of [prompt("permission", ["Deep red", "Blue"]), prompt("select", ["Blue", "Deep red"]), prompt("select", ["Deep red"])]) {
      expect(withoutQuestionCard([block, wizard], ASK)).toEqual([block]);
    }
  });
});
