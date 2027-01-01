import type { StartWhat } from "@/lib/api";
import { asJsonNumber, asJsonObject, asJsonString, parseJsonObject, type JsonValue } from "@/lib/json";
import { hostHealth, writeRefusal, type HostHealth } from "@/lib/host-health";
import { isMultiHost, leadHost } from "@/lib/hosts";
import { t } from "@/lib/i18n";
import { NEW_TEXT_PARAM } from "@/lib/nav";
import type { HarnessInfo, Launcher, LauncherItem, RecentRun, ServerSummary, WorktreeFolderChoice } from "@/lib/types";

// THE NEW PAGE'S RULES (M48 spec 01, ADR 0091, ADR 0093), apart from the route so each is tested
// without rendering it: which items are offered and which are listed as not working here, the one
// line that says what Start will do, the "Again" and Agent-or-Command memories, and when a request
// id may be reused.

/** Where the two "how to add one" links under the Agent and Command selects open: one docs section. */
export const NEW_PAGE_DOCS = {
  /** Collie's agent list is built in; the operator's way to add another is a `launchers.toml` row. */
  agent: "https://colliepwa.dev/docs/configure#your-own-launchers",
  command: "https://colliepwa.dev/docs/configure#your-own-launchers",
} as const;

/** The two halves of "what to start": an agent (one Collie knows, or an agent row) or a command (Shell or a row). */
export type Kind = "agent" | "shell";

/**
 * Which half a choice belongs to. A harness is an agent, the shell a command. A ROW is either (an
 * agent row has a harness; a command row has none), so pass the offer to tell them apart; without it
 * a row reads as a command, as it did before agent rows.
 */
export function kindOf(what: StartWhat, offer?: Offer): Kind {
  if (what.kind === "harness" || what.kind === "starter") return "agent";
  if (what.kind === "row" && offer?.agents.some((a) => whatKey(a.what) === whatKey(what)) === true) return "agent";
  return "shell";
}

/** One stable string per choice, for an option value and a React key. */
export function whatKey(what: StartWhat): string {
  if (what.kind === "harness") return `harness:${what.id}`;
  if (what.kind === "starter") return `starter:${what.id}`;
  if (what.kind === "row") return `row:${what.command}`;
  if (what.kind === "run") return `run:${what.line}`;
  return "shell";
}

/** The choice a {@link whatKey} names, or `null` for anything else (a missing or foreign `?pick=`). */
export function keyToWhat(key: string | null | undefined): StartWhat | null {
  if (key === undefined || key === null) return null;
  if (key === "shell") return { kind: "shell" };
  if (key.startsWith("harness:") && key.length > 8) return { kind: "harness", id: key.slice(8) };
  if (key.startsWith("row:") && key.length > 4) return { kind: "row", command: key.slice(4) };
  if (key.startsWith("starter:") && key.length > 8) return { kind: "starter", id: key.slice(8) };
  if (key.startsWith("run:") && key.length > 4) return { kind: "run", line: key.slice(4) };
  return null;
}

/** Which select an item key is listed in, or `null` when the offer holds no such item. */
export function kindOfKey(offer: Offer, key: string | undefined): Kind | null {
  if (key === undefined) return null;
  if (offer.agents.some((a) => a.key === key)) return "agent";
  if (offer.commands.some((c) => c.key === key)) return "shell";
  if (offer.recent.some((r) => r.key === key)) return "shell";
  return null;
}

/** Why one item is listed on the page but cannot be used here. */
export type Unavailable =
  /** An agent the machine knows but whose binary its login PATH does not have. */
  | { kind: "notFound" }
  /** A lead row whose pinned folder is not on that machine (ADR 0127). */
  | { kind: "noFolder" }
  /** The operator turned phone-added rows off on that machine (`[phone] adds = false`). */
  | { kind: "addsOff" }
  /** The operator has not turned typed lines on (`[phone] free_text`). */
  | { kind: "freeTextOff" }
  /** A command row or a one-off line never starts in a worktree: the switch is off and says so. */
  | { kind: "commandRow" }
  /** The operator turned one-off runs off on that machine (`[phone] run = false`); the history is listed, not usable. */
  | { kind: "runOff" }
  /** The machine's Collie is older than 1.19.0 and starts no agent by id. */
  | { kind: "olderCollie" }
  /** The chosen machine makes no worktree: its multiplexer cannot open a space, or it has no git (ADR 0126). */
  | { kind: "needsSpaceAndGit" }
  /** The machine is not taking writes: its own sentence (lib/host-health.ts). */
  | { kind: "machine"; sentence: string };

