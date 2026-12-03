// THE ROW MENU: WHICH ENTRIES A ROW KIND HAS (ADR 0201).
//
// One table, read by every door to a row's menu: the phone's list (a dashboard row, a row of a space), the
// large-screen sidebar, the pane row (a pill) and the tab row (a chip), and the pane's own header menu. A door
// holds the gesture that opens the sheet (a hold, a right click, the Menu key, a button) and the acts the
// entries run; it does not decide which entries a row has. A second client (the terminal client, a program) reads
// the same table written out in its own contract, and the Move entries of the order feature join it here.
//
// WHAT IS NOT IN THE TABLE. The looking rows of the pane's own header menu (find, history, copy, messages, the
// body switch, settings, zen, report) belong to the pane you look at and are offered by absence of a callback,
// exactly as before. This table holds the entries every row kind shares or differs on.
//
// PURE. No React, no store, no word: the sheet turns an entry into its icon and its label.

import type { PaneRelationSource } from "./types";

/** The kinds of row that open a menu. */
export type RowKind =
  /** A pane on the phone's list: a dashboard row, a row of a space. */
  | "list-pane"
  /** A pane row of the large-screen sidebar or its rail. */
  | "sidebar-pane"
  /** A pane's pill in the pane row. */
  | "pane-pill"
  /** The pane you have open, from its header menu. */
  | "open-pane"
  /** A tab's chip in the tab row. */
  | "tab"
  /** A space's chip in the space row (ADR 0202: its menu gained the Move entries). */
  | "space"
  /** A group's row of the Groups sheet (ADR 0202). */
  | "group";

/** One entry of a row's menu. */
export type RowEntry =
  | "open_here"
  | "open_beside"
  | "pin"
  | "rename"
  | "focus"
  | "branch_off"
  | "mark_seen"
  /** The Move entries (ADR 0202): one step back (up, or left in a strip), one step forward, to the start, to the end. */
  | "move_back"
  | "move_forward"
  | "move_start"
  | "move_end"
  /** The two entries of ADR 0205: put the session under another one (a picker view in the sheet), and out of its parent. */
  | "move_under"
  | "move_out"
  | "close";

/** The Move entries, in the order a menu draws them. They sit above Mark seen, which stands right above Close (ADR 0201). */
export const MOVE_ENTRIES = ["move_back", "move_forward", "move_start", "move_end"] as const satisfies readonly RowEntry[];
/** The parent entries (ADR 0205), drawn right after the four Move entries and above Mark seen. */
export const PARENT_ENTRIES = ["move_under", "move_out"] as const satisfies readonly RowEntry[];
const MOVE = MOVE_ENTRIES;
const PARENT = PARENT_ENTRIES;

/**
 * The entries each kind may have, in the order the menu draws them. Close is always last, the sheet's rule:
 * the destructive row stays at the foot. A fact below can take an entry away; none adds one.
 */
export const ROW_ENTRIES = {
  "list-pane": ["pin", "rename", "focus", "branch_off", ...MOVE, ...PARENT, "mark_seen", "close"],
  "sidebar-pane": ["open_here", "open_beside", "pin", "rename", "focus", "branch_off", ...MOVE, ...PARENT, "mark_seen", "close"],
  "pane-pill": ["pin", "rename", "focus", "branch_off", ...MOVE, ...PARENT, "mark_seen", "close"],
  "open-pane": ["pin", "rename", "focus", "branch_off", ...MOVE, ...PARENT, "close"],
  tab: ["rename", ...MOVE, "close"],
  space: ["rename", ...MOVE],
  group: [...MOVE],
} as const satisfies Readonly<Record<RowKind, readonly RowEntry[]>>;

/** What the seen mark reads of a pane. A subset of a pane row's fields, so any client's row fits. */
export interface SeenFacts {
  /** The row's kind of pane: a shell and a trick's page hold no finished turn. */
  readonly kind?: string | undefined;
  readonly status: string;
  /** Epoch ms of the last status change the bridge saw; 0 or absent means it has seen none. */
  readonly lastActiveAt?: number | undefined;
  /** A trick's own page, not an agent session. */
  readonly trick?: boolean | undefined;
}

