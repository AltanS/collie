// A part's question becomes one ask the phone answers by id, with no dialog read or walked.
//
// The agent's own question tool hands its questions to the part as data, and the part hands them on with
// `ask.open` (`askKind: "question"`). This module keeps each open one, gives the pane its {@link Ask}
// (kind `questions`, one field per question), and turns a person's answer into ONE `answer` command with
// the answers as the agent reads them: the question's own text to the answer's text.
//
// The desk dialog stays open beside it, and the first answer wins. The part's word settles the tap: `sent`
// is taken; `failed` with reason `desk`, or an ask closed first, is too late. Anything this module cannot
// show whole (a shape it does not know, a text past its limit, two questions or two options that read the
// same) is not taken: the part is told not to wait, and the screen road draws the dialog as before.
//
// The phone picks by id, never by text. A value that names no option of its question is the person's own
// words, which the desk dialog takes too ("Other").

import { randomUUID } from "node:crypto";

import { asJsonBoolean, asJsonObject, asJsonString, type JsonValue } from "../../web/src/lib/json.ts";
import { blockRule, byteLength, CAPS, cleanText, lineRule, type TextRule } from "../mux/durable/clean.ts";
import { muxOk, muxRefused, muxUnreachable, type MuxAnswerResult, type MuxOutcome } from "../mux/types.ts";
import type { AnswerRequest, AnswerValues, Ask, AskField, AskOption } from "../types.ts";
import type { PartAsk } from "./asks.ts";
import { ASK_WAIT_MAX_MS, type AskVerdict, type EnqueueOutcome } from "./hub.ts";
import type { CommandState, PaneAddress } from "./queue.ts";
import type { PartView } from "./registry.ts";
import type { QuestionAnswers } from "./wire.ts";

/** The ask kind the phone draws these with. */
export const QUESTIONS_KIND = "questions";
/** The most questions of one ask. More goes by the screen. */
export const QUESTIONS_MAX = 4;
/** The most options of one question: one list entry fewer than the answer route takes, which the own words need. */
export const OPTIONS_MAX = CAPS.choiceOptions - 1;
/** The longest answer a person may type to one question, in characters, as the phone counts them. */
export const OWN_WORDS_MAX = 2000;
/** How long a tap waits for the part's word. An open poll takes the answer in milliseconds. */
export const ANSWER_WORD_MS = 8000;

const QUESTION_RULE = blockRule(4096);
const HEADER_RULE = lineRule(256);
const LABEL_RULE = lineRule(1024);
const DESCRIPTION_RULE = blockRule(4096);
const PREVIEW_RULE = blockRule(12 * 1024);

/** One question: how the phone shows it, and the texts the agent knows it by. */
interface Question {
  /** The question's own text, as the agent sent it: the key of its answer. */
  readonly text: string;
  readonly field: AskField;
  /** Option id to the option's own label, as the agent sent it. */
  readonly labels: ReadonlyMap<string, string>;
}

/** A text as the phone may show it: cleaned, never cut. Null when it is missing, empty or past its limit. */
function shown(value: JsonValue | undefined, rule: TextRule): string | null {
  const text = asJsonString(value);
  if (text === undefined || byteLength(text) > rule.maxBytes) return null;
  const clean = cleanText(text, rule).trim();
  return clean === "" ? null : clean;
}

/** An optional text: undefined when absent or empty, null when it is there and cannot be shown whole. */
function optional(value: JsonValue | undefined, rule: TextRule): string | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  return shown(value, rule);
}

const unique = (texts: readonly string[]): boolean => new Set(texts).size === texts.length;

function optionOf(value: JsonValue, id: string): { readonly label: string; readonly option: AskOption } | null {
  const row = asJsonObject(value);
  const label = asJsonString(row?.label);
  const face = shown(row?.label, LABEL_RULE);
  const description = optional(row?.description, DESCRIPTION_RULE);
  const preview = optional(row?.preview, PREVIEW_RULE);
  if (label === undefined || face === null || description === null || preview === null) return null;
  const option: AskOption = { id, label: face };
  if (description !== undefined) option.description = description;
  if (preview !== undefined) option.preview = preview;
  return { label, option };
}

