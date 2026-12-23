// The pane's model, as the small label above the belt says it.
//
// The bridge sends the model in the harness's own words (`PaneWire.model`): an id such as
// `claude-opus-5-5`, a `provider:model` pair from opencode and pi (`openrouter:openai/gpt-5.6-sol`),
// or the display name a Claude `/model` printed ("Fable 5.1", "Opus 5 (1M context)"). The label has
// room for one short word and a number, so this keeps the model's own name and drops the rest: the
// provider and gateway prefixes, a `[1m]` tag, a parenthesis, Claude's date suffix. Claude's ids are
// the one family rewritten into the words Claude Code itself shows ("Opus 5.5"); every other name is
// printed as the harness wrote it, because a guess at a vendor's casing is a wrong label.
//
// TEXT ONLY. The name comes out of a transcript on disk, so control characters are removed and the
// result is capped; React renders it as a text node and nothing ever parses it.

/** Longest label drawn. The element truncates too; this bounds what a strange file can put there. */
const MAX = 32;

const CLAUDE_ID = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i;

/** Text off a file on disk, with ANSI sequences removed whole and then any control character left. */
function withoutControls(raw: string): string {
  return (
    raw
      // oxlint-disable-next-line no-control-regex -- removing control characters is the point.
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
      .replace(/\p{Cc}/gu, "")
  );
}

/** What follows a colon that belongs to the model's name: Ollama's `:30b`, OpenRouter's `:free`, Bedrock's `:0`. */
const TAG = /^(?:\d\S*|latest|cloud|free)$/i;

/** The model's own name. `gateway/vendor/model` and `provider:model` both end in it, but it may hold a colon itself. */
function withoutProvider(name: string): string {
  const slash = name.lastIndexOf("/");
  if (slash !== -1) return name.slice(slash + 1);
  const rest = name.slice(name.indexOf(":") + 1);
  return TAG.test(rest) ? name : rest;
}

/** The short label for a pane's model, or null when there is nothing to show. */
export function modelLabel(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let name = withoutControls(raw)
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .trim();
  name = withoutProvider(name).trim();
  if (name === "" || name === "<synthetic>") return null;
  const claude = CLAUDE_ID.exec(name);
  if (claude !== null) {
    const family = claude[1] ?? "";
    const word = family.charAt(0).toUpperCase() + family.slice(1).toLowerCase();
    name = claude[3] === undefined ? `${word} ${claude[2] ?? ""}` : `${word} ${claude[2] ?? ""}.${claude[3]}`;
  }
  return name.length > MAX ? `${name.slice(0, MAX - 1)}…` : name;
}

/** Longest effort word drawn. A real one is under 10 (`minimal`, `xhigh`); this bounds a strange file. */
const EFFORT_MAX = 16;

/**
 * The effort beside the model, in the harness's own word (`high`, `xhigh`, `max`), or null when there
 * is nothing to show. Printed as the harness wrote it, with the same text-only treatment as the model:
 * control characters removed, the result capped (#463).
 */
export function effortLabel(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const word = withoutControls(raw).trim();
  if (word === "") return null;
  return word.length > EFFORT_MAX ? `${word.slice(0, EFFORT_MAX - 1)}…` : word;
}

// DOES THE SCREEN ALREADY SAY IT? Claude Code's statusline, Codex's footer and pi's footer print the
// model themselves, and the label above the belt would then say it twice. The rule is "the rows the
// phone shows near the bottom name the same model": compared as WORDS, not as a substring, so "Opus 5"
// is not found inside "Opus 5.5", and across spellings, so the label "Opus 5.5" is found in a
// statusline's "[Opus 5.5]", in a Claude id ("claude-opus-5-5") and in a gateway path
// ("openrouter/openai/gpt-5.6-sol" for the label "gpt-5.6-sol").

/** Words of one row of text: lower case, a digit-dash-digit run joined as a version ("5-5" is "5.5"). */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\d)[-_](?=\d)/g, "$1.")
    .split(/[^a-z0-9.]+/)
    .map((word) => word.replace(/^\.+|\.+$/g, ""))
    .filter((word) => word !== "");
}

function hasRun(haystack: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0) return false;
  for (let at = 0; at + needle.length <= haystack.length; at++) {
    if (needle.every((word, i) => haystack[at + i] === word)) return true;
  }
  return false;
}

/**
 * Whether any of `rows` names the model `label` stands for. `null` when there is nothing to judge:
 * no rows (a dialog owns the screen, or the pane has none) or no label. A row that is there and does
 * not name it is `false`, which is the only answer that may bring the label back.
 */
export function rowsNameModel(rows: readonly string[], label: string | null): boolean | null {
  if (label === null || rows.length === 0) return null;
  const wanted = wordsOf(label);
  return rows.some((row) => hasRun(wordsOf(row), wanted));
}