/** The reason as words: short enough to follow a name in brackets. */
export function unavailableText(reason: Unavailable): string {
  switch (reason.kind) {
    case "notFound":
      return t("newPage.reason.notFound");
    case "noFolder":
      return t("newPage.reason.noFolder");
    case "addsOff":
      return t("newPage.reason.addsOff");
    case "freeTextOff":
      return t("newPage.reason.freeTextOff");
    case "commandRow":
      return t("newPage.reason.commandRow");
    case "runOff":
      return t("newPage.reason.runOff");
    case "olderCollie":
      return t("newPage.reason.olderCollie");
    case "needsSpaceAndGit":
      return t("newPage.reason.needsSpaceAndGit");
    case "machine":
      return reason.sentence;
  }
}

/**
 * One thing the page can start: an agent Collie knows, a row (operator's or a phone's), or the
 * shell. Listed whether or not it can start here, with the reason when it cannot.
 */
export interface OfferItem {
  /** {@link whatKey} of `what`: the option value. */
  key: string;
  what: StartWhat;
  label: string;
  /** The harness whose mark draws beside it, when one reads it. */
  harness?: string;
  /** The line a row types. Also what the no-prompts confirm is kept under. */
  command?: string;
  /** A fixed folder, shown in place of the Folder field. */
  cwd?: string;
  /** The line skips permission prompts: badged, and confirmed once per device. */
  noPrompts: boolean;
  /** Whether it may start on a new worktree: agents and the shell, never a command row. */
  branch: boolean;
  unavailable: Unavailable | null;
  /** A starter a durable program offers (ADR 0102): it takes no folder and no text. Absent on every other item. */
  program?: true;
  /** The person's own agent: a row of the machine's `launchers.toml` or one made with "Add your own". Absent on a built-in. */
  own?: true;
}

/** The shell, which every machine can start. Its label is the page's own word (`newPage.shell`). */
export const SHELL_ITEM: OfferItem = { key: "shell", what: { kind: "shell" }, label: "Shell", noPrompts: false, branch: true, unavailable: null };

/**
 * One line of a machine's one-off history as the Command select offers it (ADR 0095). Its `label`
 * is the whole line and its `command` too, so the no-prompts confirm is kept under the line itself.
 */
export interface RecentItem extends OfferItem {
  what: { kind: "run"; line: string };
  line: string;
  /** The folder it last ran in, absolute, or `null` for home. Fills the Folder field on a pick. */
  runCwd: string | null;
}

export interface OfferInput {
  /** The chosen machine's answer: `null` when the answer is not in yet. */
  harnesses: readonly HarnessInfo[] | null;
  /** Every agent, row and the shell with its availability (a bridge from 1.19.0), else `null`. */
  items?: readonly LauncherItem[] | null;
  /** Whether that answer is in. With `harnesses` null, an older Collie. */
  loaded: boolean;
  rows: readonly Launcher[];
  /**
   * `adding.run` of the chosen machine: whether a one-off line may run there. `undefined` for a bridge
   * older than 1.19.0, which has neither the typed option nor a history to offer.
   */
  run?: boolean;
  /** The chosen machine's one-off history, newest first. Absent from an older bridge. */
  recentRuns?: readonly RecentRun[] | null;
  /** The chosen machine's refusal, when it takes no writes. */
  refusal?: string;
  /**
   * The chosen machine has no screen (its multiplexer's `paneGrid` is false). A machine like that
   * starts nothing but its program's starters, even before its list arrives or when the list is empty.
   */
  screenless?: boolean;
  /** Worktrees: whether the chosen machine can make one (`createWorktree` for that host and session). */
  canWorktree: boolean;
}

/** What the page offers. Nothing is ever simply hidden: an item that cannot run is listed with its reason. */
export interface Offer {
  /** The Agent select: agents Collie knows, agent rows, and off agent rows (disabled, with a reason). */
  agents: readonly OfferItem[];
  /** The Command select: Shell first, then the rows. */
  commands: readonly OfferItem[];
  /** The machine's one-off history, newest first: the select's "Recent" group. Empty for an older bridge. */
  recent: readonly RecentItem[];
  /** Whether "Type a command…" is offered: the machine's `[phone] run` switch is on. */
  canRun: boolean;
  /** Whether the machine starts a plain shell by `shell: true` (else the older `/api/workspace`). */
  shellById: boolean;
  /** Why there is no agent list at all (an older Collie), said under the Agent select. */
  agentsNote: Unavailable | null;
  /** Why the worktree switch is off, or `null` when it may be used. */
  branchBlocked: Unavailable | null;
  /**
   * The machine starts only what its program offers (ADR 0102): the built-in agents and the Shell
   * cannot start where there is no terminal, so they are not listed, and the page draws the starters
   * alone. True when the machine's list holds a program's starter, or when its multiplexer has no
   * screen at all (see {@link OfferInput.screenless}); the second covers a program that offers none yet.
   */
  startersOnly: boolean;
}