function questionOf(value: JsonValue, id: string): Question | null {
  const row = asJsonObject(value);
  const text = asJsonString(row?.question);
  const label = shown(row?.question, QUESTION_RULE);
  const header = optional(row?.header, HEADER_RULE);
  const options = row?.options;
  if (text === undefined || label === null || header === null || !Array.isArray(options)) return null;
  if (options.length === 0 || options.length > OPTIONS_MAX) return null;
  const read = options.map((option, at) => optionOf(option, `${id}.o${String(at + 1)}`)).filter((option) => option !== null);
  if (read.length !== options.length || !unique(read.map(({ option }) => option.label))) return null;
  const field: AskField = { id, label, kind: "choice", required: true, options: read.map(({ option }) => option), own: true, maxLength: OWN_WORDS_MAX };
  if (header !== undefined) field.header = header;
  if (asJsonBoolean(row?.multiSelect) === true) field.multiple = true;
  return { text, field, labels: new Map(read.map(({ label: own, option }) => [option.id, own])) };
}

/** The questions of a part's ask, or null when one of them cannot be shown whole. Pure. */
export function questionsOf(input: JsonValue | null): readonly Question[] | null {
  const rows = asJsonObject(input ?? undefined)?.questions;
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > QUESTIONS_MAX) return null;
  const read = rows.map((row, at) => questionOf(row, `q${String(at + 1)}`)).filter((question) => question !== null);
  if (read.length !== rows.length || !unique(read.map(({ field }) => field.label))) return null;
  return read;
}

/** The ask as the phone draws it. */
export function questionAsk(id: string, questions: readonly Question[]): Ask {
  const [first] = questions;
  const title = questions.length === 1 ? (first?.field.label ?? "") : questions.map(({ field }) => field.header ?? field.label).join(", ");
  return { id, kind: QUESTIONS_KIND, toolCallId: id, revision: 1, title, itemId: "", options: [], fields: questions.map(({ field }) => field) };
}

/**
 * What the person chose, as the agent reads it: each question's own text to the chosen labels, in the order the
 * question lists them and joined as the desk joins them, the person's own words last. A string says why not. Pure.
 */
export function answersOf(questions: readonly Question[], values: AnswerValues): QuestionAnswers | string {
  if (Object.keys(values).some((id) => !questions.some(({ field }) => field.id === id))) return "The answer names a question this ask does not have.";
  const answers: [string, string][] = [];
  for (const { text, field, labels } of questions) {
    const value = values[field.id];
    if (value === undefined || value === true || value === false) return "A question has no answer.";
    const picks = Array.isArray(value) ? value : [value];
    const own = picks.filter((pick) => !labels.has(pick)).map((words) => words.trim());
    if (picks.length > 1 && field.multiple !== true) return "A question that takes one answer got more.";
    if (own.length > 1 || own.includes("")) return "A question has no answer.";
    if (own.some((words) => Array.from(words).length > OWN_WORDS_MAX)) return `An answer is longer than ${String(OWN_WORDS_MAX)} characters.`;
    const chosen = [...labels].filter(([id]) => picks.includes(id)).map(([, label]) => label);
    if (chosen.length + own.length === 0) return "A question has no answer.";
    answers.push([text, [...chosen, ...own].join(", ")]);
  }
  return Object.fromEntries(answers);
}

/** The ask with every shown text put through `mask`. The ids stay, and the answer goes by them. Pure. */
export function maskedAsk(ask: Ask, mask: (text: string) => string): Ask {
  const option = (row: AskOption): AskOption => {
    const out: AskOption = { ...row, label: mask(row.label) };
    if (row.description !== undefined) out.description = mask(row.description);
    if (row.preview !== undefined) out.preview = mask(row.preview);
    return out;
  };
  const field = (row: AskField): AskField => {
    const out: AskField = { ...row, label: mask(row.label), options: (row.options ?? []).map(option) };
    if (row.header !== undefined) out.header = mask(row.header);
    return out;
  };
  return { ...ask, title: mask(ask.title), fields: (ask.fields ?? []).map(field) };
}

/** The hub's half this module needs. */
export interface PartQuestionsDeps {
  enqueue(address: PaneAddress, command: { readonly id: string; readonly kind: "answer"; readonly ask: string; readonly answers: QuestionAnswers }): EnqueueOutcome;
  withdraw(id: string): boolean;
  waitFor(id: string, states: readonly CommandState[], ms: number): Promise<CommandState | null>;
  failReasonOf(id: string): string | null;
  readonly clock?: () => number;
  /** How long a tap waits for the part's word, {@link ANSWER_WORD_MS} by default. */
  readonly wordMs?: number;
}

interface Open {
  readonly partId: string;
  readonly address: PaneAddress;
  readonly questions: readonly Question[];
  readonly ask: Ask;
  /** The answer on its way: the tap's request id and the command it became. */
  sent: { readonly requestId: string; readonly command: string } | null;
}

