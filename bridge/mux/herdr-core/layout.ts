import { isAbsolute } from "node:path";
import { meaningfulTabLabel, meaningfulTerminalTitle } from "../../activity.ts";
import type { AgentStatus, BlockedBy } from "../../types.ts";
import { MUX_AGENT_NAMES, MUX_SHELL_AGENT } from "../agents.ts";
import { cleanProgramStatus, type ProgramStatus } from "../program-status.ts";
import type { MuxPane, MuxSnapshot, MuxSpace, MuxTab } from "../types.ts";
import type { WireForeground, WireLayout, WireStatus, WireTerminal } from "./client.ts";

// THE MAPPING, pure: core terminals plus herdr-app's layout document in, the port's snapshot out.
// Its own module so every rule below is tested without a socket (layout.test.ts).
//
//   herdr-app space  (label `herdr.space`)  →  Collie SPACE   (the space id, `sp…`)
//   herdr-app tab    (label `herdr.tab`)    →  Collie TAB     (the tab id, `tb…`)
//   core terminal    (`t7`)                 →  Collie PANE    (the address, carried unchanged)
//
// The labels are the truth for WHERE a terminal belongs: herdr-app shows a terminal in the space
// and tab its labels name, even one it did not start (AGENTS.md § The model). The document gives
// the names and the order. An unlabelled child terminal inherits its nearest labelled live
// ancestor's space and tab (as `unpaned: true`); any other terminal without the labels sits in one
// implicit space with one tab ({@link IMPLICIT_SPACE_ID}).
//
// A terminal on another machine (`box/t7`) is dropped before anything else: its journal, uploads
// and audit log sit on that machine, and it is reached through the Collie running there
// (ADR 0036, MUX_CONTRACT.md § Host locality).

/** The labels herdr-app sets on every terminal it shows (AGENTS.md). */
export const SPACE_LABEL = "herdr.space";
export const TAB_LABEL = "herdr.tab";
/** herdr-app's display names for a terminal's space and tab, `"<space> / <tab>"`. */
export const WHERE_LABEL = "where";

/** The space, and its one tab, for terminals herdr-app does not show. */
export const IMPLICIT_SPACE_ID = "herdr-core";
export const IMPLICIT_TAB_ID = "herdr-core.1";

/** Whether an address names a terminal on THIS machine. Another machine's is `machine/t7`. */
export function isLocalAddress(address: string): boolean {
  return address.length > 0 && !address.includes("/");
}

/**
 * The Collie harness name for each program name the core has been seen to report in `status.app`,
 * where it is not already a Collie name. Claude Code reports `claude-code` (probed on the live
 * core). A name that IS a Collie harness name maps to itself without an entry, a name-only one too
 * (`devin`, `MUX_NAME_ONLY_AGENT_NAMES`): the Devin CLI reports `devin` and runs as `devin` (issue 969).
 */
const AGENT_BY_APP = new Map<string, string>([
  ["claude-code", "claude"],
  ["cursor-agent", "cursor"],
  ["kiro-cli", "kiro"],
]);

// Checked at load: every name above must be one the contract accepts.
for (const name of AGENT_BY_APP.values()) {
  if (!MUX_AGENT_NAMES.includes(name)) throw new Error(`herdr-core adapter maps to ${name}, which is not a Collie harness`);
}

/** The Collie harness name for a reported app, or `null` when Collie has no such harness. */
export function agentForApp(app: string): string | null {
  const key = app.trim().toLowerCase();
  if (key === "") return null;
  const mapped = AGENT_BY_APP.get(key);
  if (mapped !== undefined) return mapped;
  return MUX_AGENT_NAMES.includes(key) ? key : null;
}

/**
 * A program's status word in Collie's triage words. `error` maps to `blocked` so an agent whose
 * turn halted on an error surfaces under Needs you and sends a push alert without widening the
 * crew wire's status union. The pane says why beside it (`blockedBy: "error"`, {@link agentOf}), so
 * the bridge and the phone do not take the error for a question.
 */
export function agentStatus(state: string): AgentStatus {
  switch (state) {
    case "idle":
      return "idle";
    case "working":
      return "working";
    case "blocked":
    case "error":
      return "blocked";
    case "done":
      return "done";
    default:
      return "unknown";
  }
}

/** A pane's harness and its triage word, and why it is `blocked` when that is not a question. */
interface PaneAgent {
  readonly agent: string;
  readonly status: AgentStatus;
  readonly blockedBy?: BlockedBy;
  /** The program's own report, cleaned (MuxPane.programStatus). Only when the report named the agent. */
  readonly programStatus?: ProgramStatus;
}