function reasonOf(reason: NonNullable<LauncherItem["reason"]>): Unavailable {
  switch (reason) {
    case "not_found":
      return { kind: "notFound" };
    case "no_folder":
      return { kind: "noFolder" };
    case "adds_off":
      return { kind: "addsOff" };
    case "free_text_off":
      return { kind: "freeTextOff" };
  }
}

/** One item of `GET /api/launchers` as the page holds it. */
function fromItem(item: LauncherItem): OfferItem {
  const what: StartWhat =
    "harness" in item.start
      ? { kind: "harness", id: item.start.harness }
      : "command" in item.start
        ? { kind: "row", command: item.start.command }
        : "starter" in item.start
          ? { kind: "starter", id: item.start.starter }
          : { kind: "shell" };
  const out: OfferItem = {
    key: whatKey(what),
    what,
    label: item.label,
    noPrompts: item.noPrompts,
    branch: item.branch,
    unavailable: item.available ? null : item.reason === undefined ? { kind: "notFound" } : reasonOf(item.reason),
  };
  if (item.harness !== undefined) out.harness = item.harness;
  if (item.command !== undefined) out.command = item.command;
  if (item.cwd !== undefined) out.cwd = item.cwd;
  if (item.source === "program") out.program = true;
  if (item.source === "operator" || item.source === "added") out.own = true;
  return out;
}

/**
 * The history as the select lists it. With the switch off (or unreported) every entry is unavailable
 * with `run_off`, whatever the entry said; with no switch reported at all (an older bridge) there is no
 * history to show.
 */
function recentItems(entries: readonly RecentRun[], run: boolean | undefined): RecentItem[] {
  if (run === undefined) return [];
  return entries.map((e) => ({
    key: `run:${e.line}`,
    what: { kind: "run", line: e.line },
    label: e.line,
    line: e.line,
    command: e.line,
    runCwd: e.cwd,
    noPrompts: e.noPrompts,
    branch: false,
    unavailable: run && e.available ? null : { kind: "runOff" },
  }));
}

/** A command row of an older bridge, which sends no `items`. */
function fromRow(row: Launcher): OfferItem {
  const out: OfferItem = {
    key: `row:${row.command}`,
    what: { kind: "row", command: row.command },
    label: row.label,
    command: row.command,
    noPrompts: row.noPrompts === true,
    branch: false,
    unavailable: null,
  };
  if (row.cwd !== undefined) out.cwd = row.cwd;
  return out;
}

/**
 * The page's offer for one machine. An agent that is not found stays in the list, disabled. An older
 * Collie and a machine that makes no worktree each become one reason.
 * A machine that takes no writes offers nothing, and its sentence is said beside the machine select.
 *
 * With `items` (a 1.19.0 bridge) the two lists are the bridge's, in its order. Without them the page
 * builds today's lists from `harnesses` and `launchers`.
 */
