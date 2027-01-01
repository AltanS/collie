// Which running question card the dialog dock below the stream is asking about.
//
// A question tool call (opencode `question`, Claude Code AskUserQuestion) shows in Chat as a card
// with no result until somebody answers it. The answer itself is given in the dock, which draws the
// dialog the pane's screen shows as tappable options, in Chat mode as much as in the terminal. The
// card should say so, and that needs a join between two things that never name each other.
//
// THE SCREEN NEVER PRINTS THE CALL ID. A session log says "question q1 is open"; the pane says "a
// question dialog is open". Nothing on either side carries the other's key, so a join by identity
// does not exist. The only honest join is by count: exactly one waiting question in the session and
// exactly one question dialog on the screen. Then they are the same thing, because there is nothing
// else either could be.
//
// IT FAILS CLOSED. Two waiting questions, or two question dialogs, or none of one side, bind
// nothing: the card then says only what it always said, and no card ever claims a dialog that might
// be another's. Of the single-choice `prompt-select` families only `select` is a question. The
// others, `permission` (allow this tool call), `trust` (trust this folder) and `plan` (approve a
// plan), ask about something else, and a "question" note on them would be a lie. A menu, an unread
// dialog, a preview-select and an autocomplete are not question-shaped and do not bind.
//
// ONE STATE LEFT OVER: the screen shows a dialog that Collie cannot read (the dock then draws the
// unread-dialog card with its one key, or the Surface says `modal: unreadable`). No join exists, the
// dock has nothing to tap for the question, and the card's option rows look like buttons that do
// nothing. The newest running question card then says how to answer it (Keys, or the Terminal view)
// in the place of "Waiting for an answer". Only that one card and only then: an older card, a
// screen with no such dialog and a dialog the dock reads keep the notes they always had.
//
// Pure: no React, no DOM. `t()` is a synchronous lookup, so the note is in whatever language the
// dictionary holds when this runs, and a view that memoises the result keys it on the locale
// revision.

import type { Block } from "./blocks";
import type { CardWaiting } from "@/components/chat-cards";
import { itemsOf } from "./chat-items";
import { blockOwnsKeyboard } from "./harness/dialog-contract";
import { t } from "./i18n";
import type { ChatEntry } from "./types";

/** Whether a block is a lifted dialog of a kind a question tool call is answered in. */
function isQuestionDialog(block: Block): boolean {
  switch (block.kind) {
    case "prompt-select":
      return block.prompt.family === "select";
    case "wizard":
    case "multi-select":
      return true;
    default:
      return false;
  }
}

/**
 * Whether the dock has no card of its own for the dialog on the pane: no block that owns the keyboard
 * other than a key-only card — unread-dialog, the dock's way of saying it cannot read the screen, or
 * read-only-dialog, its way of saying it cannot answer what it read.
 */
function dockReadsNothing(blocks: readonly Block[]): boolean {
  return !blocks.some((block) => block.kind !== "unread-dialog" && block.kind !== "read-only-dialog" && blockOwnsKeyboard(block));
}

/**
 * The note to draw on the one running question card, keyed by that card's item id, or `{}` when the
 * join is not exact. An abandoned turn is not part of the conversation and is not read, exactly as
 * the stream does not draw it.
 *
 * `unreadDialog` is whether the pane's current Surface says a dialog Collie cannot read holds the
 * keys, or the dock already shows the unread-dialog card. It adds one note, to the newest running
 * question card, and changes no other result.
 */
export function waitingQuestionNote(entries: readonly ChatEntry[], blocks: readonly Block[], unreadDialog = false) {
  const running: string[] = [];
  for (const entry of entries) {
    if (entry.abandoned === true) continue;
    // The ids and the status come from the same function the stream draws its cards with, so the
    // key here is the key the card looks itself up by.
    for (const item of itemsOf(entry)) {
      if (item.kind === "tool" && item.tool.kind === "question" && item.status === "running") running.push(item.id);
    }
  }
  const [only] = running;
  if (only === undefined) return {};
  const joined = running.length === 1 && blocks.filter(isQuestionDialog).length === 1;
  if (!joined) return unreadNote(running[running.length - 1]!, blocks, unreadDialog);
  const note = { id: only, note: t("chat.question.answerBelow") } satisfies CardWaiting;
  return { [only]: note };
}

/** The unanswerable-dialog note on the newest running question card, or `{}` when this state does not hold. */
function unreadNote(newest: string, blocks: readonly Block[], unreadDialog: boolean) {
  const readOnly = blocks.some((block) => block.kind === "read-only-dialog");
  // A read-only block is fresher evidence than the Surface's generic `unreadable` word: the Surface
  // has no read-only modal claim. Only the unread card itself outranks it.
  const unread = blocks.some((block) => block.kind === "unread-dialog") || (unreadDialog && !readOnly);
  if (!unread && !readOnly) return {};
  if (!dockReadsNothing(blocks)) return {};
  const note = { id: newest, note: t(unread ? "chat.question.unreadDialog" : "chat.question.readOnlyDialog") } satisfies CardWaiting;
  return { [newest]: note };
}