const TOO_LATE: MuxOutcome<MuxAnswerResult> = muxOk({ kind: "too-late", replayed: false });

/** The open questions of every part, and the one road an answer takes to them. */
export class PartQuestions {
  /** By part id and ask id, oldest first. */
  private readonly open = new Map<string, Open>();

  constructor(private readonly deps: PartQuestionsDeps) {}

  /** An `ask.open` of a part: undefined when it is no question. The same ask id again is the part's next wait on it. */
  ask(part: PartView, ask: PartAsk): AskVerdict | undefined {
    if (ask.kind !== "question") return undefined;
    const key = keyOf(part.partId, ask.id);
    if (!this.open.has(key)) {
      const questions = questionsOf(ask.input);
      if (questions === null) return { wait: false };
      this.open.set(key, { partId: part.partId, address: part.address, questions, ask: questionAsk(ask.id, questions), sent: null });
    }
    return { wait: true, waitMs: ASK_WAIT_MAX_MS };
  }

  /** The oldest open question of a pane, or null. */
  askOf(address: PaneAddress): Ask | null {
    for (const entry of this.open.values()) if (at(entry, address)) return entry.ask;
    return null;
  }

  /** The part closed its ask: the desk answered, or the agent stopped asking. */
  closed(partId: string, askId: string): void {
    this.open.delete(keyOf(partId, askId));
  }

  /** The part is gone, and its questions with it. */
  gone(partId: string): void {
    for (const [key, entry] of Array.from(this.open)) if (entry.partId === partId) this.open.delete(key);
  }

  /**
   * A person's answer. Called by the answer route alone (`bridge/durable/answer.ts`), which keeps the receipt.
   * The same request id again waits on its own command, so one tap is one command; another tap meanwhile is late.
   */
  async answer(address: PaneAddress, request: AnswerRequest): Promise<MuxOutcome<MuxAnswerResult>> {
    const found = Array.from(this.open).find(([, entry]) => entry.ask.id === request.askId && at(entry, address));
    if (found === undefined) return TOO_LATE;
    const [key, entry] = found;
    if (entry.sent !== null && entry.sent.requestId !== request.requestId) return muxOk({ kind: "too-late", replayed: false, decided: { by: "phone", at: this.stamp() } });
    if (entry.sent === null) {
      if (!("values" in request)) return muxRefused("This ask takes an answer to each of its questions.");
      const answers = answersOf(entry.questions, request.values);
      if (!isAnswers(answers)) return muxRefused(answers);
      const command = `ans-${randomUUID().replaceAll("-", "")}`;
      const queued = this.deps.enqueue(address, { id: command, kind: "answer", ask: entry.ask.id, answers });
      if (!queued.ok) return queued.reason === "no-part" || queued.reason === "no-ask" ? TOO_LATE : muxRefused("The agent's plugin cannot take this answer. Answer it at the desk.");
      entry.sent = { requestId: request.requestId, command };
    }
    const { command } = entry.sent;
    const word = await this.deps.waitFor(command, ["sent", "failed", "withdrawn"], this.deps.wordMs ?? ANSWER_WORD_MS);
    if (word === "sent") {
      // Gone now, not at the part's `ask.close`: the next snapshot must not offer an answered question.
      this.open.delete(key);
      return muxOk({ kind: "taken", replayed: false });
    }
    // No poll took it: nothing was answered, and a later try is a new command.
    if (word === "queued" && this.deps.withdraw(command)) {
      entry.sent = null;
      return muxUnreachable("The agent's plugin did not take the answer. Try again.");
    }
    // Withdrawn by the ask's own close, or the part's word that the desk was first.
    if (word === "withdrawn" || (word === "failed" && this.deps.failReasonOf(command) === "desk")) {
      this.open.delete(key);
      return muxOk({ kind: "too-late", replayed: false, decided: { by: "program", at: this.stamp() } });
    }
    return muxOk({ kind: "unknown", detail: "The agent's plugin took the answer and did not confirm it." });
  }

  private stamp(): string {
    return new Date((this.deps.clock ?? Date.now)()).toISOString();
  }
}

const keyOf = (partId: string, askId: string): string => `${partId}\u0000${askId}`;
const at = (entry: Open, address: PaneAddress): boolean => entry.address.session === address.session && entry.address.paneId === address.paneId;
const isAnswers = (answers: QuestionAnswers | string): answers is QuestionAnswers => asJsonString(answers) === undefined;