export function offerFor(input: OfferInput): Offer {
  const screenless = input.screenless === true;
  if (input.refusal !== undefined) {
    return {
      agents: [],
      commands: screenless ? [] : [SHELL_ITEM],
      recent: [],
      canRun: false,
      shellById: false,
      agentsNote: null,
      branchBlocked: { kind: "machine", sentence: input.refusal },
      startersOnly: screenless,
    };
  }
  const olderCollie = input.loaded && input.harnesses === null;
  let branchBlocked: Unavailable | null = null;
  if (!input.canWorktree) branchBlocked = { kind: "needsSpaceAndGit" };
  // An older Collie cannot be asked for a worktree from a folder either: the route is 1.19.0's.
  else if (olderCollie) branchBlocked = { kind: "olderCollie" };
  const listed = input.items ?? null;
  // A MACHINE WHOSE PROGRAM OFFERS STARTERS STARTS NOTHING ELSE (ADR 0102). Its built-in agents and its
  // Shell would need a terminal it does not have, so they are left out rather than listed and refused.
  // The rows of `source: "program"` say it directly; a screenless multiplexer says it before the list
  // is in and when the program offers none.
  const starters = listed === null ? [] : listed.filter((i) => i.source === "program");
  if (starters.length > 0 || screenless) {
    return {
      agents: starters.map(fromItem),
      commands: [],
      recent: [],
      canRun: false,
      shellById: true,
      agentsNote: null,
      branchBlocked,
      startersOnly: true,
    };
  }
  if (listed !== null) {
    const commands = listed.filter((i) => i.group === "commands").map(fromItem);
    return {
      agents: listed.filter((i) => i.group === "agents").map(fromItem),
      // The shell leads, whatever order a bridge sent it in.
      commands: [SHELL_ITEM, ...commands.filter((c) => c.what.kind !== "shell")],
      recent: recentItems(input.recentRuns ?? [], input.run),
      canRun: input.run === true,
      shellById: true,
      agentsNote: null,
      branchBlocked,
      startersOnly: false,
    };
  }
  return {
    agents: (input.harnesses ?? []).map((h) => ({
      key: `harness:${h.id}`,
      what: { kind: "harness", id: h.id },
      label: h.label,
      harness: h.id,
      noPrompts: false,
      branch: true,
      unavailable: h.found ? null : { kind: "notFound" },
    })),
    commands: [SHELL_ITEM, ...input.rows.map(fromRow)],
    // No `adding` block, no one-off runs: that is a bridge from before 1.19.0.
    recent: recentItems(input.recentRuns ?? [], input.run),
    canRun: input.run === true,
    shellById: input.harnesses !== null,
    agentsNote: olderCollie ? { kind: "olderCollie" } : null,
    branchBlocked,
    startersOnly: false,
  };
}

/**
 * Whether a start takes a folder. A starter does not: the program decides where it works, and the
 * bridge ignores a folder sent with one (ADR 0102). Nothing chosen asks for one, as it always did.
 * There is no prompt field on this page to hide beside it: a starter's `takesPrompt: false` is
 * already how the page behaves for every start (text is the pane's, once it exists).
 */
export function takesFolder(what: StartWhat | null): boolean {
  return what?.kind !== "starter";
}

/**
 * The order a person picks an agent to start in: their own agents first, in the order the machine stores them,
 * then the built-in agents that are installed, then the built-in agents that are not, each group in the order
 * it came in. Every list of agents to start draws through this (the New page's Agent select, the New tab
 * sheet). It orders the drawing only: the agent New opens on is chosen from the offer's own order
 * ({@link agentChoice}), so an own agent, which may skip permission prompts, never becomes the default by
 * standing first.
 */
export function agentsInPickOrder<T extends OfferItem>(agents: readonly T[]): T[] {
  const own = agents.filter((a) => a.own === true);
  const builtIn = agents.filter((a) => a.own !== true);
  return [...own, ...builtIn.filter((a) => a.unavailable === null), ...builtIn.filter((a) => a.unavailable !== null)];
}

/** The agents that can start now. */
export function startableAgents(offer: Offer): OfferItem[] {
  return offer.agents.filter((a) => a.unavailable === null);
}

/** The listed item `what` names, if the offer holds it. */
export function itemOf(offer: Offer, what: StartWhat): OfferItem | undefined {
  const key = whatKey(what);
  return offer.agents.find((i) => i.key === key) ?? offer.commands.find((i) => i.key === key) ?? offer.recent.find((i) => i.key === key);
}

/** Whether `what` is something the offer still holds and can start (a remembered choice may not be). */
export function offered(offer: Offer, what: StartWhat): boolean {
  if (what.kind === "shell") return true;
  // Any line may run once the machine allows it, whether or not its history still holds the line.
  if (what.kind === "run") return offer.canRun;
  return itemOf(offer, what)?.unavailable === null;
}

/** The key of the "Type a command…" option, and of the typed choice. Never the key of a start. */
export const TYPED_KEY = "typed";

/** The longest line the bridge runs, in code points (its `MAX_COMMAND_CHARS`). Only for the refusal's detail. */
export const MAX_RUN_CHARS = 200;

/** The longest a history line is in an option's text, in characters; the rest is an ellipsis. */
export const RECENT_OPTION_CHARS = 40;

/** One row of the Command select. */
export interface CommandOption {
  key: string;
  /** ALREADY TRANSLATED: the option's words, with "(No prompts)" and a reason in brackets. */
  text: string;
  disabled: boolean;
  /** `rows`: Just a shell and the configured rows. `recent`: the "Recent" group. `typed`: the last option. */
  group: "rows" | "recent" | "typed";
}

