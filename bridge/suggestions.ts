// THE AGENT'S SUGGESTED NEXT PROMPTS — one value on a pane, `suggestions`, for every client (ADR 0200).
//
// A suggestion is text a program wrote: a Herdr pane token an agent published (`tag`), or the grey
// prompt suggestion a harness draws in its own empty input box (`ghost`). It is program text, so this
// file is the ONE place that cleans it, caps it and decides when a pane shows it. The reader of a tag
// (mux/herdr/client.ts), the reader of the box (surface/shadow.ts through the state engine), the
// crew lead that cleans a member's list again (crew/merge.ts) and the mask (answer-mask.ts) all call
// the functions here, so no two of them can drift.
//
// The text goes only into the snapshot (masked under COLLIE_REDACT, bridge/answer-mask.ts) and the
// crew body: never into the `see` view, a console line, the event bus, a receipt, the audit log, a
// trouble row, the install ping or a push payload (bridge/suggestions-seams.test.ts).

import { normalizeText } from "./session-title.ts";
import { stripAnsi } from "./journal/text.ts";
import type { AgentStatus, Suggestion, SuggestionSource } from "./types.ts";

/**
 * The contract number of the suggestion list, as `/api/config` publishes it (`suggestions`) and a crew
 * member announces it in its `hello`. `1`: the pane's `suggestions` is a list of `{text, source}` with at
 * most three entries, already gated on the agent's status. A client that reads no `suggestions` in the
 * config of a host must not look for the field on that host's panes.
 */
export const SUGGESTIONS_VERSION = 1;

/** How many suggestions a pane carries at most. */
export const SUGGESTION_MAX_COUNT = 3;

/** The longest suggestion, in graphemes. A tag is cut by Herdr at 80; the box of a harness may hold more. */
export const SUGGESTION_MAX_CHARS = 200;

/** A raw value longer than this (UTF-16 units) is not read at all: no cleaning runs on it. */
export const SUGGESTION_RAW_MAX = 8192;

/** The two places a suggestion comes from, as the wire names them. */
export const SUGGESTION_SOURCES: readonly SuggestionSource[] = ["tag", "ghost"];

/** The statuses in which an agent's suggestions are current: it has settled and waits for the next prompt. */
const SETTLED: ReadonlySet<AgentStatus> = new Set<AgentStatus>(["idle", "done"]);

/**
 * One suggestion's text as a line a person may read, or `undefined` when it says nothing: escapes
 * stripped, control and format characters gone, runs of blanks one space, cut at
 * {@link SUGGESTION_MAX_CHARS} graphemes (the one cleaner of program text, session-title.ts). A string past
 * {@link SUGGESTION_RAW_MAX} is nothing.
 */
export function cleanSuggestionText(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined || raw.length > SUGGESTION_RAW_MAX) return undefined;
  return normalizeText(stripAnsi(raw), SUGGESTION_MAX_CHARS);
}

/** The cleaned texts of a Herdr pane's tokens as suggestions of source `tag`, in the agent's order. */
export function tagSuggestions(texts: readonly string[] | undefined): Suggestion[] {
  if (texts === undefined) return [];
  return texts.map((text) => ({ text, source: "tag" as const }));
}

/** Whether a word is a source the wire names. A crew lead checks it before it reads a member's entry. */
export function isSuggestionSource(word: string): word is SuggestionSource {
  return SUGGESTION_SOURCES.some((source) => source === word);
}

/**
 * A list cleaned: each text by {@link cleanSuggestionText}, an entry that says nothing dropped, the same
 * text counted once (the first keeps its source), and at most {@link SUGGESTION_MAX_COUNT} left. The
 * order is the list's own.
 */
export function cleanSuggestions(list: readonly Suggestion[]): Suggestion[] {
  const out: Suggestion[] = [];
  for (const entry of list) {
    if (out.length === SUGGESTION_MAX_COUNT) break;
    const text = cleanSuggestionText(entry.text);
    if (text === undefined || out.some((have) => have.text === text)) continue;
    out.push({ text, source: entry.source });
  }
  return out;
}

/**
 * What a pane shows as its suggestions: nothing unless the agent has settled (`idle` or `done`), else
 * the agent's published tags in their order, then the harness's own ghost suggestion when there is room
 * and it says something new. The gate lives here, in the bridge, so every client gets it and none
 * keeps a copy of the rule: a client never needs the status to decide whether a list is stale.
 */
export function settleSuggestions(input: {
  readonly status: AgentStatus;
  readonly tags: readonly Suggestion[];
  /** The grey suggestion in the harness's empty box, as read; cleaned here. */
  readonly ghost?: string | null;
}): Suggestion[] {
  if (!SETTLED.has(input.status)) return [];
  const list = cleanSuggestions(input.tags);
  const ghost = cleanSuggestionText(input.ghost);
  if (ghost === undefined || list.length === SUGGESTION_MAX_COUNT || list.some((have) => have.text === ghost)) return list;
  return [...list, { text: ghost, source: "ghost" }];
}
