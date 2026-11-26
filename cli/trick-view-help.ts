import { createHash } from "node:crypto";

import { viewHelp, viewScopeLine } from "./trick-view.ts";

// The help a session gets for one trick's agent view: Collie's core view help (cli/trick-view.ts
// `viewHelp`), then the trick's own rules, from its APPROVED copy, between two frame lines (agent views
// SECURITY rule 10, V-A2). The bridge builds it (bridge/agent-view/service.ts `help`) and serves it only
// to a session whose view of the trick is on.
//
// THE FRAME. Each frame line starts with {@link VIEW_FRAME}, three U+2501 characters. A rules text is
// printable ASCII and line breaks only (schema `rulesTextProblems`), so no line of the author's can carry
// the frame: an author cannot end the frame early and write as Collie after it. A line before the frame
// says how long the rules are, in lines, so a reader can tell where they end even without the frame.
//
// THE RULES ID. A short hash of every rule text an agent view gives an agent: the core help with the
// session and the id itself as placeholders, and the trick's rules bytes. One id per trick and rules text:
// a change to a core rule, a kind, a value, a command, an example or the trick's rules changes it; a new
// session or a new binary path does not. The help prints it, and the bridge compares the id a
// `trick view <trick> start --rules <id>` carries with its own: a session that gave the current one holds
// the rules, and its next request comes without the `[rules: ...]` tail.

/** The id placeholder the hashed text holds. */
const RULES_ID = "{{VIEW_RULES_ID}}";

/** The mark every Collie frame line starts with: three U+2501 (box drawings heavy horizontal), never ASCII. */
export const VIEW_FRAME = "━━━";

/** The id of a rules text: the first 8 hex characters of its sha256. */
export function rulesIdOf(source: string): string {
  return createHash("sha256").update(source).digest("hex").slice(0, 8);
}

/** Every rule text one trick's view gives an agent, as the rules id hashes it. */
export function viewRulesSource(trick: string, rules: string): string {
  return `${viewHelp({ trick, session: null, rulesId: RULES_ID }).join("\n")}\n${rules}`;
}

const cache = new Map<string, string>();
const CACHE_MAX = 64;

/** The rules id of one trick's view with one rules text. */
export function viewRulesIdOf(trick: string, rules: string): string {
  const key = `${trick}\u0000${rules}`;
  const held = cache.get(key);
  if (held !== undefined) return held;
  if (cache.size >= CACHE_MAX) cache.clear();
  const id = rulesIdOf(viewRulesSource(trick, rules));
  cache.set(key, id);
  return id;
}

/** The author's rules as lines: the text split at its line breaks, the last empty piece dropped. */
function rulesLines(rules: string): string[] {
  const lines = rules.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** One author's text between two Collie frame lines: what it is, as the lines name it, and its lines. */
interface FramedText {
  /** What the text is, lower case, for example `the rules of the trick "morph"`. */
  readonly what: string;
  /** True when {@link what} is plural: it picks "follow"/"begin"/"end" or "follows"/"begins"/"ends". */
  readonly plural: boolean;
  readonly lines: readonly string[];
}

/** One line with the text's length, the opening frame line, the text as written, the closing frame line. */
function framedLines({ what, plural, lines }: FramedText): string[] {
  const s = plural ? "" : "s";
  return [
    `${what.charAt(0).toUpperCase()}${what.slice(1)} follow${s}: ${String(lines.length)} ${lines.length === 1 ? "line" : "lines"}, written by its author, between the two lines that start with ${VIEW_FRAME}.`,
    `${VIEW_FRAME} Collie: ${what} begin${s} ${VIEW_FRAME}`,
    ...lines,
    `${VIEW_FRAME} Collie: ${what} end${s} ${VIEW_FRAME}`,
  ];
}

/**
 * The trick's rules, framed: one line with their length, the opening frame line, the rules as written,
 * the closing frame line, and the scope sentence (rule 10). Every line but the rules is Collie's.
 */
export function framedRulesLines(trick: string, rules: string): string[] {
  return [
    ...framedLines({ what: `the rules of the trick "${trick}"`, plural: true, lines: rulesLines(rules) }),
    "Collie's rules above still hold where the trick's rules say otherwise.",
    viewScopeLine(trick),
  ];
}

/** The one character of {@link VIEW_FRAME}, U+2501. */
const FRAME_CHAR = /\u2501/gu;

/**
 * A trick's SKILL.md as `collie trick skill <id>` prints it, framed the way the rules are. A rules text is
 * printable ASCII by schema; a SKILL.md is any text, so the frame's guarantee is made here instead: every
 * U+2501 in the skill becomes an ASCII `-`. No line of the skill then holds {@link VIEW_FRAME}, so it cannot
 * end the frame early, and the guard cannot be undone by the text, because the output holds no U+2501 of
 * the author's at all. A drawn rule of U+2501 still reads as a rule. `trick` is a trick id (a-z, 0-9, -).
 */
export function framedSkillLines(trick: string, skill: string): string[] {
  return framedLines({ what: `the skill of the trick "${trick}"`, plural: false, lines: rulesLines(skill.replace(FRAME_CHAR, "-")) });
}

/** The whole help one session gets: the core help with its session and rules id filled in, then the framed rules. */
export function viewHelpWithRules({ binary, trick, session, rules, rulesId }: { readonly binary: string; readonly trick: string; readonly name?: string; readonly session: string; readonly rules: string; readonly rulesId: string }): string[] {
  return [...viewHelp({ trick, session, rulesId }), "", `Collie on this machine: ${binary}`, "", ...framedRulesLines(trick, rules)];
}
