// The dock without the screen card of a question the pane also carries as data.
//
// An agent's plugin hands its question over (`AgentView.question`) while the same dialog stays open on the
// screen, so the screen's grammar lifts a card for it too. The card from data answers by id and wins; the
// other one is taken out here. Everything else stays, because another dialog may be on the screen: a
// subagent's permission, or one this version cannot read.
//
// Only an agent's question draws a wizard, a multi-select or a preview-select. A prompt-select may be any
// single-choice dialog, so it must carry the question's own labels, from its first row on (the dialog adds
// rows of its own below them).

import type { Block } from "./blocks";
import type { Ask, AskField } from "./types";

const plain = (label: string): string => label.replace(/\s+/gu, " ").trim();

function asks(field: AskField, rows: readonly { readonly label: string }[]): boolean {
  const options = field.options ?? [];
  return options.length > 0 && options.every((option, at) => plain(option.label) === plain(rows[at]?.label ?? ""));
}

function drawsQuestion(block: Block, ask: Ask): boolean {
  switch (block.kind) {
    case "wizard":
    case "multi-select":
    case "preview-select":
      return true;
    case "prompt-select":
      return block.prompt.family === "select" && (ask.fields ?? []).some((field) => asks(field, block.prompt.options));
    default:
      return false;
  }
}

/** The blocks the card dock draws: all of them, or all but the open question's own screen card. */
export function withoutQuestionCard(blocks: Block[], ask: Ask | undefined): Block[] {
  if (ask === undefined || !blocks.some((block) => drawsQuestion(block, ask))) return blocks;
  return blocks.filter((block) => !drawsQuestion(block, ask));
}