/** A pane's agent while {@link agentOf} names it. */
type MutablePaneAgent = { -readonly [K in keyof PaneAgent]: PaneAgent[K] };

/**
 * The pane's agent and status. The program's own OSC 7501 report wins. A program that sends none
 * (omp 18.6.1), or whose report names no app, is named from the foreground process, through the same table as a report: a shell,
 * or any process Collie has no harness for, stays a shell. A name taken from the process carries no
 * status, because only a report says what the program is doing.
 */
function agentOf(status: WireStatus | null, foreground: WireForeground | null): PaneAgent {
  if (status !== null && status.app.trim() !== "") {
    // A program that names itself decides, even when Collie has no harness for the name.
    const reported = agentForApp(status.app);
    if (reported === null) return { agent: MUX_SHELL_AGENT, status: "unknown" };
    const found: MutablePaneAgent = { agent: reported, status: agentStatus(status.state) };
    // A turn that stopped on a failure needs a look, not an answer (MuxPane.blockedBy).
    if (status.state === "error") found.blockedBy = "error";
    // The program's own words ride beside the verdict (MuxPane.programStatus).
    const record = cleanProgramStatus(status);
    if (record !== undefined) found.programStatus = record;
    return found;
  }
  const running = foreground === null ? null : agentForApp(foreground.name.replace(/\.(exe|cmd|bat)$/iu, ""));
  if (running !== null) return { agent: running, status: "unknown" };
  return { agent: MUX_SHELL_AGENT, status: "unknown" };
}

/** The last part of a path, `~` for the home folder, or `""`. */
export function folderName(path: string, home: string): string {
  const trimmed = path.replace(/[\\/]+$/u, "");
  if (trimmed === "") return "";
  if (home !== "" && trimmed === home.replace(/[\\/]+$/u, "")) return "~";
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return trimmed.slice(cut + 1);
}

/** herdr-app's display names for one terminal's place; either may be empty. */
interface WhereNames {
  readonly space: string;
  readonly tab: string;
}

/** `where` split into its space and tab names. */
function whereParts(terminal: WireTerminal | undefined): WhereNames {
  const where = terminal?.labels[WHERE_LABEL] ?? "";
  const cut = where.lastIndexOf(" / ");
  if (cut < 0) return { space: where.trim(), tab: "" };
  return { space: where.slice(0, cut).trim(), tab: where.slice(cut + 3).trim() };
}

interface SpaceDraft {
  readonly id: string;
  readonly docName: string;
  readonly folder: string;
  readonly tabs: TabDraft[];
}

interface TabDraft {
  readonly id: string;
  readonly docName: string;
  readonly terminals: WireTerminal[];
}

type MutableMuxPane = { -readonly [K in keyof MuxPane]: MuxPane[K] };

/**
 * The direct live local parent of a terminal when its ancestor chain has no cycle; `undefined`
 * otherwise, so an exited, remote, missing or cyclic link never strands a child out of the lists.
 */
function acyclicParent(terminal: WireTerminal, byAddress: ReadonlyMap<string, WireTerminal>): WireTerminal | undefined {
  const parentId = terminal.parent ?? "";
  if (!isLocalAddress(parentId) || parentId === terminal.address) return undefined;
  const direct = byAddress.get(parentId);
  if (direct === undefined) return undefined;
  const seen = new Set<string>([terminal.address]);
  let cur: WireTerminal | undefined = direct;
  while (cur !== undefined) {
    if (seen.has(cur.address)) return undefined;
    seen.add(cur.address);
    const nextId: string = cur.parent ?? "";
    cur = isLocalAddress(nextId) ? byAddress.get(nextId) : undefined;
  }
  return direct;
}

/** The nearest live ancestor that carries the space and tab labels, for an unpaned child. Cycle-free: the caller checked. */
function inheritedLabels(parent: WireTerminal, byAddress: ReadonlyMap<string, WireTerminal>): { readonly spaceId: string; readonly tabId: string } | null {
  const seen = new Set<string>();
  for (let cur: WireTerminal | undefined = parent; cur !== undefined && !seen.has(cur.address); cur = cur.parent ? byAddress.get(cur.parent) : undefined) {
    seen.add(cur.address);
    const spaceId = cur.labels[SPACE_LABEL] ?? "";
    const tabId = cur.labels[TAB_LABEL] ?? "";
    if (spaceId !== "" && tabId !== "") return { spaceId, tabId };
  }
  return null;
}
type MutableMuxSpace = { -readonly [K in keyof MuxSpace]: MuxSpace[K] };