/** The facts a row's menu is built from. Everything is a plain value a second client can also hold. */
export interface RowFacts {
  readonly kind: RowKind;
  /**
   * What the row's own machine can do, by `mux.capabilities` of its `/api/config`. An entry whose key is
   * absent here is offered: absent data reads as capable (lib/mux-capability.ts), so a half-loaded config
   * never hides a row that works.
   */
  readonly can?: {
    readonly rename?: boolean;
    readonly focus?: boolean;
    readonly close?: boolean;
    readonly worktree?: boolean;
  };
  /** The row's machine's `paneSeen` of `/api/config`: the version of the seen route. Absent: no Mark seen. */
  readonly paneSeen?: number | undefined;
  /** The pane facts. Absent for a tab. */
  pane?: SeenFacts;
  /** The pane is a durable agent's conversation: no pin, no mark. */
  readonly conversation?: boolean;
  /** The pane is the one on screen: opening a pane marks it seen, so no Mark as unseen is offered on it. */
  readonly open?: boolean;
  /** The caller can open "New agent in a worktree" for this pane's repo. */
  readonly branchOff?: boolean;
  /**
   * Where the row stands among the rows drawn beside it, for the Move entries (ADR 0202). Absent: no Move. A door
   * leaves it out when the row's machine has no `order` of `/api/config` (an older bridge), when the list is not
   * in place order (the activity and cache views of the list are a view choice, not an order), and in the header
   * menu of the pane you have open (no list stands there; its pill in the pane row does pass it).
   */
  move?: { readonly atStart: boolean; readonly atEnd: boolean };
  /**
   * That the row may be placed under another session, or out of its parent (ADR 0205, `canPlace` in lib/order-move.ts):
   * its machine says `paneRelation` 2 or more, this device may write, and the list is in place order. Absent: neither
   * entry. `source` is the source of the row's own relation, when it has one: a row the multiplexer itself recorded under
   * its parent (`mux`) and an `unpaned` row are never placed by hand, and only a row under a `person` or `tag` parent can move out.
   */
  parent?: {
    readonly source?: PaneRelationSource | undefined;
    readonly unpaned?: boolean | undefined;
    /** How many sessions the picker would list. 0: nothing to move under, so no Move under. Absent reads as some. */
    readonly targets?: number | undefined;
  };
}

/** Whether a pane has a finished turn a person can mark: a settled agent session the bridge has seen move. */
export function canMarkSeen(pane: SeenFacts): boolean {
  if (pane.kind === "shell" || pane.trick === true) return false;
  if (pane.status !== "done" && pane.status !== "idle") return false;
  return (pane.lastActiveAt ?? 0) > 0;
}

function offered(entry: RowEntry, facts: RowFacts): boolean {
  switch (entry) {
    case "open_here":
    case "open_beside":
      return true;
    case "pin":
      return facts.conversation !== true;
    case "rename":
      return facts.can?.rename !== false;
    case "focus":
      return facts.can?.focus !== false;
    case "branch_off":
      return facts.branchOff === true && facts.can?.worktree !== false;
    case "mark_seen":
      return (
        (facts.paneSeen ?? 0) >= 1 &&
        facts.conversation !== true &&
        facts.open !== true &&
        facts.pane !== undefined &&
        canMarkSeen(facts.pane)
      );
    case "move_back":
    case "move_start":
      return facts.move !== undefined && !facts.move.atStart;
    case "move_forward":
    case "move_end":
      return facts.move !== undefined && !facts.move.atEnd;
    case "move_under":
      return facts.parent !== undefined && facts.parent.source !== "mux" && facts.parent.unpaned !== true && facts.parent.targets !== 0;
    case "move_out":
      return facts.parent !== undefined && facts.parent.unpaned !== true && (facts.parent.source === "person" || facts.parent.source === "tag");
    case "close":
      return facts.can?.close !== false;
  }
}

/** The entries of this row's menu, in drawing order. Close, when it is there, is the last. */
export function rowMenu(facts: RowFacts): readonly RowEntry[] {
  return ROW_ENTRIES[facts.kind].filter((entry) => offered(entry, facts));
}