/**
 * THE COMMAND SELECT'S OPTIONS, from one function, in the order the select draws them: "Just a
 * shell", the configured rows, the "Recent" group (the machine's history, disabled with its reason
 * when the operator turned runs off), and last "Type a command…". The last two exist only on a
 * bridge that reports `adding.run`; "Type a command…" only while that switch is on.
 */
export function commandOptions(offer: Offer, shellLabel: string): CommandOption[] {
  const options: CommandOption[] = offer.commands.map((c) => ({
    key: c.key,
    text: optionText(c, shellLabel),
    disabled: c.unavailable !== null,
    group: "rows",
  }));
  for (const r of offer.recent) {
    options.push({ key: r.key, text: optionText(r, shellLabel), disabled: r.unavailable !== null, group: "recent" });
  }
  if (offer.canRun) options.push({ key: TYPED_KEY, text: t("newPage.typed.option"), disabled: false, group: "typed" });
  return options;
}

/** What the Command select shows: a start, or the typed choice (its line is a field of its own). */
export type CommandPick = StartWhat | { kind: "typed" };

/** The option value of a command pick. */
export function commandKey(pick: CommandPick): string {
  return pick.kind === "typed" ? TYPED_KEY : whatKey(pick);
}

/** The pick an option value names, or `null` for a value the offer does not hold. */
export function pickOfKey(offer: Offer, key: string): CommandPick | null {
  if (key === TYPED_KEY) return offer.canRun ? { kind: "typed" } : null;
  const what = keyToWhat(key);
  return what === null ? null : (itemOf(offer, what)?.what ?? null);
}

/** A typed line as it is sent and remembered: trimmed and in NFC, as the bridge cleans it. */
export function runLine(typed: string): string {
  return typed.trim().normalize("NFC");
}

/** A history line shortened for an option: at most {@link RECENT_OPTION_CHARS} characters. */
export function truncateLine(line: string): string {
  const chars = [...line];
  return chars.length <= RECENT_OPTION_CHARS ? line : `${chars.slice(0, RECENT_OPTION_CHARS - 1).join("")}…`;
}

/** The label a choice is shown and summarised with. */
export function whatLabel(what: StartWhat, offer: Offer, shellLabel: string): string {
  if (what.kind === "shell") return shellLabel;
  if (what.kind === "run") return what.line;
  return itemOf(offer, what)?.label ?? (what.kind === "row" ? what.command : what.id);
}

/** The words of one option: its label (a history line is shortened), then "(No prompts)", then the reason it cannot start, each in brackets. */
export function optionText(item: OfferItem, shellLabel: string): string {
  let text = item.what.kind === "shell" ? shellLabel : item.what.kind === "run" ? truncateLine(item.label) : item.label;
  if (item.noPrompts) text += ` (${t("newPage.noPrompts")})`;
  if (item.unavailable !== null) text += ` (${unavailableText(item.unavailable)})`;
  return text;
}

/**
 * Whether `what` may start on a new worktree: an agent, an agent row or the shell. A command row
 * may not. Nothing chosen may not.
 */
export function branchAllowed(offer: Offer, what: StartWhat | null): boolean {
  if (what === null) return false;
  if (what.kind === "shell") return true;
  if (what.kind === "run") return false;
  return itemOf(offer, what)?.branch ?? what.kind === "harness";
}

/**
 * Which half the page opens on: the one remembered for this machine, else the half Again's last start
 * was in, else Agent while the machine has an agent that starts (or its answer is not in yet), else
 * Command.
 */
export function defaultKind(offer: Offer, loaded: boolean, remembered: Kind | null, again: LastStart | null): Kind {
  // Starters are Agent-select rows. A machine that offers only those has no Command half to open on.
  if (offer.startersOnly) return "agent";
  if (remembered !== null) return remembered;
  if (again !== null) return kindOf(again.what, offer);
  return loaded && startableAgents(offer).length === 0 ? "shell" : "agent";
}

/** The agent the Agent select shows: the pick (an option key), else Again's, else the first that starts. `null` when none does. */
export function agentChoice(offer: Offer, pick: string | null, again: LastStart | null): OfferItem | null {
  const startable = startableAgents(offer);
  const has = (key: string | null): OfferItem | undefined => (key === null ? undefined : startable.find((a) => a.key === key));
  return has(pick) ?? (again === null ? undefined : has(whatKey(again.what))) ?? startable[0] ?? null;
}

/**
 * The command the Command select shows: the pick, else Again's, else Shell. A history line counts
 * only while the machine lists it and can run it; "Type a command…" only while the machine allows runs.
 */
