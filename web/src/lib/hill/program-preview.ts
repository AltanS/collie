// WHAT A PROGRAM GETS, AS THE SEND SHEET SHOWS IT (2026-11-27). A program's ask is answered as data: the bridge
// types nothing, and the program reads the choice, the option's number and label, and the person's note or words
// through `GET /api/client/ask/<id>` (bridge/hill/client-ask.ts, `askChoiceOf`). So the sheet shows one short line per
// answer in the person's language, never the agent's typed message (an id, a `collie walky ask` command, a "no answer
// yet" line for an ask that stays open). Phone only: the bridge does not import this file. Pure apart from `t`.

import { t } from "../i18n";
import type { MarkedAnswer } from "./answers-message";
import { HILL_MORE_CONTEXT, HILL_OWN_ANSWER } from "./wire";

/** The number the program reads for an option: the one in its intent (`option-<n>`), else its place in the ask. */
function optionNumber(answer: MarkedAnswer): number {
  const named = /^option-([1-5])$/u.exec(answer.intent);
  if (named !== null) return Number(named[1]);
  return answer.ask.options.findIndex((option) => option.intent === answer.intent) + 1;
}

/** One marked answer as the line the program's data comes to. */
export function programLine(answer: MarkedAnswer): string {
  const note = answer.text === null ? "" : answer.text.trim();
  if (answer.intent === HILL_MORE_CONTEXT) return note === "" ? t("asks.sendSheet.moreContext.program") : t("asks.sendSheet.moreContextNote.program", { note });
  if (answer.intent === HILL_OWN_ANSWER || answer.intent === "answer") return t("asks.sendSheet.own.program", { text: note });
  const label = answer.ask.options.find((option) => option.intent === answer.intent)?.label ?? answer.intent;
  const number = optionNumber(answer);
  return note === "" ? t("asks.sendSheet.option.program", { number, label }) : t("asks.sendSheet.optionNote.program", { number, label, note });
}

/** The preview of a Send to a program's asks: one line per answer, in the order given. */
export function programPreview(answers: readonly MarkedAnswer[]): string {
  return answers.map(programLine).join("\n");
}