/**
 * The snapshot for these terminals and this layout document.
 *
 * Only LIVE local terminals become panes. Spaces and tabs keep the document's order, and ids the
 * document does not know follow in the order the terminals list them. A space or a tab with no
 * terminal in this snapshot is left out, so every count is a count of what the snapshot carries
 * (MUX_CONTRACT.md § Counts). Nothing is focused: the core has no focus, and herdr-app keeps its
 * own per screen (HC_API.md § Documents).
 */
export function toSnapshot(terminals: readonly WireTerminal[], layout: WireLayout | null, home: string): MuxSnapshot {
  const live = terminals.filter((terminal) => isLocalAddress(terminal.address) && terminal.state === "live");
  const spaces: SpaceDraft[] = [];
  const spaceById = new Map<string, SpaceDraft>();
  const tabById = new Map<string, TabDraft>();
  for (const space of layout?.spaces ?? []) {
    const draft: SpaceDraft = { id: space.id, docName: space.name, folder: space.folder, tabs: [] };
    spaces.push(draft);
    spaceById.set(space.id, draft);
    for (const tab of space.tabs) {
      const tabDraft: TabDraft = { id: tab.id, docName: tab.name, terminals: [] };
      draft.tabs.push(tabDraft);
      tabById.set(tab.id, tabDraft);
    }
  }
  let implicit: SpaceDraft | null = null;
  const byAddress = new Map(live.map((terminal) => [terminal.address, terminal]));
  const unpanedIds = new Set<string>();
  for (const terminal of live) {
    let spaceId = terminal.labels[SPACE_LABEL] ?? "";
    let tabId = terminal.labels[TAB_LABEL] ?? "";
    if (spaceId === "" || tabId === "") {
      // A child terminal with no labels of its own (`hc run --bg --parent`) sits in its nearest labelled
      // live ancestor's space and tab, with no split pane of its own; any other unlabelled terminal goes
      // to the implicit space.
      const liveParent = acyclicParent(terminal, byAddress);
      if (liveParent !== undefined) unpanedIds.add(terminal.address);
      const inherited = liveParent === undefined ? null : inheritedLabels(liveParent, byAddress);
      if (inherited === null) {
        implicit ??= { id: IMPLICIT_SPACE_ID, docName: "", folder: "", tabs: [{ id: IMPLICIT_TAB_ID, docName: "", terminals: [] }] };
        implicit.tabs[0]?.terminals.push(terminal);
        continue;
      }
      spaceId = inherited.spaceId;
      tabId = inherited.tabId;
    }
    let space = spaceById.get(spaceId);
    if (space === undefined) {
      space = { id: spaceId, docName: "", folder: "", tabs: [] };
      spaces.push(space);
      spaceById.set(spaceId, space);
    }
    let tab = tabById.get(tabId);
    if (tab === undefined) {
      tab = { id: tabId, docName: "", terminals: [] };
      space.tabs.push(tab);
      tabById.set(tabId, tab);
    }
    tab.terminals.push(terminal);
  }
  if (implicit !== null) spaces.push(implicit);

  const panes: MuxPane[] = [];
  const outSpaces: MuxSpace[] = [];
  const outTabs: MuxTab[] = [];
  for (const space of spaces) {
    // A tab is shown by its place among the tabs that hold a terminal here, as herdr-app numbers them.
    const shown = space.tabs.filter((tab) => tab.terminals.length > 0);
    if (shown.length === 0) continue;
    // A space and a tab take their words from a terminal that owns a pane, not from an unpaned child.
    const first = shown[0]?.terminals.find((t) => !unpanedIds.has(t.address)) ?? shown[0]?.terminals[0];
    const spaceNumber = outSpaces.length + 1;
    const label =
      space.id === IMPLICIT_SPACE_ID
        ? IMPLICIT_SPACE_ID
        : space.docName || whereParts(first).space || folderName(first?.foreground?.cwd || first?.cwd || space.folder, home) || space.id;
    const outSpace: MutableMuxSpace = {
      spaceId: space.id,
      number: spaceNumber,
      label,
      focused: false,
      activeTabId: shown[0]?.id ?? "",
      tabCount: shown.length,
      paneCount: shown.reduce((sum, tab) => sum + tab.terminals.length, 0),
    };
    if (space.folder !== "") outSpace.folder = space.folder;
    outSpaces.push(outSpace);
    shown.forEach((tab, index) => {
      const place = String(index + 1);
      const lead = tab.terminals.find((t) => !unpanedIds.has(t.address)) ?? tab.terminals[0];
      const tabLabel = tab.docName || whereParts(lead).tab || place;
      outTabs.push({ tabId: tab.id, spaceId: space.id, number: index + 1, label: tabLabel, focused: false, paneCount: tab.terminals.length });
      for (const terminal of tab.terminals) {
        panes.push(toPane(terminal, { space, label, spaceNumber, tab, tabLabel, home, byAddress, unpaned: unpanedIds.has(terminal.address) }));
      }
    });
  }
  return { panes, spaces: outSpaces, tabs: outTabs };
}

