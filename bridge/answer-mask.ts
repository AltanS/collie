// ── ONE MASK PER ANSWER, WHICHEVER BRIDGE MADE THE ANSWER ───────────────────────────────────────
// The answers that carry text a pane or an agent wrote, each with the mask `bridge/redact.ts` puts on
// it before a phone reads it: the mirror, a History page, a Chat body, a Changes diff, a Files body,
// and a pane's program-set title in the snapshot. Two callers use them and must agree to the byte:
// this bridge's own routes (server.ts), when the answer is made here, and a crew lead re-masking what
// a member sent (`bridge/crew/mask.ts`), because a member one release behind sent it unmasked. One
// function per answer, so the two cannot drift: a field masked here is masked on both paths.
//
// Every mask is the same width as what it hides, and the mask character matches no pattern, so
// running one of these over its own output changes nothing. That is what lets a lead mask a member's
// answer whatever the member's version: a 1.18 member's answer comes back byte for byte.
//
// Pure: no disk, no clock, no config. The `COLLIE_REDACT` switch is the caller's.

import type { ChangeCommitDiff, ChangeDiff, FileReadAnswer, FilesListing, PaneReadResponse, PaneRelation, RelationClaim, Suggestion } from "./types.ts";
import { redactEntry } from "./journal/text.ts";
import type { TranscriptEntry } from "./journal/types.ts";
import type { ProgramStatus } from "./mux/program-status.ts";
import { redactAnsi, redactText } from "./redact.ts";

/**
 * A mirror read with its text masked. The grid keeps its escapes and its columns (`redactAnsi`), and
 * the unwrapped rows (`logicalText`, plain on a split-URL repair or SGR-styled under `?logical=1`)
 * are masked on their plain text before any colour is kept (`redactAnsi(..., false)`). Key order is
 * the body's own, so the ETag hashed over it is stable.
 */
export function maskPaneRead<T extends PaneReadResponse>(body: T): T {
  const masked = { ...body, text: redactAnsi(body.text) };
  if (body.logicalText !== undefined) masked.logicalText = redactAnsi(body.logicalText, false);
  return masked;
}

/** A History page with every turn masked (`redactEntry`). Cursor, counts and flags are untouched. */
export function maskHistoryPage<T extends { entries: TranscriptEntry[] }>(page: T): T {
  return { ...page, entries: page.entries.map(redactEntry) };
}

/** A Chat body masked: the turns and, on a live window, the queued messages. */
export { redactChatBody as maskChatBody } from "./journal/live.ts";

/**
 * A Changes diff with its text masked, when the mask is on. A diff is file content, and file content
 * is where a key sits: a `.env` an agent edited, a config with a token in it. The mask keeps every
 * line and every column, so the hunk headers still count what the view draws.
 */
export function maskDiff<TDiff extends ChangeDiff | ChangeCommitDiff>(answer: TDiff, redact: boolean): TDiff {
  if (!redact || !answer.available) return answer;
  return { ...answer, diff: redactText(answer.diff) };
}

/** A Files view answer with a file's text masked, as {@link maskDiff} masks a diff. A listing is names only. */
export function maskFileBody<TAnswer extends FilesListing | FileReadAnswer>(answer: TAnswer, redact: boolean): TAnswer {
  if (!redact || !answer.available || !("text" in answer)) return answer;
  return { ...answer, text: redactText(answer.text) };
}

/**
 * A pane with the words a program set masked: the terminal title a program in the pane wrote, the
 * title the agent gave its session in its journal (`agentTitle`), the free text of the program's own
 * status record (`programStatus.msg` and `.title`, mux/program-status.ts) and the agent's suggested
 * prompts. Each can hold a path, a command or a key; the operator's own label and the person's own name
 * in the harness are not touched. A suggestion is a draft a person may send, so a masked one would put
 * mask characters into the draft: a suggestion the mask would change is dropped, the others stay in
 * order, and a pane left with none loses the key.
 */
export function maskTerminalTitle<P extends PaneTitles>(pane: P): P {
  const titled = pane.terminalTitle === undefined ? pane : { ...pane, terminalTitle: redactText(pane.terminalTitle) };
  const named = titled.agentTitle === undefined ? titled : { ...titled, agentTitle: redactText(titled.agentTitle) };
  const said = named.programStatus === undefined ? named : { ...named, programStatus: maskProgramStatus(named.programStatus) };
  const worded = said.suggestions === undefined ? said : withSuggestions(said, maskSuggestions(said.suggestions));
  return maskRelationRole(worded);
}

/** The pane fields {@link maskTerminalTitle} reaches. */
interface PaneTitles {
  terminalTitle?: string;
  agentTitle?: string;
  programStatus?: ProgramStatus;
  relation?: PaneRelation;
  relationClaim?: RelationClaim;
  suggestions?: readonly Suggestion[];
}

/**
 * The role a program wrote on its pane (ADR 0204) masked, in the resolved relation and in the raw claim
 * that rides to a lead. The ids are the producer's opaque words and the grammar already keeps them short;
 * the role is a free word, so it takes the title's mask.
 */
function maskRelationRole<P extends PaneTitles>(pane: P): P {
  const role = pane.relation?.role;
  const related = pane.relation === undefined || role === undefined ? pane : { ...pane, relation: { ...pane.relation, role: redactText(role) } };
  const claim = related.relationClaim;
  const tag = claim?.tag;
  if (claim === undefined || tag?.role === undefined) return related;
  return { ...related, relationClaim: { ...claim, tag: { ...tag, role: redactText(tag.role) } } };
}

/** The suggestions the mask leaves as they are; one it would change is dropped, not masked. */
function maskSuggestions(list: readonly Suggestion[]): Suggestion[] {
  return list.filter((suggestion) => redactText(suggestion.text) === suggestion.text);
}