export function commandChoice(offer: Offer, pick: CommandPick | null, again: LastStart | null): CommandPick {
  const holds = (c: CommandPick): boolean => {
    if (c.kind === "typed") return offer.canRun;
    const key = whatKey(c);
    return (
      offer.commands.some((o) => o.key === key && o.unavailable === null) ||
      offer.recent.some((o) => o.key === key && o.unavailable === null)
    );
  };
  if (pick !== null && holds(pick)) return pick;
  if (again !== null && holds(again.what)) return again.what;
  return { kind: "shell" };
}

/**
 * What Start would start: the Agent select's agent, or the Command select's command. The typed choice
 * is a one-off run of the line in its field, and nothing at all while the field is empty.
 */
export function whatFor(kind: Kind, agent: OfferItem | null, command: CommandPick, typedLine: string): StartWhat | null {
  if (kind === "agent") return agent === null ? null : agent.what;
  if (command.kind !== "typed") return command;
  const line = runLine(typedLine);
  return line === "" ? null : { kind: "run", line };
}

/** The `what` of the summary line: a one-off line reads "Runs `line`", the rest by their label. */
export function summaryWhat(what: StartWhat, offer: Offer, shellLabel: string): string {
  if (what.kind === "run") return t("newPage.summary.run", { line: what.line });
  return whatLabel(what, offer, shellLabel);
}

// ── The summary line ────────────────────────────────────────────────────────────────────────────

/** The parts of the one line above Start. The caller says it with `t()`. */
export interface SummaryParts {
  what: string;
  folder: string;
  /** The machine's name, only when there is a crew to tell machines apart in. */
  machine?: string;
  /** The new branch and where it starts, when the switch is on. */
  branch?: { name: string; base: string };
  /** The start takes no folder (a starter): the sentence names no folder. */
  noFolder?: true;
}

/** Which of the six summary sentences `parts` needs. */
export function summaryKey(
  parts: SummaryParts,
): "plain" | "machine" | "branch" | "branchMachine" | "starter" | "starterMachine" {
  if (parts.noFolder === true) return parts.machine === undefined ? "starter" : "starterMachine";
  if (parts.branch === undefined) return parts.machine === undefined ? "plain" : "machine";
  return parts.machine === undefined ? "branch" : "branchMachine";
}

/**
 * The folder as the bridge will use it, for the summary line. Empty is home. `~` and `~/x` and an
 * absolute path are themselves; a name with no leading `/` or `~` is a folder under home, as `cd
 * projects` is in a fresh shell (bridge `askedFolder`, one rule for every client). `home` is the
 * machine's own home, `""` before its answer is in: then `~` stands for it. Never rewritten
 * silently: this is what the person reads before Start.
 */
export function folderShown(typed: string, home: string): string {
  const text = typed.trim();
  if (text === "") return home || "~";
  if (text.startsWith("~") || text.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(text)) return text;
  return `~/${text.replace(/^(\.\/)+/u, "")}`;
}

// ── Again ───────────────────────────────────────────────────────────────────────────────────────
//
// The last start, per machine, on THIS device (localStorage): the page's first row repeats it. A
// branch start is not repeated blindly, since its name was used; tapping it fills the form with a
// fresh name instead. At most {@link MAX_AGAIN} machines are kept, the oldest dropped.

// The key keeps the name it had when this was a sheet: renaming it would drop what people stored.
export const AGAIN_KEY = "collie:new-sheet:again:v1";
export const MAX_AGAIN = 20;

/** One remembered start. */
export interface LastStart {
  what: StartWhat;
  /** What the page called it, so a row whose label moved still reads as it did. */
  label: string;
  /** The folder it ran in, as sent; `null` for home or a row's pinned folder. */
  cwd: string | null;
  /** Whether it started on a new branch, and in which folder kind. */
  branch: { folder: WorktreeFolderChoice } | null;
  at: number;
  /** An added account's id (M101), when the start used one. Absent for Default and for every start before accounts. */
  account?: string;
}