interface PanePlace {
  readonly space: SpaceDraft;
  readonly label: string;
  readonly spaceNumber: number;
  readonly tab: TabDraft;
  readonly tabLabel: string;
  /** The bridge's home, which the core's `~` stands for: the bridge runs on its core's machine. */
  readonly home: string;
  /** Every live local terminal by address, for the parent the core recorded. */
  readonly byAddress: ReadonlyMap<string, WireTerminal>;
  /** The terminal sits in an ancestor's tab with no split pane of its own. */
  readonly unpaned: boolean;
}

/**
 * A path the core reported, made absolute: the core shortens the home folder to `~` (HC_API.md,
 * the `terminal.list` sample), and every reader of {@link MuxPane.cwd} wants a real folder (a journal
 * keyed on the folder, the launch route's neighbour cwd). `~` and `~/x` take the bridge's home; an
 * absolute path stays; anything else (empty, relative, `~user`, or `~` with no home known) is
 * unknown, which MuxPane spells `""`.
 */
export function absoluteCwd(path: string, home: string): string {
  if (isAbsolute(path)) return path;
  const base = home.replace(/[\\/]+$/u, "");
  if (base === "") return "";
  if (path === "~") return base;
  if (path.startsWith("~/") || path.startsWith("~\\")) return `${base}${path.slice(1)}`;
  return "";
}

function toPane(terminal: WireTerminal, place: PanePlace): MuxPane {
  const { agent, status, blockedBy, programStatus } = agentOf(terminal.status, terminal.foreground);
  const pane: MutableMuxPane = {
    paneId: terminal.address,
    spaceId: place.space.id,
    spaceLabel: place.label,
    // Named only when the layout document names the space: the implicit space and a label read off
    // herdr-app's `where` label or the folder (which shares a name across unrelated spaces) are not names.
    spaceNamed: place.space.docName !== "",
    spaceNumber: place.spaceNumber,
    tabId: place.tab.id,
    // Where the program is now, which is what herdr-app names a space after; the start folder when
    // nothing runs in the foreground. One rule for every program, made absolute: a journal that
    // finds its session by folder (pi, omp) reads this.
    cwd: absoluteCwd(terminal.foreground?.cwd || terminal.cwd, place.home),
    focused: false,
    alive: true,
    agent,
    status,
  };
  if (blockedBy !== undefined) pane.blockedBy = blockedBy;
  // The program's own words beside Collie's verdict, never instead of it (MuxPane.programStatus).
  if (programStatus !== undefined) pane.programStatus = programStatus;
  // A tab label worth showing: the name somebody gave it, never a place number (meaningfulTabLabel).
  const tabLabel = place.tab.docName || meaningfulTabLabel(place.tabLabel);
  if (tabLabel !== undefined && tabLabel !== "") pane.tabLabel = tabLabel;
  if (place.tab.docName !== "") pane.tabNamed = true;
  // The name the terminal was started with is a person's or an agent's choice, not a title the
  // program printed, so it is the pane's label (MUX_CONTRACT.md § Pane naming).
  if (terminal.name !== "") pane.paneLabel = terminal.name;
  const title = meaningfulTerminalTitle(terminal.title, undefined, agent, place.label);
  if (title !== undefined && title !== "") pane.terminalTitle = title;
  // A raw process fact for presentation only, never the agent (MuxPane.foregroundCommand).
  if (terminal.foreground !== null && terminal.foreground.name !== "") pane.foregroundCommand = terminal.foreground.name;
  // The core's own record of the terminal that started this one (ADR 0204): a claim the resolver turns
  // into a `mux` relation. Only a live local parent with no cycle.
  const parent = acyclicParent(terminal, place.byAddress);
  if (parent !== undefined) pane.muxParent = parent.address;
  if (place.unpaned) pane.unpaned = true;
  return pane;
}