/** The pane with `kept` as its suggestions, or with no such key when none are left. */
function withSuggestions<P extends { suggestions?: readonly Suggestion[] }>(pane: P, kept: readonly Suggestion[]): P {
  const { suggestions: _dropped, ...rest } = pane;
  // SAFETY: `rest` is `pane` without its `suggestions`, and `suggestions` is optional on `P`, so both branches
  // are a `P`; TypeScript cannot see through the rest of a generic.
  return (kept.length === 0 ? rest : { ...rest, suggestions: kept }) as P;
}

/** A status record with its two free-text fields masked. Its words and its number are the protocol's. */
function maskProgramStatus(record: ProgramStatus): ProgramStatus {
  const said = record.msg === undefined ? record : { ...record, msg: redactText(record.msg) };
  return said.title === undefined ? said : { ...said, title: redactText(said.title) };
}

/**
 * A pane's todo list with its words masked. A task's subject and its present-tense form are text an
 * agent wrote, so they can hold a path, a command or a key. Ids and statuses are the bridge's own.
 */
export function maskTodoList<T extends { text: string; activeForm?: string }>(todos: readonly T[]): T[] {
  return todos.map((todo) => {
    const masked = { ...todo, text: redactText(todo.text) };
    if (todo.activeForm !== undefined) masked.activeForm = redactText(todo.activeForm);
    return masked;
  });
}

/**
 * A pane's running subagents with their descriptions masked. The description is the text the agent
 * wrote when it started the subagent, so it can hold a path, a command or a key. On a Claude row the
 * id, the type, the model and the times are Claude Code's own. A row read from the journal
 * (`transcript: false`) takes its id from a job name the agent chose, so that id is masked too.
 */
export function maskSubagentList<T extends { description: string; agentId?: string; transcript?: false }>(
  subagents: readonly T[],
): T[] {
  return subagents.map((subagent) => {
    const masked = { ...subagent, description: redactText(subagent.description) };
    if (subagent.transcript === false && subagent.agentId !== undefined) masked.agentId = redactText(subagent.agentId);
    return masked;
  });
}

/**
 * A pane's background jobs with their words masked. The command is a line the agent ran, and a key
 * passed on a command line is the commonest leak there is; the label is text the agent wrote, and the
 * job id may be a name it chose. Exit codes and times are numbers.
 */
export function maskJobList<T extends { id: string; label: string; command: string }>(jobs: readonly T[]): T[] {
  return jobs.map((job) => ({ ...job, id: redactText(job.id), label: redactText(job.label), command: redactText(job.command) }));
}

/** The pane fields an agent or a program wrote, which the mask reaches. */
interface PaneWords extends PaneTitles {
  todos?: readonly { text: string; activeForm?: string }[];
  subagents?: readonly { description: string }[];
  jobs?: readonly { id: string; label: string; command: string }[];
}

/** A pane with its program-set title, its todo list, its subagents and its jobs masked, whichever it carries. */
function maskPaneWords<P extends PaneWords>(pane: P): P {
  const titled = maskTerminalTitle(pane);
  const listed = titled.todos === undefined ? titled : { ...titled, todos: maskTodoList(titled.todos) };
  const agents = listed.subagents === undefined ? listed : { ...listed, subagents: maskSubagentList(listed.subagents) };
  return agents.jobs === undefined ? agents : { ...agents, jobs: maskJobList(agents.jobs) };
}

/**
 * A snapshot with every pane's program-set title, todo list, subagents and jobs masked. The lead's merged
 * snapshot carries its members' panes as the members sent them, so a member that does not mask sent
 * them in clear.
 */
export function maskSnapshotTitles<
  S extends {
    agents: readonly PaneWords[];
    shellPanes: readonly PaneTitles[];
  },
>(snapshot: S): S {
  return { ...snapshot, agents: snapshot.agents.map(maskPaneWords), shellPanes: snapshot.shellPanes.map(maskTerminalTitle) };
}

/**
 * A Sent answer (ADR 0107) with every line masked. A line that matched a pattern when it was sent was
 * never kept, so this changes a line only when the pattern list grew after it was recorded, or when a
 * member one release behind kept what this bridge would not. Every other field is untouched.
 */
export function maskSentAnswer<T extends { entries: readonly { line: string }[] }>(answer: T): T {
  return { ...answer, entries: answer.entries.map((entry) => ({ ...entry, line: redactText(entry.line) })) };
}

/** The words of one pin (M90): its text or, in a list, its excerpt; its anchor; and the one-line input of a tool card. */
interface PinWords {
  text?: string;
  excerpt?: string;
  anchor?: string;
  tool?: { name: string; input?: string };
}

/**
 * A pin with every word that leaves it masked. The file keeps the log's own words; only what leaves is
 * masked. Each mask is as wide as what it hides, so a `textLength` beside them stays true.
 */
export function maskPin<P extends PinWords>(pin: P): P {
  const masked = { ...pin };
  if (pin.text !== undefined) masked.text = redactText(pin.text);
  if (pin.excerpt !== undefined) masked.excerpt = redactText(pin.excerpt);
  if (pin.anchor !== undefined) masked.anchor = redactText(pin.anchor);
  if (pin.tool?.input === undefined) return masked;
  return { ...masked, tool: { ...pin.tool, input: redactText(pin.tool.input) } };
}

/** A pins answer, the list of a GET or the one pin of a POST or a GET by id, with every pin masked. */
export function maskPinsAnswer<T extends { pins?: readonly PinWords[]; pin?: PinWords }>(answer: T): T {
  const listed = answer.pins === undefined ? answer : { ...answer, pins: answer.pins.map(maskPin) };
  return listed.pin === undefined ? listed : { ...listed, pin: maskPin(listed.pin) };
}