/** The stored file: one last start per machine key. */
interface AgainFile {
  [machine: string]: LastStart;
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function parseWhat(raw: JsonValue | undefined): StartWhat | null {
  const o = asJsonObject(raw);
  const kind = asJsonString(o?.kind);
  if (kind === "shell") return { kind: "shell" };
  const id = asJsonString(o?.id);
  if (kind === "harness" && id !== undefined && id !== "") return { kind: "harness", id };
  if (kind === "starter" && id !== undefined && id !== "") return { kind: "starter", id };
  const command = asJsonString(o?.command);
  if (kind === "row" && command !== undefined && command !== "") return { kind: "row", command };
  const line = asJsonString(o?.line);
  if (kind === "run" && line !== undefined && line !== "") return { kind: "run", line };
  return null;
}

function parseFolder(raw: JsonValue | undefined): WorktreeFolderChoice | null {
  const o = asJsonObject(raw);
  const kind = asJsonString(o?.kind);
  if (kind === "default") return { kind: "default" };
  const parent = asJsonString(o?.parent);
  if (kind === "parent" && parent !== undefined && parent !== "") return { kind: "parent", parent };
  return null;
}

function parseStart(raw: JsonValue | undefined): LastStart | null {
  const o = asJsonObject(raw);
  if (o === undefined) return null;
  const what = parseWhat(o.what);
  const label = asJsonString(o.label);
  const at = asJsonNumber(o.at);
  if (what === null || label === undefined || at === undefined) return null;
  const cwd = o.cwd === null ? null : asJsonString(o.cwd);
  if (cwd === undefined) return null;
  let branch: LastStart["branch"] = null;
  if (o.branch !== null && o.branch !== undefined) {
    const folder = parseFolder(asJsonObject(o.branch)?.folder);
    if (folder === null) return null;
    branch = { folder };
  }
  const account = asJsonString(o.account);
  return account === undefined || account === "" ? { what, label, cwd, branch, at } : { what, label, cwd, branch, at, account };
}

function readFile(storage: Pick<Storage, "getItem"> | undefined): AgainFile {
  let text: string | null = null;
  try {
    text = storage?.getItem(AGAIN_KEY) ?? null;
  } catch {
    return {};
  }
  const parsed = text === null ? undefined : parseJsonObject(text);
  const out: AgainFile = {};
  if (parsed === undefined) return out;
  for (const [machine, entry] of Object.entries(parsed)) {
    const start = parseStart(entry);
    if (start !== null) out[machine] = start;
  }
  return out;
}

/** The last start on `machine` (`""` is the lead or a solo install), or `null`. */
export function readAgain(machine: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): LastStart | null {
  return readFile(storage)[machine] ?? null;
}

/** Remember a start that worked. A storage that refuses keeps no memory. */
export function rememberAgain(
  machine: string,
  start: LastStart,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
): void {
  const file = readFile(storage);
  file[machine] = start;
  const kept = Object.entries(file)
    .toSorted(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_AGAIN);
  try {
    storage?.setItem(AGAIN_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // Private mode or a full quota: the next visit opens without an Again row.
  }
}

/**
 * Forget every machine's last start. The wipe at the end of a pairing runs it (lib/wipe.ts): the
 * entry names folders on the machines of that pairing, so it goes with the pairing.
 */
export function forgetAgain(storage: Pick<Storage, "removeItem"> | undefined = safeStorage()): void {
  try {
    storage?.removeItem(AGAIN_KEY);
  } catch {
    // Locked-down storage: there was nothing it could have kept.
  }
}

// ── Agent or Command ────────────────────────────────────────────────────────────────────────────
//
// Which half of "what to start" the page opens on, per machine, on THIS device. It is written the
// moment the segment is tapped (not only after a start), so a person who looks for a command, leaves
// and comes back finds the half they were in. No folder or name in it, only the word, so a wipe at the
// end of a pairing leaves it (it is a preference, as the hidden-machines list is).

export const KIND_KEY = "collie:new-page:kind:v1";

/** The remembered half on `machine` (`""` is the lead or a solo install), or `null`. */
export function readKind(machine: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): Kind | null {
  let text: string | null = null;
  try {
    text = storage?.getItem(KIND_KEY) ?? null;
  } catch {
    return null;
  }
  const value = asJsonString((text === null ? undefined : parseJsonObject(text))?.[machine]);
  return storedKind(value);
}

/**
 * A stored half as a {@link Kind}. The second half was called "command" before it was "Shell" (its
 * select is still labelled Command), and the file keeps its key, so the old word reads as `shell`
 * and nobody loses their choice.
 */
function storedKind(value: string | undefined): Kind | null {
  if (value === "agent") return "agent";
  if (value === "shell" || value === "command") return "shell";
  return null;
}

/** Remember the half chosen on `machine`. At most {@link MAX_AGAIN} machines are kept, the oldest dropped. */
export function rememberKind(
  machine: string,
  kind: Kind,
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = safeStorage(),
): void {
  let text: string | null = null;
  try {
    text = storage?.getItem(KIND_KEY) ?? null;
  } catch {
    return;
  }
  const kept = new Map<string, Kind>();
  for (const [key, value] of Object.entries((text === null ? undefined : parseJsonObject(text)) ?? {})) {
    const other = storedKind(asJsonString(value));
    if (key !== machine && other !== null) kept.set(key, other);
  }
  // Re-added last, so the oldest entries are the ones a full file drops.
  kept.set(machine, kind);
  try {
    storage?.setItem(KIND_KEY, JSON.stringify(Object.fromEntries([...kept].slice(-MAX_AGAIN))));
  } catch {
    // Private mode or a full quota: the page opens on its default half.
  }
}

// ── Request ids ─────────────────────────────────────────────────────────────────────────────────

/**
 * The fingerprint of one Start, to decide whether a retry may keep its request id. The bridge
 * replays a known id with the FIRST request's answer, so the id must name one request: the same
 * fingerprint keeps the id (a lost reply lands on its receipt), any other mints a new one.
 */
export function startFingerprint(parts: {
  machine: string;
  what: StartWhat;
  cwd: string;
  branch: { name: string; base: string; folder: WorktreeFolderChoice } | null;
  /** An added account's id (M101). The fingerprint of a start without one is what it always was. */
  account?: string | undefined;
}): string {
  const base = [parts.machine, whatKey(parts.what), parts.cwd, parts.branch];
  return JSON.stringify(parts.account === undefined ? base : [...base, parts.account]);
}

// ── Which machine ───────────────────────────────────────────────────────────────────────────────

/**
 * A member's tier-2 health, with the fallback `server-switcher.tsx` uses: outside a `CrewProvider`
 * there is no derived map, so re-derive with no clock, which hands back the lead's plain boolean.
 */
export function memberHealth(health: ReadonlyMap<string, HostHealth>, s: ServerSummary): HostHealth {
  return health.get(s.id) ?? hostHealth(s, { at: 0, pollMs: 0 });
}

/**
 * Why a machine takes no writes, in one word for a list ("unreachable", "incompatible"), or
 * `undefined` when it takes them. The full sentence is {@link writeRefusal}'s, said beside the select.
 */
export function machineWord(h: HostHealth): string | undefined {
  if (writeRefusal(h) === undefined) return undefined;
  return h.incompatible ? t("connection.host.incompatible") : t("connection.host.unreachablePlain");
}

/**
 * Which machine the page opens on: the one the view shows (absent `?h=` is the lead), moved to the
 * first machine taking writes when that one is not. When none is, it stays put, so the page names
 * the machine and its refusal instead of a live-looking form. `undefined` on a solo install.
 */
export function defaultHost(
  servers: readonly ServerSummary[],
  health: ReadonlyMap<string, HostHealth>,
  want: string | undefined,
): string | undefined {
  if (!isMultiHost(servers)) return undefined;
  const wanted = want ?? leadHost(servers);
  const writable = (id: string | undefined): boolean =>
    servers.some((s) => s.id === id && writeRefusal(memberHealth(health, s)) === undefined);
  if (writable(wanted)) return wanted;
  const firstWritable = servers.find((s) => writeRefusal(memberHealth(health, s)) === undefined);
  return firstWritable?.id ?? wanted ?? servers[0]?.id;
}

// ── Web Share Target ────────────────────────────────────────────────────────────────────────────

/** The query keys Android's Web Share Target sends to `/new` (`manifest.webmanifest` `share_target`). */
export const SHARE_TITLE_PARAM = "title";
export const SHARE_TEXT_PARAM = NEW_TEXT_PARAM;
export const SHARE_URL_PARAM = "url";

/**
 * The text a Web Share Target launch hands to `/new`, read off its query string: `title` and the
 * body (`text` and/or `url`) on two lines, with duplicates skipped because Android browsers often
 * copy `url` into `text` or include `title` inside `text`. Returns `undefined` when nothing was
 * shared. Plain text only — never rendered as HTML or auto-sent.
 */
export function readSharedDraft(search: string): string | undefined {
  const q = new URLSearchParams(search);
  const title = q.get(SHARE_TITLE_PARAM)?.trim() ?? "";
  const text = q.get(SHARE_TEXT_PARAM)?.trim() ?? "";
  const url = q.get(SHARE_URL_PARAM)?.trim() ?? "";

  const body =
    text !== "" && url !== ""
      ? text.includes(url)
        ? text
        : `${text}\n${url}`
      : url !== ""
        ? url
        : text;

  const combined =
    title !== "" && body !== ""
      ? text !== "" && text !== url && text.includes(title) && !/^https?:\/\/\S+$/i.test(text)
        ? body
        : `${title}\n${body}`
      : title !== ""
        ? title
        : body;

  return combined === "" ? undefined : combined;
}
