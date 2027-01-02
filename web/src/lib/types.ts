// Frontend mirror of the bridge's domain model (bridge/types.ts). Kept as a small, deliberate
// duplicate so the web app builds independently of the Bun server's source tree.

import type { ApiErrorCode, ApiErrorDetail } from "@/lib/api-error-codes";
import type { JsonValue } from "@/lib/json";
import { t } from "@/lib/i18n";
import type { HeldRow } from "@/lib/surface/send";
import type { Surface } from "@/lib/surface/surface";
import type { HoldNote } from "@/lib/surface/hold";

export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";

/** Where a suggested prompt came from: a pane token an agent published, or the harness's own grey suggestion in its input box. */
export type SuggestionSource = "tag" | "ghost";

/** One suggested next prompt of a pane (`AgentView.suggestions`): cleaned program text and where it came from. */
export interface Suggestion {
  text: string;
  source: SuggestionSource;
}

/** The parent row of a pane by the parent's own address fields (ADR 0204). On the child's machine, `host` and `session` only when they differ from the child's; a parent on another machine names both. Mirrors bridge/types.ts. */
export interface PaneRelationParent {
  paneId: string;
  host?: string;
  session?: string;
}

/** A pane's resolved parent (ADR 0204). Mirrors `PaneRelation` in bridge/types.ts. */
export interface PaneRelation {
  parent: PaneRelationParent;
  source: PaneRelationSource;
  role?: string;
}

/**
 * Who stated a relation (ADR 0204, ADR 0205): the multiplexer's own record, a person's choice, or a program's tag.
 * Only `mux` makes a child quiet when done. Mirrors `PaneRelationSource` in bridge/types.ts.
 */
export type PaneRelationSource = "mux" | "person" | "tag";

export interface AgentView {
  paneId: string;
  /**
   * The pane's current session instance: four characters of [a-z0-9] that change when another session
   * takes over the same pane id. A walky message addressed `<member>/<paneId>#<instance>` reaches only
   * that session. Absent on a machine that predates it.
   */
  instance?: string;
  /** True when the session turned its walky talky off (M89). Absent when on, and on an older machine. */
  walkyOff?: true;
  /**
   * True when the session is linked (M99 spec 15): a part inside the agent program takes a plain message by data.
   * Absent otherwise, and on an older machine. Deliver now on a held message needs it.
   */
  linked?: true;
  /**
   * How many pinned messages the pane's session holds (M90). Absent at zero, on a machine that predates pins, and on
   * a pane whose session the bridge has not read yet, so the pane view reads the list once when it opens.
   */
  pins?: number;
  workspaceId: string;
  workspaceLabel: string;
  /** Whether `workspaceLabel` is a name of the space's own (M98). Present only when it differs from `workspaceLabel !== workspaceId`. Nothing in the app reads it. */
  workspaceNamed?: boolean;
  workspaceNumber: number;
  tabId: string;
  agent: string;
  status: AgentStatus;
  /**
   * `"error"` on a `blocked` pane whose program reported that its turn stopped on a failure (bridge
   * `AgentView.blockedBy`, herdr-core only): it needs a look, not an answer. Absent on every other pane
   * and from an older machine, whose `blocked` is a question. Read through `isErrorBlocked` and
   * `isQuestion` (lib/triage.ts).
   */
  blockedBy?: "error";
  /**
   * What the program in the pane said about itself, its own OSC 7501 root record, cleaned by the bridge
   * (bridge `AgentView.programStatus`): the Herdr core and Rex only, absent elsewhere and from an older
   * machine. The program's words beside `status` and `blockedBy`, never instead of them. Nothing in the
   * app reads it yet; a terminal client does.
   */
  programStatus?: {
    state: "idle" | "working" | "done" | "blocked" | "error";
    kind?: "permission" | "question" | "auth";
    msg?: string;
    progress?: number;
    app?: string;
    title?: string;
  };
  /**
   * PANE SIGNALS (bridge `AgentView`, bridge/mux/pane-signals.ts), each only where the session's
   * multiplexer lists the kind in `MuxConfig.paneSignals`, and absent from an older bridge or machine.
   *
   * The program's OSC 9;4 progress: a state and a whole percent when it gave one. Numbers only. The bridge
   * clears it on `remove`, when the pane goes, and after 15 minutes with no new report.
   */
  paneProgress?: PaneProgressReport;
  /** The TCP ports programs in the pane listen on, sorted. `url` only for a bind the phone can reach. */
  ports?: PanePort[];
  /**
   * Epoch ms of the newest bell this pane rang while no attached terminal had it in focus. A bell newer
   * than `lastSeenAt` makes the pane unseen, whatever its kind and status.
   */
  lastBellAt?: number;
  /**
   * THAT the pane holds a copy, never its text: fetch the text with `readPaneClipboard(paneId, id)` on
   * the person's tap. `tooLarge`: over the bridge's cap, nothing to fetch.
   */
  clipboard?: PaneClipboardMark;
  cwd: string;
  focused: boolean;
  /**
   * "agent" for an agent-bearing pane, "shell" for a bare shell. Absent = "agent". "trick" for a trick's
   * own session (M94): no terminal, a view for a body, in the host's Tricks Space. The root loader takes
   * those out of `agents` into `HomeData.trickSessions` (lib/tricks/places.ts), so no list, count, triage
   * or push path that reads `agents` ever meets one.
   */
  kind?: "agent" | "shell" | "trick";
  /** User-set pane label (herdr `pane.rename`), when one is set; absent when the pane is unlabelled. */
  paneLabel?: string;
  /**
   * The harness's OWN session name, set in-agent by the person (Claude's `/rename`, pi's `/name`, an
   * Oh My Pi title the person set, Muse's name), derived bridge-side from the harness's journal or its
   * screen. Absent for an unnamed session. Shown below an explicit `paneLabel`, see `paneName` in
   * lib/pane-name.ts. Render as text only (never markup), the same XSS boundary as paneLabel.
   */
  sessionName?: string;
  /**
   * The title the agent gave its session itself (Claude's own title, Oh My Pi's automatic title,
   * OpenCode's session title), from the harness's journal. Names the pane after the hand-set names, a
   * sole tab's name among them, and before the terminal title (lib/pane-name.ts). Absent from an older bridge. Text only.
   */
  agentTitle?: string;
  /**
   * True when the agent named a session, so a journal may exist for this pane — what the History
   * affordance keys off, without a speculative fetch.
   *
   * A FLAG, not the session itself: the bridge keeps the reference server-side and re-derives it from
   * the pane id on every history request, because for some harnesses (pi) that reference is an
   * absolute filesystem path. It never accepts one from the client. "May exist" is the honest
   * reading — an agent can name a session whose log isn't readable, which the history endpoint
   * answers with `available:false, reason:"no-log"`.
   */
  hasSession?: boolean;
  /**
   * Mirrors `PaneWire.noPromptYet`: present (and `true`) only when the bridge knows that no prompt has
   * reached this pane's session yet. Absent in every other state, and from an older bridge.
   */
  noPromptYet?: true;
  /**
   * Upper bound on the lines a pane read can return (Herdr's scrollback depth + viewport). The only
   * reliable "is there more scrollback" signal — `PaneReadResponse.truncated` is always false even
   * when history was cut off, which is why "Load older" never used to render. A Claude pane reports
   * just its viewport, because the alternate screen it runs on keeps no scrollback. Absent on older
   * bridges/Herdr, which reads as "unknown" (the button then falls back to hidden).
   */
  readableLines?: number;
  /**
   * The pane's tab label, denormalised bridge-side alongside `workspaceLabel`. Absent when it says
   * nothing: Herdr names an unlabelled tab positionally ("1"), which would render as `project › 1`
   * (see `meaningfulTabLabel` in bridge/activity.ts, and `isUnnamedTab` in lib/pane-name.ts, which
   * is the same rule applied to the RAW label). Render as text only, never markup — same XSS
   * boundary as `paneLabel`.
   */
  tabLabel?: string;
  /**
   * The tab's name, when the operator named that tab and this pane is alone in it. The bridge decides
   * (bridge/state-engine.ts) because only the multiplexer adapter knows whether a label was chosen
   * (`MuxPane.tabNamed`: tmux's automatic window name is not). The name rule reads it: a one-pane tab
   * is how most operators name a pane, and that name outranks the title Claude rewrites every turn.
   * Absent from an older peer, which keeps the title.
   */
  soleTabName?: string;
  /**
   * The pane's 0-based position inside its tab, in the multiplexer's own order. The dashboard's fixed
   * order reads it, since a pane id's alphabetical order is not the order on screen. Absent from an
   * older peer.
   */
  tabPosition?: number;
  /**
   * What the pane's process says it is doing — its OSC title, glyph-stripped and dropped when
   * uninformative bridge-side (see `meaningfulTerminalTitle` in bridge/activity.ts). Unlike
   * `paneLabel` and `sessionName`, which are set once by hand, this follows the work as it moves.
   * Render as text only, never markup — same XSS boundary as `paneLabel`.
   */
  terminalTitle?: string;
  /**
   * True when `terminalTitle` was left behind by a program that has already EXITED — a multiplexer
   * keeps a pane's title after the program that printed it is gone, so a bare shell can sit under a
   * finished agent's sentence for hours. Derived bridge-side; absent on an older bridge, which reads
   * as "not known to be stale" and renders exactly as it always did.
   *
   * It demotes, it never hides: a stale title is not the pane's NAME (see `paneName` in
   * lib/pane-name.ts),
   * but it still shows on the muted line, because it is the only trace of what ran here.
   */
  terminalTitleStale?: boolean;
  /**
   * One line the program shows under this pane's title (a durable program, WIRE.md 7.11). Mirrors
   * `AgentView.subtitle` in bridge/types.ts. **Absent on every pane with a screen**, on an older bridge
   * and on an older crew member. Text only, never markup: read it through `paneSubtitle`
   * (lib/pane-marks.ts), which drops anything that is not a non-empty string.
   */
  subtitle?: string;
  /**
   * A small mark next to the title: `{ count }` or `{ text }`. Mirrors `AgentView.badge` in
   * bridge/types.ts, absent in the same cases. Read it through `paneBadge` (lib/pane-marks.ts).
   */
  badge?: PaneBadge;
  /**
   * How far a working durable conversation is: a step list or a percent (WIRE.md 7.12). Mirrors
   * `AgentView.progress` in bridge/types.ts, absent in the same cases. Read it through `paneProgress`
   * (lib/pane-marks.ts), and draw it only while the pane works or waits.
   */
  progress?: PaneProgress;
  /**
   * A finished sentence the bridge composed about this pane, for the operator to read. Absent on
   * almost every pane, and on every bridge older than the version that introduced it.
   *
   * RENDER IT, NEVER READ IT. The frontend does not parse it, branch on it, or infer anything from
   * its presence: it carries no harness name and no multiplexer name, and the pane's status, its
   * controls and its place in the sort are decided exactly as they were without it. Text only,
   * never markup — the same XSS boundary as `paneLabel`.
   */
  hint?: string;
  /**
   * The next prompts this pane's agent suggests, in order: one to three, absent when none (ADR 0200). A
   * `tag` is a text the agent published on its Herdr pane; a `ghost` is the grey suggestion the harness
   * draws in its own empty input box. The bridge sends the list only while the agent is idle or done, so
   * no client decides that, and under `COLLIE_REDACT` it drops a suggestion the mask would change.
   * Untrusted text a program wrote.
   *
   * RENDER IT AS TEXT, NEVER INTERPRET IT. The Chat view draws each one as a chip; a tap puts its text in
   * the composer as a draft and never sends it. Text only, never markup: the same XSS boundary as
   * `paneLabel`.
   */
  suggestions?: Suggestion[];
  /**
   * How this pane's harness reads a reference to a file in its folder (ADR 0203), from its input profile:
   * the sign before the path and whether a name with white space is quoted. The composer offers files on
   * `@` only with it; absent (no proven form, an older bridge or member) offers none. Mirrors bridge/types.ts.
   */
  mention?: PaneMention;
  /**
   * Epoch ms of this agent's last status transition, as the bridge observed it. Absent on an older
   * bridge — which is exactly why triage degrades cleanly; see `triage()`.
   */
  lastActiveAt?: number;
  /**
   * Epoch ms you last opened or drove this pane through Collie. Absent as above.
   *
   * There is no "seen" flag anywhere: a settled (`idle` or `done`) agent is unseen precisely when
   * `lastActiveAt > lastSeenAt`, so opening the pane clears it by construction.
   */
  lastSeenAt?: number;
  /**
   * Mirrors `PaneWire.manualUnseen` in bridge/types.ts: true when manually marked unseen from a list
   * sheet, so the app icon badge and notification sweep count genuine alerts only.
   */
  manualUnseen?: boolean;
  /**
   * Mirrors `PaneWire.relation` in bridge/types.ts (ADR 0204): this pane's parent, a row of the same answer,
   * resolved by the bridge. The app draws it and never joins rows itself. Absent: a flat row.
   */
  relation?: PaneRelation;
  /**
   * Mirrors `PaneWire.quietWhenDone` (ADR 0204): a child the multiplexer recorded reports its finish to its
   * parent, so a settled one is never unseen here and pushes nothing. Set by the bridge only; `blocked`
   * still needs you.
   */
  quietWhenDone?: true;
  /** Mirrors `PaneWire.unpaned`: a child terminal in its ancestor's tab with no split pane of its own. */
  unpaned?: true;
  /**
   * Which member of the crew this pane lives on — the `?h=` value (CREW_PROTOCOL.md §4). Mirrors
   * `PaneWire.host` in bridge/types.ts.
   *
   * **Present exactly when {@link SnapshotResponse.servers} is**, and absent otherwise: a solo
   * snapshot host-tags nothing (§11), so every install that exists today reads `undefined` here and
   * renders byte-identically. A pane id (`w1:p1`) is unique only within one session on one machine,
   * so this is the field that makes a row addressable — open it with the PANE's host, never the
   * ambient one, or a reply lands on the right pane name on the wrong terminal.
   */
  host?: string;
  /**
   * Which Herdr session on {@link host} this pane lives in — the `?s=` half of the same address.
   * Mirrors `PaneWire.session` in bridge/types.ts.
   *
   * **Present exactly when the snapshot was WIDENED** (`?sessions=all`, the "All sessions" view),
   * and then on every pane in the body including the primary session's. Absent otherwise, which is
   * every request the app made until this feature existed — so an un-widened view reads `undefined`
   * here and behaves exactly as it did.
   *
   * Pane ids collide across sessions on one machine for the same reason they collide across
   * machines: each session is its own Herdr server. So this completes the `(host, session, paneId)`
   * address, and a widened row must be OPENED with its own session (see `paneScope` in lib/hosts.ts)
   * rather than with the ambient one.
   */
  session?: string;
  /**
   * How long this pane's prompt cache stays warm. Mirrors `PaneWire.cache` in bridge/types.ts.
   *
   * **Absent, never a placeholder.** The number is computed on the machine the pane lives on, with that
   * machine's own rules, so a peer's chip is true where it is rendered. A pane whose harness has no
   * journal adapter, that named no session, or whose agent has not taken a turn yet carries no key at
   * all, and a 1.8.x peer simply omits it — every one of those renders as nothing.
   */
  cache?: PaneCache;
  /**
   * The pane's active todo list, as the bridge read it from the session's task files or journal.
   * Mirrors `PaneTodo` in bridge/todos.ts. **Absent, never a placeholder**, when the pane has no
   * todos or on an older bridge. Text only, never markup.
   */
  todos?: PaneTodo[];
  /**
   * The subagents of this pane's session that have not finished yet. Mirrors `PaneSubagent` in
   * bridge/subagents.ts; Claude Code only today. **Absent, never a placeholder**, when none is running
   * or on an older bridge. Text only, never markup.
   */
  subagents?: PaneSubagent[];
  /**
   * The background jobs of this pane's session, running or ended in the last ten minutes. Mirrors
   * `PaneJob` in bridge/jobs-journal.ts. **Absent, never a placeholder**, when there are none or on
   * an older bridge. Text only, never markup.
   */
  jobs?: PaneJob[];
  /**
   * The model this pane's agent is on, in the harness's own words. Mirrors `PaneWire.model` in
   * bridge/types.ts. **Absent, never a placeholder**, and text only: read it through `modelLabel`
   * (lib/model-label.ts), which shortens it and drops anything that is not a name.
   */
  model?: string;
  /**
   * The effort this pane's agent runs at, in the harness's own word (`high`, `xhigh`). Mirrors
   * `PaneWire.effort` in bridge/types.ts. **Absent, never a placeholder**, and text only: read it
   * through `effortLabel` (lib/model-label.ts). Drawn only after a model.
   */
  effort?: string;
  /**
   * How full the context is and how much of the subscription's windows is used, as the harness's own
   * statusLine reported them. Mirrors `PaneWire.usage` in bridge/types.ts. **Absent, never a
   * placeholder**: drawn as dots beside the model (components/model-tag.tsx), and nothing decides on it.
   */
  usage?: PaneUsage;
  /**
   * The added account this session runs under (M101), present only for an ADDED account. Mirrors
   * `PaneWire.account` in bridge/types.ts. **Absent, never a placeholder**: the Default account, a
   * pane of no account-capable agent, and an older bridge all send no key, and every one of those
   * renders what it rendered before the field existed.
   */
  account?: { id: string; label: string };
  /**
   * What the checkout holding this pane's folder is on. Mirrors `PaneWire.gitHead` in bridge/types.ts.
   *
   * **Absent, never a placeholder**: a folder in no checkout, a reading the bridge has not taken yet,
   * an older bridge and an older crew member all send no key, and every one of those renders exactly
   * what it rendered before the field existed. Read it through `paneGitHead` (lib/git-head.ts), which
   * also drops a malformed one from a peer. Text only, never markup: a branch name is the repo's.
   */
  gitHead?: GitHead;
  /**
   * The version of this pane's project picture (ADR 0160). Mirrors `PaneWire.picture` in
   * bridge/types.ts. **Absent, never a placeholder**: no picture, an older bridge and an older crew
   * member all send no key, and the phone draws the agent's logo as before. Read it through
   * `panePicture` (lib/project-picture.ts), which drops a malformed one from a peer.
   */
  picture?: string;
  /**
   * The open asks a person may answer on this pane, as data, oldest first (ADR 0100). Mirrors
   * `PaneWire.asks` in bridge/types.ts. Every open ask is listed (the bridge caps at 50); the card
   * list shows the first five and folds the rest (lib/ask.ts `shownAsks`). **Absent on every pane with
   * a screen**, on an older bridge and on an older crew member, which all read as "no asks as data
   * here". An empty list is a real answer. Text only, never markup: every string came from a program.
   */
  asks?: Ask[];
  /**
   * The newest turn of a pane that has no screen (ADR 0101). A send or an abort names it, so a stale
   * name is refused instead of landing on a turn the person never saw. Absent on a pane with a
   * screen. Sent back unchanged, never shown.
   */
  turnId?: string;
  /**
   * The buttons this pane's program lists for the belt (M53 spec 07). Mirrors `PaneWire.actions` in
   * bridge/types.ts. At most four, in the program's order. **Absent on every pane with a screen**, on
   * an older bridge and on an older crew member, which all read as "no program buttons here". Text only,
   * never markup: every label came from a program, and an icon it names that this list lacks draws none.
   */
  actions?: PaneAction[];
  /**
   * The pane's input surface as the bridge reads it from the screen (M56 spec 04). Mirrors
   * `PaneWire.surface` in bridge/types.ts. The composer's Send slot is a function of it (M56 spec 06,
   * lib/send-slot.ts). Absent on an older bridge and on a pane the bridge has not read yet, which the
   * composer reads as `unknown(no-match)`.
   */
  surface?: Surface;
  /**
   * Mirrors `PaneWire.hooks` (M56 spec 11): the pane's hook source is `live` or `none`, or `holds`
   * when its hooks also hold permissions for the phone (M56 spec 12). Absent on an older bridge.
   */
  hooks?: "live" | "holds" | "none";
  /**
   * Mirrors `PaneWire.hold` (M56 spec 12): the pane's hook-held permission, its tool, the input shown
   * and its state. Absent when no hold waits or ended a moment ago, and on an older bridge.
   */
  hold?: HoldNote;
  /**
   * Mirrors `PaneWire.question`: the question the agent asks now, handed over by its plugin as data, an ask
   * of kind `questions`. The card answers it by id. Absent when none is open and on an older bridge.
   */
  question?: Ask;
  /**
   * Mirrors `PaneWire.sendProtocol` (M56 spec 05): the bridge runs the Send Protocol for this pane, so
   * the composer sends through it. Absent means sending text is off there (`COLLIE_SEND_PROTOCOL=0`, or
   * a crew member older than the protocol), and the composer says so (M56 spec 06).
   */
  sendProtocol?: true;
  /**
   * Present on a terminal pane whose bridge answers a screen card's tap by `POST /api/ask/<id>`, also
   * when a lead forwards it (M102 spec 14). On a crew member's pane it moves card taps off the raw keys
   * route. Absent from an older bridge.
   */
  askRoute?: true;
  /**
   * Mirrors `PaneWire.canStop` (M68): a Stop has a key to press on this pane, because its profile names an
   * interrupt key and is not revoked. The belt draws Stop for a pane with a screen only with it, and
   * only while `surface.turn` is `running` (`stopFor`, lib/harness-bar.ts). The bridge decides from the
   * profile; the app holds no harness name. Absent means no Stop here, and on an older bridge.
   */
  canStop?: boolean;
  /**
   * Mirrors `PaneWire.canSteer` (M69): a send on this pane may steer the running turn (`when: "steer"`
   * on `POST /api/send`). The composer offers Steer on the Send button's long press only when this is
   * true and the turn reads running. Absent from an older bridge, on a durable pane and on a harness
   * Collie cannot steer.
   */
  canSteer?: boolean;
  /**
   * Mirrors `PaneWire.held` (M56 spec 15): the pane's held sends, oldest first. The composer draws one
   * queued row per entry, with the text and Cancel (Resend on an ended one).
   */
  held?: HeldRow[];
  /**
   * A trick session's part, as its `partKey` (`host/trick/part`): the part whose view is the body. Mirrors
   * `PaneWire.view` in bridge/types.ts. Present only on a pane of `kind: "trick"`.
   */
  view?: string;
}

/** The icon names a program may give a belt action. Mirrors `PANE_ACTION_ICONS` in bridge/types.ts. */
export const PANE_ACTION_ICONS = ["play", "pause", "check", "x", "refresh", "archive", "flag", "star", "send", "note", "search", "more"] as const;
export type PaneActionIcon = (typeof PANE_ACTION_ICONS)[number];

/** One button of a durable program's section of the belt. Mirrors `PaneAction` in bridge/types.ts. */
export interface PaneAction {
  id: string;
  label: string;
  icon?: PaneActionIcon;
  busy?: boolean;
  disabled?: boolean;
}

/** What a person may choose on an ask. Mirrors `AskOption` in bridge/types.ts. */
export interface AskOption {
  id: string;
  label: string;
  /** A permission option has one. The options of a choice and of a form's choice field have none. */
  effect?: "allow" | "allow-always" | "deny" | "cancel";
  /** On an option of a `questions` ask only: what the agent says about it. */
  description?: string;
  /** On an option of a `questions` ask only: a sketch of the result, in a fixed-width font. */
  preview?: string;
}

/** One field of a form ask, or one question of a `questions` ask. Mirrors `AskField` in bridge/types.ts. */
export interface AskField {
  id: string;
  label: string;
  kind: "text" | "choice" | "toggle";
  required?: true;
  options?: AskOption[];
  maxLength?: number;
  /** A question only: a word or two that name it. */
  header?: string;
  /** A question only: more than one option may be picked. */
  multiple?: true;
  /** A question only: the person may answer in their own words. */
  own?: true;
}

/** The tool call an ask is about. Mirrors `AskTool` in bridge/types.ts. */
export interface AskTool {
  name: string;
  summary: string;
  output?: string;
}

/** One open ask, as the card draws it. Mirrors `Ask` in bridge/types.ts; ids are never shown. */
export interface Ask {
  id: string;
  kind: string;
  toolCallId: string;
  revision: number;
  title: string;
  itemId: string;
  options: AskOption[];
  /** A choice ask only: more than one option may be picked. */
  multiple?: true;
  /** A text ask only. */
  placeholder?: string;
  /** A text ask only: the most characters. Absent reads as 500. */
  maxLength?: number;
  /** A form ask only. */
  fields?: AskField[];
  reason?: string;
  tool?: AskTool;
  /** Present when the bridge cut or changed the program's title or reason. Such an ask offers no "Always allow". */
  cleaned?: true;
  /** When the ask stops waiting, ISO 8601. The card shows the time left. Absent: it waits for a person. */
  expiresAt?: string;
}

/** Who decided an ask first, and when, as a too-late answer says it. Mirrors `AskDecided` in bridge/types.ts. */
export interface AskDecided {
  by: "phone" | "program" | "timeout";
  at: string;
}

/** What a checkout is on: a branch by name, or a detached head at a full object name. */
export type GitHead = { kind: "branch"; name: string } | { kind: "detached"; sha: string };

export type PaneTodoStatus = "pending" | "in_progress" | "completed";

/** One item in a pane's todo list. Mirrors `PaneTodo` in bridge/todos.ts. */
export interface PaneTodo {
  id: string;
  text: string;
  status: PaneTodoStatus;
  activeForm?: string;
}

/** One running subagent of a pane's session. Mirrors `PaneSubagent` in bridge/subagents.ts. */
export interface PaneSubagent {
  /** The id `GET /api/pane/<id>/subagent/<agentId>` takes, the same one an Agent card opens. */
  agentId: string;
  agentType?: string;
  model?: string;
  /** The call's short description, one line. Empty when Claude Code wrote no meta file for it. */
  description: string;
  /** ISO 8601. */
  startedAt?: string;
  spawnDepth?: number;
  /**
   * `false` for a row read from the session's journal (Oh My Pi, Gentle Shell): no transcript route
   * serves it, so the row is not a tap. Absent on a Claude Code subagent, whose transcript opens.
   */
  transcript?: false;
}

/** One background job of a pane's session. Mirrors `PaneJob` in bridge/jobs-journal.ts. */
export interface PaneJob {
  id: string;
  /** The call's label, one line. Empty when the call named none. */
  label: string;
  /** The command it runs, one line, clipped. */
  command: string;
  /** ISO 8601. */
  startedAt: string;
  /** Absent while it runs, and on an end that named no code. */
  exitCode?: number;
  /** ISO 8601. Absent while it runs: a row with it has ended. */
  endedAt?: string;
}

/**
 * One rule as the pane sheet reads it. Mirrors `CacheRuleWire` in bridge/types.ts.
 *
 * `label`, `sourceTitle` and the publisher are another vendor's words about their own product, so they
 * are NOT translated — the same carve-out ADR 0030 makes for slash-command descriptions.
 */
export interface CacheRuleWire {
  id: string;
  label: string;
  ttlSeconds: number;
  confidence: CacheConfidence;
  sourceTitle: string;
  sourceUrl: string;
  retrievedAt: string;
  slidingWindow: boolean;
  automatic: boolean;
  note?: string;
  overridden?: { ttlSeconds: number; sourceUrl: string; retrieved: string; note?: string };
}

/** GET /api/cache-rules — this host's own catalog. Mirrors `CacheRulesResponse` in bridge/types.ts. */
export interface CacheRulesResponse {
  rules: CacheRuleWire[];
}

/** What the cache chip can say. Mirrors `CacheStateName` in bridge/cache/engine.ts. */
export type CacheStateName = "warm" | "expiring" | "cold" | "unknown";

/** How sure the number is. Mirrors `Confidence` in bridge/cache/claims.ts. */
export type CacheConfidence = "documented" | "reported" | "inferred" | "observed";

/** Why a `cold` reading is cold. Mirrors `ColdReason` in bridge/cache/engine.ts. */
export type CacheColdReason = "observed" | "expired" | "reset";

/** The action behind a cold reading. Mirrors `CacheResetWire` in bridge/cache/engine.ts. */
export interface CacheResetWire {
  ruleId: string;
  /** The rule's own label, a clause in English ("The model changed"). The sheet slots it into a sentence. */
  label: string;
  at: number;
}

/**
 * One pane's prompt-cache reading. Mirrors `PaneCache` in bridge/cache/engine.ts.
 *
 * A few small fields, because the source title and the retrieved date do not ride every pane: the
 * sheet fetches the rule catalog once from `GET /api/cache-rules`.
 */
export interface PaneCache {
  state: CacheStateName;
  /** Epoch ms the cache dies. The chip counts down to this against one page clock. */
  expiresAt?: number;
  ttlSeconds: number;
  ruleId: string;
  confidence: CacheConfidence;
  lastRequestAt?: number;
  /** When the evidence was read. Shown in the sheet as "last read 4m"; never used to decide a state. */
  measuredAt?: number;
  /** Present, and always `true`, when the number came from the operator's `cache-rules.toml`. */
  overridden?: true;
  /** Present on a `cold` reading only, and absent from a bridge older than the field. */
  coldReason?: CacheColdReason;
  /**
   * The action behind a cold reading: the one since the last turn when `coldReason` is `reset`, the one
   * that most likely made the last turn miss when it is `observed`.
   */
  reset?: CacheResetWire;
}

/** A Herdr workspace ("space") — a project-scoped container of tabs. */
export interface WorkspaceView {
  workspaceId: string;
  number: number;
  label: string;
  focused: boolean;
  activeTabId: string;
  tabCount: number;
  paneCount: number;
  /**
   * The Git repo this space sits in, when the multiplexer reports one.
   *
   * Absent means "no repo, or this multiplexer keeps no such mapping" — and absence is what hides
   * the worktree rows, so no extra call is needed to decide whether to show them.
   */
  repoRoot?: string;
  /** Whether this space is a linked worktree of `repoRoot`, not the repo's own checkout. */
  isWorktree?: boolean;
  /** The space's own folder, when the multiplexer keeps one (herdr worktree, tmux session_path). */
  folder?: string;
  /**
   * What the checkout holding {@link folder} is on. Mirrors `WorkspaceView.gitHead` in bridge/types.ts.
   *
   * **Absent, never a placeholder**, by the same rule as {@link AgentView.gitHead}, and read through
   * `spaceWorktreeContext` (lib/spaces.ts), which drops a malformed one from a peer.
   */
  gitHead?: GitHead;
  /**
   * The ref a worktree space was cut from, as the machine holding it wrote it down. Mirrors
   * `WorkspaceView.base` in bridge/types.ts: only on a worktree, absent when unknown.
   */
  base?: string;
  /**
   * Which member of the crew this space lives on — the same tag a pane and a session carry.
   *
   * Present exactly when `servers` is, absent otherwise, so a solo body is unchanged. Herdr numbers
   * spaces PER MACHINE, so `(host, workspaceId)` is a space's identity in a crew — see `spaceKey`
   * in lib/hosts.ts, and `ambientSpaces`, which narrows these rows to the address the URL is on.
   */
  host?: string;
}

/** A tab within a workspace (holds one or more panes). */
export interface TabView {
  tabId: string;
  workspaceId: string;
  number: number;
  label: string;
  focused: boolean;
  paneCount: number;
  /** Which member of the crew this tab lives on — same rule as {@link WorkspaceView.host}. */
  host?: string;
}

export type BridgeStatus = "connected" | "disconnected";

/** Why the multiplexer is down, when the bridge can name it (mirrors MuxFault in bridge/types.ts). */
export type MuxFault = "token-refused";

/**
 * Per-device authorisation for this client (mirrors DeviceAuth in bridge/types.ts). Present in the
 * snapshot only when the feature is enabled on the bridge; absent = not enforced.
 */
export interface DeviceAuth {
  /** Whether per-device authorisation is enforced at all. */
  enforced: boolean;
  /** The opaque device identifier from the trusted header, or null if absent / feature off. */
  device: string | null;
  /** Whether this device may perform sensitive (terminal-driving / structural) actions. */
  authorized: boolean;
}

/**
 * True when device auth is enforced and this device is NOT authorised — i.e. the UI should drop to
 * read-only. False when the feature is off, the device is allowlisted, or the state isn't known yet.
 */
export function isReadOnly(device: DeviceAuth | undefined): boolean {
  return !!device && device.enforced && !device.authorized;
}

// ── Device pairing (mirrors bridge/pairing.ts) ───────────────────────────────────────────────────
// The OTHER write gate: a bearer credential this device holds, independent of the header-based
// DeviceAuth above and composing with it by AND. See lib/pairing.ts for the client-side store.

/** One paired device, as `GET /api/devices` reports it. The token itself never leaves the bridge. */
export interface PairedDeviceWire {
  label: string;
  createdAt: number;
  lastSeenAt: number;
  /**
   * When the token stops working (epoch ms), or null for no expiry (M46 spec 01). Optional on this
   * side so a fixture or an older answer without it reads as "no expiry".
   */
  expiresAt?: number | null;
  /** True once `expiresAt` has passed. The device stays listed until it is revoked. */
  expired?: boolean;
  /** True for the device making the request — i.e. the one you're reading this on. */
  current: boolean;
}

/** The body of `GET /api/devices` and `POST /api/devices/revoke`. */
export interface DevicesResponse {
  /**
   * Whether a bearer token is required for writes. Not a setting — it is simply "at least one device
   * is paired", so pairing nobody leaves Collie exactly as it was.
   */
  enforced: boolean;
  /** The label this request's token authenticated as, or null when it authenticated as nobody. */
  current: string | null;
  /**
   * True when this request's token belongs to a paired device whose expiry passed — so a cold open
   * can say "pairing expired" without first failing a write. Absent reads as false.
   */
  currentExpired?: boolean;
  devices: PairedDeviceWire[];
}

/**
 * Why a `POST /api/pair` claim was rejected: the `error` field of its 400 body, or — for
 * `identity-required` — the access gate's 403, which refuses before the claim is reached (#512).
 */
export type PairFailure =
  | "no-pending"
  | "expired"
  | "exhausted"
  | "bad-code"
  | "duplicate-label"
  | "bad-request"
  | "identity-required";

/**
 * One entry in the snapshot's session registry — a named Herdr session the bridge is fanning out.
 * Order is primary-first, then alphabetical. An unreachable session (crashed / stale socket) reports
 * `reachable: false` with zeroed counts and renders greyed-out, non-clickable in the switcher.
 */
export interface SessionSummary {
  /** Registry name, e.g. "default", "collie-demo". The identity: `?s=` and `?session=` carry it. */
  name: string;
  /**
   * The operator's display label for this session (`spaces.toml`). Display-only, print it through
   * `sessionDisplayName` (lib/hosts.ts), never address by it. Absent from an older bridge, and from a
   * session the operator gave no label.
   */
  label?: string;
  /** The `cfg.socketPath` session — all no-`?s=` requests map to it. */
  isPrimary: boolean;
  /** Whether the last poll of this session's socket succeeded. */
  reachable: boolean;
  /** Agent-pane count (0 when unreachable). */
  agents: number;
  working: number;
  blocked: number;
  /**
   * Which member of the crew fronts this session — the `?h=` value. Present exactly when
   * {@link SnapshotResponse.servers} is (CREW_PROTOCOL.md §9.2/§11); absent on every solo snapshot.
   * Sessions are a PER-HOST registry, which is why the switcher lists one host's sessions at a time:
   * a flat merged list would offer "default" twice with no way to tell them apart.
   */
  host?: string;
  // ── THE SESSION CARD (M55) ──────────────────────────────────────────────────────────────────
  //
  // Every field below is optional because a bridge older than M55 sends none of them, and absent
  // means what the phone did before: the session is a terminal session, its capabilities are asked
  // of `/api/config`, and nothing about it is drawn differently. Read them through
  // lib/session-cards.ts, never off the row by hand.
  /** A terminal session (a multiplexer) or a program session (a durable program). */
  kind?: SessionKind;
  /** The multiplexer's name, or the program's cleaned host name. Printed, never branched on. */
  mux?: string;
  /** This session's capability set, the same keys `/api/config`'s `mux.capabilities` answers. */
  caps?: Record<string, boolean>;
  /** Whether the session runs on this machine or is reached over the network. */
  where?: SessionWhere;
  /** Whether the session answers yet. */
  state?: SessionState;
  /** Whether the session wears the Experimental mark. */
  experimental?: boolean;
  /** A program refused for its wire version: the one sentence that says why. Absent everywhere else. */
  notice?: string;
}

/** {@link SessionSummary.kind}. `trick` is reserved for Collie tricks (M94); no bridge sends a card of it yet. */
export type SessionKind = "terminal" | "program" | "trick";
/** {@link SessionSummary.where}. */
export type SessionWhere = "local" | "remote";
/** {@link SessionSummary.state}. */
export type SessionState = "ready" | "starting" | "unreachable";

/** What a pinned message was, as Chat drew it (mirrors `PinKind` in bridge/pins/store.ts). */
export type PinKind = "user" | "reply" | "thinking" | "notice" | "tool";

/**
 * One pin as the bridge's list answers it (M90): everything of the pin but its text, with the first 400
 * characters of it and its length. The whole text is one `GET ?pin=<id>` away ({@link PinFull}).
 */
export interface PinRow {
  id: string;
  /** The Chat item id the pin was made from (lib/chat-items.ts). */
  itemId: string;
  kind: PinKind;
  excerpt: string;
  textLength: number;
  /** The first 80 characters of the text, to find the block again when its id changed. */
  anchor: string;
  /** A tool card's name and the one-line gist of its input. */
  tool?: { name: string; input?: string };
  /** The block's own time in the log, ISO. */
  ts?: string;
  /** Epoch ms the pin was made. */
  pinnedAt: number;
}

/** One pin with its whole text: `GET ?pin=<id>`, and the answer of a `POST`. */
export type PinFull = Omit<PinRow, "excerpt" | "textLength"> & { text: string };


/**
 * One member of the crew (CREW_PROTOCOL.md §9.2) — mirrors `ServerSummary` in bridge/types.ts field
 * for field. The lead's own entry is included, so the phone renders one uniform host list instead of
 * special-casing "here".
 *
 * Note what is NOT here: per-host agent/working/blocked counts. `SessionSummary` carries those
 * because the bridge computes them per session; a `ServerSummary` does not, so the switcher derives
 * them client-side from the merged `agents` array (see `hostCounts` in lib/hosts.ts). That keeps the
 * counts consistent with the rows actually on screen — including an unreachable host's last-good
 * panes, which stay listed rather than zeroing (§10.2).
 */
export interface ServerSummary {
  /** Member id — the `?h=` value. */
  id: string;
  /** Operator-chosen label; today the member id itself. */
  name: string;
  isLead: boolean;
  /** Whether the lead's last poll of this member succeeded. Always true for the lead's own entry. */
  reachable: boolean;
  /** Version negotiation state (§7). */
  protocol: "ok" | "incompatible" | "unknown";
  /** The peer's refusal reason, verbatim, when incompatible — rendered as text, never paraphrased. */
  protocolDetail?: string;
  /**
   * §10.2's presentation split for a member that is not answering. `reconnecting` means the lead is
   * retrying inside its budget and nothing is asked of the operator; `attention` means re-dialling
   * cannot fix it.
   *
   * **Absent means "no distinction offered"**: a reachable member, or a lead older than the field.
   * Beside `reachable: false` an absent value therefore renders today's single word, which is what
   * keeps a new phone honest in front of an old lead (§7.1).
   */
  linkState?: "reconnecting" | "attention";
  /**
   * The registry name of the multiplexer this member drives, for `collie sessions`; mirrors
   * `ServerSummary.mux` in bridge/types.ts. Absent when the member never said. The Machines sheet
   * lists it under a machine that runs more than one instance (M77).
   */
  mux?: string;
  /**
   * The hostname the member reads itself (M77). Two rows with the same `host` are one machine
   * (lib/machines.ts). Absent on an older member: such a row is a machine of its own.
   */
  readonly host?: string;
  /**
   * The non-primary session whose own `workspaces` and `tabs` this merged snapshot carries for this
   * machine. Absent means the machine's primary session (or a lead older than the field).
   */
  readonly topologySession?: string;
  /** Epoch ms, stamped by the LEAD on receipt — never the peer's clock (§10.2). `0` = never answered. */
  lastSeenAt: number;
}

/**
 * `GET /api/crew` — the lead's own answer to "how is my whole crew doing?" (CREW_PROTOCOL.md §9.2,
 * §10.2). Read-level, and read-ONLY: nothing on this response is an affordance to change the crew.
 * Join / leave / promote / rotate stay CLI verbs (M5 non-goal), so the page it feeds has no button
 * that mutates anything.
 *
 * **Only a LEAD serves it.** A solo collie and a peer both answer 404 with the app's ordinary JSON
 * error shape, which `crewLoader` (lib/loaders.ts) turns into `null` rather than a thrown error —
 * "there is no crew here" is an answer, not a failure.
 *
 * Deliberately NOT folded into `SnapshotResponse.servers`: that roster is what every host-aware
 * surface polls on the hot path, and it carries exactly the fields those surfaces need. The census
 * below (secret generation, warrant generations, enrolment times, per-member versions) is one
 * page's worth of detail, and putting it on the snapshot would make every phone pay for it on every
 * poll. Where the two overlap — `health`, `lastSeenAt` — the meanings are the same ones
 * `ServerSummary` documents, measured on the same clock.
 */
export interface CrewStatusResponse {
  crew: {
    id: string;
    /** Operator-chosen crew name. */
    name: string;
    /** Which rotation of the shared secret is current; a member below it has not caught up yet. */
    secretGeneration: number;
    /** Epoch ms on the LEAD's clock, like every other timestamp here — date it against `ts`. */
    rotatedAt: number;
  };
  /** The collie answering — i.e. the lead itself. `version` is what a member is compared against. */
  self: { id: string; name: string; version: string };
  /**
   * The member named ahead of time to take over if the lead goes silent (ADR 0027), or `null` when
   * none is named. `warrantGeneration` is null when the deputy holds no warrant yet.
   */
  deputy: { id: string; warrantGeneration: number | null } | null;
  /** Lead first, then peers by id — the same order the roster uses, so the two pages agree. */
  members: CrewMemberStatus[];
  /**
   * The LEAD's clock when it assembled this body. Every timestamp above and below is stamped on
   * that same clock, so it is the only sound thing to age them against — never `Date.now()`
   * (lib/host-health.ts's header has the argument in full).
   */
  ts: number;
}

/** One machine's row in the census. */
export interface CrewMemberStatus {
  /** Member id — the `?h=` value, so a row can navigate straight to that machine's home. */
  id: string;
  name: string;
  isLead: boolean;
  /** How the operator reached it; absent for the lead's own entry. Rendered verbatim, in mono. */
  address?: string;
  /** Epoch ms on the lead's clock when this member joined; absent for the lead's own entry. */
  enrolledAt?: number;
  /**
   * Four states, and the last two are the loud ones: `incompatible` is a version that must be
   * fixed, `conflicted` is two collies both believing they lead this crew. Neither is a transient
   * the next poll clears, so the page names them rather than folding them into "unreachable".
   */
  health: "reachable" | "unreachable" | "incompatible" | "conflicted";
  /** The lead's reason, verbatim — never paraphrased, because the fix follows from the words. */
  reason?: string;
  /** Epoch ms, stamped by the LEAD on receipt (§10.2). `0` = never answered. */
  lastSeenAt: number;
  /** The Collie version this member reports; absent until it has answered once. */
  version?: string;
  /** Enrolled under an older secret generation and has not picked up the current one. */
  secretBehind: boolean;
  /** Enrolled, never reached — so nothing about it has ever been confirmed. */
  provisional: boolean;
  /** Set only when `health` is `conflicted`: who this member thinks leads, and under what warrant. */
  conflict?: { leadMemberId: string; warrantGeneration: number | null };
  /**
   * §10.2's presentation split, the same field {@link ServerSummary.linkState} carries — and NOT a
   * fifth value of `health`. Absent means the lead offered no distinction, and the page then prints
   * the word it always printed.
   */
  linkState?: "reconnecting" | "attention";
  /** The multiplexer this member drives, by registry name (M76). Absent when it has not said. */
  mux?: string;
  /** The hostname the member reads itself (M77), the key the crew page groups by. Absent: its own machine. */
  readonly host?: string;
}

/**
 * One reading of a machine's load (mirrors `MachineSample` in the bridge's machine-stats module).
 * Fractions run 0 to 1, bytes are plain numbers, and the optional fields are absent where the
 * platform gives no counter: `load1` on Windows, `rxBps` and `txBps` where there are no interface
 * counters. Absent means "not reported", never zero.
 */
export interface MachineSample {
  /** Busy fraction of all cores since the previous sample. */
  cpu: number;
  cores: number;
  /** Bytes in use, not counting reclaimable cache where the platform says so. */
  memUsed: number;
  memTotal: number;
  load1?: number;
  rxBps?: number;
  txBps?: number;
  /** The filesystems holding home, the root and the state folder, one per device. Absent: not reported. */
  disks?: MachineDisk[];
}

/**
 * One filesystem, in bytes. `used / total` is `df`'s Use%, and `total - used` is what a normal process
 * can still write. `mount` is the label to show: `/var/home`, `/`, `C:`.
 */
export interface MachineDisk {
  mount: string;
  used: number;
  total: number;
}

/** One alert rule: fire when the value stays at or above `above` (0.5 to 0.99) for `forMin` minutes (5 to 120). */
export interface MachineAlertRule {
  above: number;
  forMin: number;
}

/** The rules of one machine. A missing key means no rule for that metric. */
export interface MachineAlerts {
  cpu?: MachineAlertRule;
  mem?: MachineAlertRule;
  disk?: MachineAlertRule;
}

/** The metrics an alert can watch. Disk is judged on the fullest filesystem. */
export type MachineMetric = "cpu" | "mem" | "disk";

/**
 * One machine in `GET /api/machines`. `sample` is absent for a machine that does not report load
 * yet (an older member) and for one that has not answered; `sampledAt` is stamped by the lead on
 * receipt, on the same clock as the answer's `ts`.
 */
export interface MachineRow {
  id: string;
  name: string;
  isLead: boolean;
  health: "reachable" | "unreachable" | "incompatible" | "conflicted";
  sample?: MachineSample;
  sampledAt?: number;
  alerts: MachineAlerts;
  /** Episodes open now. */
  firing: MachineMetric[];
  /** The last complete minutes for the small charts; only when asked for with `?spark=N`. */
  spark?: MachineSpark;
}

/**
 * One value per complete minute, oldest first; the newest is the minute before the one the answer's
 * `ts` falls in. Fractions to two places, `null` for a minute with no reading.
 */
export interface MachineSpark {
  stepMs: number;
  cpu: (number | null)[];
  mem: (number | null)[];
}

/**
 * The machines census. Served by a lead and by a solo collie (one row, `isLead` true); a peer
 * answers 404 `crew.not_lead`. `ts` is the answering bridge's clock: every age on the page is
 * measured against it, never against `Date.now()`.
 */
export interface MachinesResponse {
  ts: number;
  machines: MachineRow[];
}

/**
 * One minute of history: `[t, cpuAvg, cpuMax, memFrac, rxBps | null, txBps | null, diskFrac | null]`.
 * `t` is epoch ms on the answering bridge's clock. The network pair is `null` where the platform gave
 * no counters. `diskFrac` is the fullest filesystem's fraction: `null` for a minute with no disk
 * reading, and absent from a bridge older than the field.
 */
export type MachineHistoryPoint = [number, number, number, number, number | null, number | null, (number | null)?];

/** `GET /api/machines/:id/history`: oldest first, at most 1440 points, a gap is a missing minute. */
export interface MachineHistoryResponse {
  ts: number;
  stepMs: number;
  points: MachineHistoryPoint[];
}

/**
 * Version / upgrade status for the running Collie (mirrors UpdateInfo in bridge/types.ts). Optional
 * on the snapshot — an older bridge omits it entirely, which the client treats as "no info" (the
 * update banner renders nothing). `latest` is null when the newest upstream release isn't known.
 */
/**
 * WHICH update band a dismissal is about (mirrors `DismissScope` in `bridge/update.ts`).
 *
 * `offer` is "a release is available on this machine"; `crew` is "that machine is standing behind,
 * and a package manager owns it". Two decisions, two fields on {@link UpdateInfo}: putting one down
 * must not put the other down with it, even when both name the same version.
 */
export type DismissScope = "offer" | "crew";

/**
 * What the release ahead changes about the CREW LINK (mirrors `UpdateLinkChange` in
 * `bridge/types.ts`, M27/06). `from` is this install's own wire version, `to` is the one the
 * release speaks.
 */
export interface UpdateLinkChange {
  from: number;
  to: number;
}

/**
 * A release in the delta that asked to reach operators today (mirrors `UpdateUrgent` in
 * `bridge/types.ts`, ADR 0046).
 *
 * `reason` is that release's own sentence, in the release's English. It is a quotation and is never
 * translated; only the label beside it is.
 */
export interface UpdateUrgent {
  version: string;
  reason: string;
}

export interface UpdateInfo {
  /** The version this bridge is running, e.g. "0.11.0". */
  current: string;
  /** Newest upstream release, e.g. "0.12.0", or null when unknown. */
  latest: string | null;
  /** GitHub release page for `latest` (the banner links to it), or null when `latest` is unknown. */
  latestUrl: string | null;
  /** A newer release than `current` exists upstream — the update action will fetch it. */
  releaseAvailable: boolean;
  /** Newest release of a HIGHER major than `current`, or null. A routine update never crosses it —
   *  `update --major` is the consent (ADR 0020), so the banner names that command. */
  majorAvailable: string | null;
  /** GitHub release page for `majorAvailable`, or null when there is none. */
  majorUrl: string | null;
  /**
   * How this Collie is installed — decides the banner's command spelling: Herdr actions reach only a
   * Herdr-managed (detached) checkout, every other kind is told the `collie` verbs. Absent on an
   * older bridge (pre-M14, the git-install era), which reads as Herdr-managed.
   */
  installKind?: UpdateInstallKind;
  /**
   * The package manager's own upgrade command for this machine, resolved on the HOST at boot.
   * Absent on every kind but `packaged`, and absent on a packaged install under a prefix nobody
   * recognises — there the boundary sentence stands alone.
   *
   * The phone never derives it: the prefix is a fact about that machine, and a second derivation
   * here would be a second thing to drift.
   */
  packageCommand?: string;
  /**
   * The build the lead answers the crew with (`<semver>` or `<semver>+<sha>`); `current` is its plain
   * `package.json` version. A `-dev` build here leads no crew run (`leadLevelsCrew` in
   * `lib/crew-level.ts`). Absent on an older bridge, which reads as a release.
   */
  build?: string;
  /**
   * The release whose OFFER the operator closed, or null. Held by the BRIDGE, so the decision holds
   * on every screen (M17/08). Absent on an older bridge, which reads as "nothing dismissed".
   */
  dismissedVersion?: string | null;
  /**
   * The version whose quiet CREW notice the operator closed, or null. A separate decision from the
   * offer above: they are about different machines. Absent on an older bridge.
   */
  dismissedCrewVersion?: string | null;
  /**
   * When that crew close was made, epoch ms on the bridge's clock (1.21.1). Absent when none was, on
   * an older bridge, and on a close written before the stamp: all three read as "the close covers
   * every run of that version". A crew run that settles AFTER the stamp is a new run, and its failure
   * may be named again.
   */
  dismissedCrewAt?: number | null;
  /**
   * The release ahead changes the crew wire, and by how much — absent when it does not (M27/06).
   *
   * Absent on a solo install, absent when the release speaks the wire this install already speaks,
   * and absent when the release says nothing about it (every release before 1.8.0, and every read
   * that failed). The three read the same way on screen: no sentence.
   */
  linkChange?: UpdateLinkChange | null;
  /**
   * The newest release in the delta that called itself urgent, and why — absent when none did
   * (ADR 0046). Absent on an older bridge too, which reads the same way: no label, no sentence.
   */
  urgent?: UpdateUrgent;
  /** The running bridge PROCESS is behind the on-disk code — a `systemctl restart` picks it up. */
  bridgeStale: boolean;
  /**
   * The collie on disk is no longer the one this process runs — a package manager replaced the root
   * under a live bridge, either with a new version or with a rebuild of the same one. Absent on a
   * bridge older than M17/02, which reads as "not raised".
   */
  restartNeeded?: boolean;
  /** The command that clears {@link restartNeeded}, spelled on the HOST for its install kind. */
  restartCommand?: string;
  /** When the upstream check last ran (epoch ms), or null if it hasn't. */
  checkedAt: number | null;
  /** Every release newer than `current`, oldest first — what one update folds in. Absent on an
   *  older bridge, which the card reads as "nothing to list". The phone never fetches release notes:
   *  the host reads each release's small sidecar, and this is the whole of what it sends on. */
  newerVersions?: string[];
  /** The detached updater's run record. Absent when this install has never run one. */
  run?: UpdateRun;
  /**
   * The peer legs of a crew-wide run that this machine has NO run record for (M20/09).
   *
   * "Retry crew update" levels the peers without touching this machine, so nothing is written to
   * `update.json` and `run` is absent for the whole run. The legs then ride here instead of being
   * dropped. When `run` IS present they ride `run.peers`, exactly as they always have.
   *
   * Two positions, ONE reader: `peerLegsOf` in `lib/update-ribbon.ts`. Nothing else may read either
   * field directly, or the band and the card go back to disagreeing about the same run.
   */
  peers?: UpdatePeerLeg[];
  /**
   * When every leg of that peers-only run reached a terminal state (M20/01), or absent while one is
   * still open. `run.settledAt` carries it when there is a run record. Same two positions, same one
   * reader, {@link crewSettledAt}.
   */
  settledAt?: number;
  /**
   * The version the run behind those top-level {@link peers} levels the members TO (M32). Sent only
   * beside them, never on `run`, whose own `to` says it. Absent on a bridge that predates it.
   *
   * It is what tells a run that moves only the members from one whose lead moves too. A peers-only
   * run levels them to this machine's own version, so `peersTo` equals {@link current}. A full run
   * begins its queue before its own record lands, and for that while its legs ride here with the
   * release above `current` as their target. `lib/update-screen.ts` is the reader.
   */
  peersTo?: string;
  /** This machine's release line (M60 spec 01, ADR 0110). Absent on a bridge older than the field,
   *  which is Stable. */
  line?: ReleaseLine;
  /**
   * The Stable release "Go back now" installs, when this machine is on Stable and runs an Edge build
   * that is ahead of every Stable release. `exceptions` names the state files that build cannot read
   * (ADR 0110), which the page shows before the button. Absent otherwise.
   */
  back?: { to: string; exceptions: string[] };
}

/** A machine's release line: Stable takes final releases only, Edge also takes `-edge.N` builds. */
export type ReleaseLine = "stable" | "edge";

/** The answer of `POST /api/update/line`: the record as saved, with the request id it answers. */
export interface ReleaseLineReceipt {
  ok: true;
  line: ReleaseLine;
  /** Builds this machine rolled back from, which are never offered again. */
  rejected: string[];
  changedAt: number | null;
  requestId: string;
  /** The same request id with the same line was seen before; nothing changed this time. */
  replay?: true;
}

/** Which switch decided the anonymous install count (`bridge/telemetry.ts`, a closed set). */
export type TelemetryDecider =
  | "do_not_track"
  | "env"
  | "config"
  | "settings"
  | "ci"
  | "mirror"
  | "dev_build"
  | "url"
  | "default";

/** The phone's own switch: two words. */
export type TelemetrySetting = "on" | "off";

/** The exact message the next ping would send. A test on the bridge pins its key set. */
export interface TelemetryPing {
  v: number;
  id: string;
  day: string;
  version: string;
  os: string;
  arch: string;
  install: string;
  line: string;
}

/** `GET /api/telemetry`: whether the count is on, which switch decided, and the next message. */
export interface TelemetryView {
  on: boolean;
  decidedBy: TelemetryDecider;
  /** The phone's switch as saved on the machine, or null when it never made one. */
  setting: TelemetrySetting | null;
  /** The exact JSON of the next ping; null when the count is off. */
  next: TelemetryPing | null;
}

/** The answer of `POST /api/telemetry`: the same view, with the request id it answers. */
export interface TelemetryReceipt extends TelemetryView {
  ok: true;
  requestId: string;
  /** The same request id with the same setting was seen before; nothing changed this time. */
  replay?: true;
}

/** The answer of `POST /api/update/back`: the same shape as a rollback's start. */
export type GoBackStartResponse = RollbackStartResponse;

/**
 * Where an update run is (mirrors `bridge/update-run.ts`). `done`, `rolled-back`, `stuck` and
 * `interrupted` are terminal; the four in the middle are somebody still driving it.
 *
 * `restarting` and `verifying` are the states the operator stares at, and the card renders them as
 * PROGRESS. The bridge is gone during `restarting` — that is the update working, not an outage.
 */
export type UpdateRunState =
  | "idle"
  | "preflight"
  | "staging"
  | "restarting"
  | "verifying"
  | "done"
  | "rolled-back"
  | "stuck"
  | "interrupted";

/** The run record the bridge and the standby door both report (mirrors `bridge/update-run.ts`). */
export interface UpdateRun {
  schema: number;
  state: UpdateRunState;
  /** The version this run started from, or null when there was none to name. */
  from: string | null;
  /** The version it is going to. */
  to: string | null;
  startedAt: number;
  updatedAt: number;
  pid: number;
  attempt: number;
  /** Why it is where it is, when that needs a sentence. */
  reason?: string;
  /**
   * A bounded tail of what the run has to show for itself. On a failure it is the service log; while
   * staging it is the fetch-and-build progress (M20/10). Never both, and absent on a bridge older
   * than either.
   */
  logTail?: string;
  /** The command the operator runs by hand — carried only by `stuck`. */
  recovery?: string;
  /**
   * The run's own opaque id (M16/04). Absent on a run started before the crew learned to follow, and
   * on a bridge that predates it — both read as "no run to key on", which is the closed case.
   */
  runId?: string;
  /**
   * `rollback` when this run goes BACK to a build kept on disk (M60 spec 01): `to` is then the older
   * version and `from` the one left. `switch` when it goes down to a Stable release after the line
   * changed ("Go back now", or a member following its lead down). Absent on every update, and on a
   * bridge older than the field.
   */
  action?: "rollback" | "switch";
  /**
   * The peer legs of a crew-wide run (M16/04). Absent on a solo run, and absent on a bridge that
   * predates it — the page then falls back to the census rows, which is the same screen with older
   * facts on it rather than a broken one.
   */
  peers?: UpdatePeerLeg[];
  /**
   * When every peer leg of this run reached a terminal state (M20/01). Absent while one leg is still
   * open, and absent on a bridge that predates the field — both read as "not settled", which is the
   * reading that keeps a page polling rather than one that declares a moving crew finished.
   */
  settledAt?: number;
}

/**
 * A peer's own answer about itself, gathered over the crew link (M16/03). The verdict and the
 * reasons are that machine's own preflight, so a red here is a real red on that machine.
 *
 * `unknown` is a first-class verdict: the lead asked and got nothing back. It renders as unknown
 * with a reason, never as green.
 */
export type UpdateCrewVerdict = "green" | "amber" | "red" | "unknown";

/** One member of the crew, as `GET /api/update/check` reports it (M16/03). */
export interface UpdateCrewMember {
  /** The member's name, spelled the way the crew census spells it. */
  name: string;
  /** The version that member runs, or null when the lead could not learn it. */
  version: string | null;
  verdict: UpdateCrewVerdict;
  /** Why the verdict is what it is. A red or an unknown with no reason is a defect. */
  reasons: string[];
  /** When that member's answer was taken (epoch ms), or null when it never reported. A
   *  six-hour-old green and a four-second-old green are different facts, so every row that has
   *  reported is dated. */
  asOf: number | null;
  /**
   * The lead's own health for this member, when it sent one. Absent from an older bridge, and absent
   * means "no idea why".
   *
   * Nothing on the phone reads it yet. It is mirrored so this type does not quietly lag the wire,
   * and because it is the fact ADR 0050's last point needs: the update card is to name the members
   * already not answering BEFORE the crew tap, and this is what says which those are.
   */
  health?: "reachable" | "unreachable" | "incompatible" | "refused" | "conflicted";
  /**
   * How that member is installed, when its own report named a kind. Absent means unknown, and
   * unknown counts as NOT packaged — an older bridge sends nothing and the page behaves as it did.
   *
   * A `packaged` member waits for its package manager, so the page says so and leaves it out of the
   * peers-behind count: a count the operator cannot clear from the phone is a nag.
   */
  installKind?: UpdateInstallKind;
}

/** The bridge and the CLI (`bridge/crew/lead.ts`, `bridge/update-action.ts`, `cli/crew-update.ts`) know this row by this name. */
export type CrewUpdateRow = UpdateCrewMember;

/**
 * One peer's leg of a crew-wide run (M16/04). Every field past the name is optional, because this
 * arrives from a spec that lands beside this one and a reader must degrade rather than throw.
 */
export interface UpdatePeerLeg {
  name: string;
  state: UpdatePeerLegState;
  /** The version that peer runs right now, when the lead knows it. */
  version?: string | null;
  /** Why the leg is where it is. Carried on a failure, and required on a rolled-back leg. */
  reason?: string;
  updatedAt?: number;
}

/**
 * Where one peer's leg is, as the LEAD derived it from its sweep (M16/04, CREW_PROTOCOL.md §20).
 *
 * Deliberately not `UpdateRunState`: the lead never runs a peer's updater and never sees its
 * staging, so it can only report what the link told it — behind and waiting, moving, arrived, fallen
 * back, or gone quiet. The four run states it cannot distinguish all read as `updating`.
 *
 * The union stays open to the run states as well, because a bridge from before this split sent
 * those, and a client that dropped such a leg would lose the row nobody may lose.
 */
export type UpdatePeerLegState =
  | "waiting"
  | "updating"
  | "done"
  | "rolled-back"
  | "unreachable"
  /** A package manager owns that machine (ADR 0035). Terminal like `done`, and never a failure. */
  | "package-managed"
  | UpdateRunState;

/** How a machine is installed, as the bridge reports it. Absent means unknown, never packaged. */
export type UpdateInstallKind = "linked-clone" | "detached-checkout" | "binary" | "packaged" | "unknown";

/** One preflight check (mirrors `cli/update-check.ts`). `id` is stable; the prose is not. */
export interface PreflightCheck {
  id: string;
  verdict: "green" | "amber" | "red";
  reason: string;
  /** The one command that clears it, where one exists. */
  remedy?: string;
}

/** The preflight report: the worst verdict, and every check behind it. */
export interface PreflightReport {
  schema: number;
  verdict: "green" | "amber" | "red";
  checks: PreflightCheck[];
  /**
   * The build `collie update --rollback` would go back to, when this machine keeps one (M60 spec 01):
   * the version it runs now and the older one on disk. Absent when there is none, and on a bridge
   * older than the field. The Updates page offers Roll back only when it is here.
   */
  rollback?: { from: string; to: string };
}

/**
 * `GET /api/update/check` — the update snapshot plus the preflight the button is gated on.
 *
 * `preflight: null` is a fact, not an omission: it means the check could not be run here, which
 * REFUSES an update rather than allowing one. `crew` is optional because a bridge older than the
 * crew-wide check omits it; that reads the same as "no peer rows" on the phone.
 */
/** One CHANGELOG group of a release, as its bullets' bold leads. The leads are the release's own
 *  English, quoted, never translated; `name` is one of Added, Changed, Fixed, Packaging, Docs. */
export interface ReleaseNotesGroup {
  name: string;
  leads: string[];
}

/** What one release changed (1.21.1). `url` is its GitHub release page. */
export interface ReleaseNotes {
  version: string;
  url: string;
  groups: ReleaseNotesGroup[];
}

/** `GET /api/update/check`'s `releaseNotes` (1.21.1). */
export interface UpdateNotes {
  /** The running version's notes, or null when the host could not read them. */
  current: ReleaseNotes | null;
  /** Each release in the delta that published notes, oldest first, like `newerVersions`. Releases
   *  before 1.21.1 published none, so a delta of only those lists nothing. */
  offered: ReleaseNotes[];
}

export interface UpdateCheckResponse extends UpdateInfo {
  preflight: PreflightReport | null;
  /**
   * What the releases changed (1.21.1). Only on this route, never on the snapshot: a list of
   * sentences is the Updates page's, and the snapshot is polled by every open client. Absent on an
   * older bridge, which reads as nothing to list.
   */
  releaseNotes?: UpdateNotes;
  /**
   * Every peer's version and preflight (M16/03). Absent on a solo install, and absent on a bridge
   * that predates the crew-wide check. Both read as "no peer rows", which is the same screen.
   */
  crew?: UpdateCrewMember[];
}

/** `POST /api/update` — the 202. The run itself is followed on the snapshot from here. */
export interface UpdateStartResponse {
  ok: true;
  /** The version the bridge is installing. */
  to: string;
  major: boolean;
  /**
   * The record as the bridge read it BEFORE the start. On a lead that has updated before it is the
   * LAST run's record, not this one's: the new run writes its own a beat later.
   */
  run: UpdateRun | null;
  /**
   * The id of the run this confirm began, the one its record will carry. Absent on a bridge older
   * than the field, which reads as "no id to key on".
   */
  runId?: string;
}

/** `POST /api/update/rollback` — the 202 (M60 spec 01). The run is followed on the snapshot from here. */
export interface RollbackStartResponse {
  ok: true;
  /** The version this machine leaves, and the older one it goes back to. */
  from: string | null;
  to: string | null;
  /** The record as the bridge read it before the start, as on `POST /api/update`. */
  run: UpdateRun | null;
  /** The request id this device sent, which the run record carries as its run id. */
  runId: string;
  /** The same request id was seen before: this is that start's receipt, and nothing new started. */
  replay?: true;
}

export interface SnapshotResponse {
  bridge: BridgeStatus;
  /** Present only while `bridge` is `disconnected` for a cause the phone words. Absent on an older bridge. */
  muxFault?: MuxFault;
  /** Per-device authorisation for the requesting client; absent when the feature is off. */
  device?: DeviceAuth;
  agents: AgentView[];
  shellPanes: AgentView[];
  workspaces: WorkspaceView[];
  tabs: TabView[];
  /** Notification quiet-hours: the active snooze deadline (epoch ms) or null. Absent on older bridges. */
  notifications?: { snoozedUntil: number | null };
  /** The bridge's session registry (primary-first). Absent on a single-session / older bridge. */
  sessions?: SessionSummary[];
  /**
   * Every member of the crew, the lead's own entry first (CREW_PROTOCOL.md §9.2).
   *
   * **Optional-and-absent, like `update?` and unlike the always-present `sessions`** — a solo bridge
   * emits no such key at all (§11), so absent (or fewer than two entries) is the one condition under
   * which the whole host dimension renders nothing: no switcher, no chips, no extra row height.
   */
  servers?: ServerSummary[];
  /** Version / upgrade status. Absent on an older bridge that doesn't report it. */
  update?: UpdateInfo;
  /**
   * The bridge's tricks revision (M94). It rises when any trick part or the trick list changes; the phone
   * then asks `GET /api/tricks?since=<the rev it holds>` for the changes (lib/tricks/store.ts `syncTricks`).
   * Absent on a bridge with no tricks runner.
   */
  tricksRev?: number;
  /**
   * The hill's revision (M96): it moves on every change to the hill's decisions, and the phone reads
   * `GET /api/hill` when it does (lib/hill/store.ts). Absent on a bridge older than the hill, which
   * reads as no hill at all.
   */
  hillRev?: number;
  /**
   * The agent views' revision: it moves on every switch and every screen an agent draws, and the phone
   * reads `GET /api/trick-views` when it does (lib/agent-view/store.ts). Absent on a
   * bridge without agent views, which reads as none at all.
   */
  trickViewsRev?: number;
  /**
   * The Hill is switched off on this bridge (bridge/hill/switch.ts): then the snapshot carries no
   * `hillRev`, the phone shows no Hill item, and the Hill's route and Settings say it is off. Absent
   * while the Hill is on, so an install that never switched it keeps its bytes.
   */
  hillOff?: true;
  /**
   * Tricks as a whole are switched off on this bridge (bridge/tricks/feature-switch.ts, off by default):
   * Settings, Tricks draws the list read-only with one line saying so. Absent while tricks are on.
   */
  tricksOff?: true;
  /**
   * With the Hill off (M96 spec 14): the hill's revision while it holds a card of Collie's own about a
   * trick. The phone reads `GET /api/hill`, which then serves only those cards, for Settings, Tricks, the
   * Dashboard's line and the card's page. Absent with the Hill on (then `hillRev` rides) and when none is held.
   */
  trickCardsRev?: number;
  ts: number;
}

export interface PaneReadResponse {
  paneId: string;
  text: string;
  truncated: boolean;
  /** Herdr's monotonic pane revision — the prompt-select race guard checks a tapped menu against it. */
  revision: number;
  /**
   * The same rows with soft wraps undone. By default, sent (with SGR stripped) only when {@link text}
   * shows a URL the pane's column edge cut in two: `lib/links.ts` uses it to give every fragment of
   * that URL the href of the whole URL, and it is absent for every other pane. With `?logical=1`,
   * always sent on a multiplexer that implements `readLogicalText` (Herdr, Tern) with SGR styling
   * preserved; still absent when the multiplexer has no logical read.
   */
  logicalText?: string;
  /**
   * Sent only on a Load older read (`?purpose=older`) that came back without the rows above the
   * screen: one sentence that says why, in the multiplexer's words (herdr-core: the agent waits on
   * you, or the core still reads them). The mirror shows it under Load older.
   */
  olderNote?: string;
  /** Set to true by the client when the server returns 304 Not Modified. Never sent over the wire. */
  notModified?: boolean;
}

/**
 * One hunk of a unified diff, exactly as the harness that wrote the file reported it. Each line
 * already carries its own marker — `" "`, `"+"` or `"-"`. Mirrors `bridge/journal/tool-call.ts`.
 */
export interface Hunk {
  header: string;
  lines: string[];
}

/**
 * One question an agent put to the operator. Mirrors `bridge/journal/tool-call.ts`. Field names
 * follow opencode's `question` tool; Claude Code's `multiSelect` arrives here as `multiple`.
 */
export interface ToolQuestion {
  header?: string;
  question: string;
  multiple: boolean;
  options: readonly { label: string; description?: string }[];
}

/** One task of a plan, and where it stands. Other harnesses' words are mapped onto these five by the bridge. */
export type PlanStatus = "pending" | "in_progress" | "done" | "blocked" | "dropped";
export interface PlanTask {
  title: string;
  status: PlanStatus;
  note?: string;
}

/**
 * What a tool call did, in the shape the thing it did suggests. Mirrors
 * `bridge/journal/tool-call.ts`, where the reasoning for the ten kinds lives (ADR 0119).
 *
 * Every branch's FIRST field is the one a person would name the call by, so a row can be drawn from
 * `kind` plus one field. A tool outside the ten is not an error, it is `other`, which still carries
 * a name and a summary.
 */
export type ToolCall =
  | { kind: "edit"; path: string; added: number; removed: number; diff?: Hunk[]; created?: boolean }
  /** `background`: started and returned at once (`bash_background`, `monitor`). `ongoing`: it has not ended yet, though its start result is in. */
  | {
      kind: "execute";
      command: string;
      description?: string;
      exitCode?: number;
      background?: true;
      ongoing?: true;
      jobId?: string;
      /** Epoch ms. */
      startedAt?: number;
      /** Epoch ms. */
      endedAt?: number;
    }
  | { kind: "read"; path: string; range?: [number, number] }
  | { kind: "search"; query: string; where?: string; hits?: number }
  | { kind: "fetch"; url: string }
  | { kind: "delete" | "move"; path: string; to?: string }
  /**
   * `agentId` names the subagent's own log. `jobId`: the harness's name for the background job that
   * runs it (Oh My Pi), with no transcript behind it. `ongoing`: a background sub-agent that has not
   * finished, though its start result is in.
   */
  | { kind: "task"; agent?: string; summary: string; agentId?: string; jobId?: string; ongoing?: true }
  /** A task list the agent keeps rewriting (ADR 0119). On pi its updates are folded into the one card. */
  | { kind: "plan"; name: string; tasks: readonly PlanTask[] }
  /** The agent asked the operator to choose. One entry per question the call carried. `answers[i]` is the list of chosen labels for question `i`, present only once the call completed with answers. */
  | { kind: "question"; name: string; summary: string; questions: readonly ToolQuestion[]; answers?: readonly (readonly string[])[] }
  /** `quiet`: bookkeeping (memory, phase, job list) drawn as a muted line. */
  | { kind: "other"; name: string; summary: string; quiet?: true };

/**
 * One renderable piece of a transcript turn. Mirrors `bridge/transcript.ts` (wire types are
 * hand-mirrored across the two sides, as with every other response here).
 */
export type TranscriptPart =
  // `recap`: a recap the harness wrote to the person when they came back to the session (bridge/journal/types.ts).
  | { kind: "text"; text: string; truncated?: boolean; recap?: true }
  // `update`: a progress line the harness prints to the person, not reasoning (bridge/journal/types.ts).
  | { kind: "thinking"; text: string; truncated?: boolean; update?: true }
  | { kind: "image"; url: string; mimeType?: string }
  | {
      kind: "tool";
      name: string;
      summary: string;
      /**
       * The harness's own id for this call, where it has one (Claude's `tool_use_id`). Kept so a
       * later result addresses one call rather than the newest one, and so a view can key a card on
       * it.
       */
      id?: string;
      /**
       * The same call, structured. ADDITIVE and OPTIONAL: `name` and `summary` stay authoritative
       * for anything that already reads them, and an adapter not yet taught to fill this leaves it
       * absent.
       */
      call?: ToolCall;
      result?: {
        text: string;
        truncated?: boolean;
        isError?: boolean;
        imageUrl?: string;
        /**
         * The person refused the call. NOT the same as `isError`: nothing went wrong, somebody said
         * no, and a view that draws the two alike tells the reader a lie about their own session.
         */
        denied?: boolean;
      };
    };

/**
 * One turn. `user`/`assistant` are speech; the other two are not, and render set apart so they can't
 * be mistaken for it — `summary` is Claude's own compaction summary, `note` is machine-injected
 * content that still belongs on screen (a background task finishing, a local command's output).
 */
export interface TranscriptEntry {
  uuid: string;
  ts: string;
  role: "user" | "assistant" | "summary" | "note";
  parts: TranscriptPart[];
  /**
   * The agent rewound past this turn, so it is not on the session's current branch. HIDE IT.
   *
   * Only pi sets it: pi keeps every branch in one log and each row names its parent, so the reader
   * can tell. Absent on every other harness and absent when false. The reader keeps the turn rather
   * than dropping it, because a page cursor still has to resolve its uuid, so hiding is this side's
   * job (`bridge/journal/types.ts` carries the long reasoning).
   */
  abandoned?: true;
  /**
   * The text of this turn is still growing, and the program will rewrite it under the same id. Draw a cursor and
   * no time until it goes. Absent when false. Only a durable pane sets it (WIRE.md 7.15).
   */
  partial?: true;
  /** The request id of the send that made this user turn. Matches the phone's own unsent line. Durable panes only. */
  requestId?: string;
}

/** A file's state against HEAD, staged and unstaged together (ADR 0065). `?` = untracked. */
export type ChangeStatus = "M" | "A" | "D" | "R" | "?";

/** One changed file. `path` is relative to its repo's top level; an untracked folder ends in `/`. */
export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  added: number;
  removed: number;
  binary: boolean;
}

/** One repo with changes. `relPath` is its id (`.`, `..`, `sub/dir`), `name` its folder's name. */
export interface ChangedRepo {
  relPath: string;
  name: string;
  files: ChangedFile[];
}

export type ChangesUnavailableReason = "no-pane" | "no-workspace" | "no-folder" | "no-git";

/**
 * A Changes list. `root` is the workspace folder it was read from. `depthLimited`: discovery stopped
 * at the asked depth with a repo one level further down. Mirrors bridge/types.ts.
 */
export type ChangesList =
  | { available: false; reason: ChangesUnavailableReason }
  | {
      available: true;
      root: string;
      repos: ChangedRepo[];
      truncated: boolean;
      depthLimited?: boolean;
      /** Repos with nothing uncommitted and a commit to show. Absent when none, or from an older bridge. */
      clean?: CleanRepo[];
    };

/** A repo with no uncommitted changes and a HEAD commit: what "Show last commit" is offered for. */
export interface CleanRepo {
  relPath: string;
  name: string;
}

/** The commit a commit view shows: the repo's HEAD at the time of the read. Mirrors bridge/types.ts. */
export interface CommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  /** Author time, Unix seconds. */
  time: number;
}

/** The last commit of one repo (ADR 0065, the commit view). Mirrors bridge/types.ts. */
export type ChangeCommit =
  | { available: false; reason: ChangesUnavailableReason | "unknown-repo" | "no-commit" }
  | { available: true; repo: string; name: string; commit: CommitInfo; files: ChangedFile[]; truncated: boolean };

/** One file's diff as raw unified text. Mirrors bridge/types.ts. */
export type ChangeDiff =
  | { available: false; reason: ChangesUnavailableReason | "unknown-repo" | "unknown-path" }
  | {
      available: true;
      repo: string;
      path: string;
      oldPath?: string;
      status: ChangeStatus;
      binary: boolean;
      directory: boolean;
      truncated: boolean;
      diff: string;
    };

/** One file of the last commit. `hash` names the commit it was read from. Mirrors bridge/types.ts. */
export type ChangeCommitDiff =
  | { available: false; reason: ChangesUnavailableReason | "unknown-repo" | "unknown-path" | "no-commit" }
  | (Extract<ChangeDiff, { available: true }> & { hash: string });

/** Which workspace a Changes answer covers. Present whenever the bridge found the workspace. */
export interface ChangesWorkspace {
  workspaceId?: string;
  workspaceLabel?: string;
}

/**
 * GET /api/pane/:id/changes — the list for the pane's workspace. `paneRepo` is the listed repo that
 * holds the pane's folder. Mirrors bridge/types.ts.
 */
export type PaneChangesResponse = { paneId: string; paneRepo?: string } & ChangesWorkspace & ChangesList;
/** GET /api/pane/:id/changes?repo=&path= — one file's diff. Mirrors bridge/types.ts. */
export type PaneChangeDiffResponse = { paneId: string } & ChangesWorkspace & ChangeDiff;
/** GET /api/workspace/:id/changes — the same list, asked by workspace. */
export type WorkspaceChangesResponse = { workspaceId: string; workspaceLabel?: string } & ChangesList;
/** GET /api/workspace/:id/changes?repo=&path= — the same diff, asked by workspace. */
export type WorkspaceChangeDiffResponse = { workspaceId: string; workspaceLabel?: string } & ChangeDiff;

/** Either Changes list, as the view reads it. Only the pane form carries `paneRepo`. */
export type ChangesResponse = ChangesWorkspace & { paneRepo?: string } & ChangesList;
/** Either diff, as the view reads it. */
export type ChangeDiffResponse = ChangesWorkspace & ChangeDiff;
/** GET …/changes?view=commit&repo= — the repo's last commit, asked by pane or by workspace. */
export type ChangeCommitResponse = ChangesWorkspace & ChangeCommit;
/** GET …/changes?view=commit&repo=&path= — one file of that commit. */
export type ChangeCommitDiffResponse = ChangesWorkspace & ChangeCommitDiff;

/** What one row of a folder listing is. `link` is any symlink: listed, never followed (ADR 0083). */
export type FileEntryKind = "dir" | "file" | "link";

/**
 * One row of a folder listing. `size` is in bytes and present for files only. `ignored` is `true`
 * when git ignores the entry; absent means not ignored or not known, and a member that predates the
 * field never sends it. Mirrors bridge/types.ts.
 */
export interface FileEntry {
  name: string;
  kind: FileEntryKind;
  size?: number;
  ignored?: true;
}

/**
 * One folder of the Changes root, not recursive (ADR 0083). `dir` and every path below use `/`, never
 * start with `/`, and `""` is the root. `truncated`: the folder held more entries than the cap.
 */
export type FilesListing =
  | { available: false; reason: ChangesUnavailableReason }
  | { available: true; root: string; dir: string; entries: FileEntry[]; truncated: boolean };

/**
 * One text file under the Changes root. `text` is `""` when `binary`; it is cut at the cap with
 * `truncated: true`, and `size` is the whole file's bytes either way.
 */
export type FileRead =
  | { available: false; reason: ChangesUnavailableReason }
  | {
      available: true;
      root: string;
      path: string;
      size: number;
      /** The file's modification time, epoch ms. With `size` it is the version a held picture is keyed on (ADR 0090). Absent from an older bridge. */
      mtimeMs?: number;
      binary: boolean;
      truncated: boolean;
      text: string;
    };

/**
 * GET …/files and GET …/files?dir= — a folder, asked by pane or by workspace. A pane's listing also says where
 * the pane's own folder sits under `root` (`cwdDir`, ADR 0203): `/`-separated, `""` at the root, `null` outside
 * it, absent from an older bridge and on a workspace's listing.
 */
export type FilesListResponse = ChangesWorkspace & FilesListing & { cwdDir?: string | null };

/** A pane's `mention` (ADR 0203): the harness's own form of a file reference. Mirrors bridge/types.ts. */
export interface PaneMention {
  /** The sign before the path, such as `@`, or `""` where the harness reads a plain path (ADR 0208). */
  lead: string;
  /** `double`: a path with white space is written `lead"path"`. `null`: such a name is not offered. */
  quote: "double" | null;
}
/** GET …/files?path= — one file, asked by pane or by workspace. */
export type FileReadResponse = ChangesWorkspace & FileRead;

/**
 * GET /api/pane/:id/history — real conversation history, read from the agent's own session log.
 *
 * This is NOT terminal scrollback and can't be: a Claude pane runs on the terminal's alternate
 * screen, which keeps no scrollback ring, so Herdr only ever holds the visible viewport. `available:
 * false` is an ordinary answer (a shell pane, a harness with no session log, or the feature off) —
 * the UI hides the History affordance rather than showing an error.
 */
export type PaneHistoryResponse =
  | { paneId: string; available: false; reason: "disabled" | "no-session" | "no-log" }
  | {
      paneId: string;
      available: true;
      /** Oldest-first, ready to render top-down. */
      entries: TranscriptEntry[];
      /** Older turns exist before `entries[0]` — page with `?before=<its uuid>`. */
      hasMore: boolean;
      total: number;
      fileTruncated: boolean;
    };

/**
 * One conversation of a durable program's own list (GET /api/durable/conversations). Mirrors
 * `DurableConversationRow` in bridge/durable. `paneId` is set on an open conversation that is in the
 * live layout: the pane that shows it.
 */
export interface DurableConversationRow {
  id: string;
  title: string;
  subtitle?: string;
  workspaceId?: string;
  tabId?: string;
  startedAt: string;
  endedAt?: string;
  state: "open" | "closed";
  items: number;
  paneId?: string;
}

/**
 * GET /api/durable/conversations?after=&limit=. Newest first, at most 100 a page; `next` absent is the
 * last page. `available: false` is an ordinary answer, drawn as text and never as an error.
 */
export type DurableConversationsResponse =
  | { available: true; items: DurableConversationRow[]; next?: string }
  | { available: false; reason: "unsupported" | "unreachable"; detail?: string };

/**
 * GET /api/durable/conversation/:id/items?after=&limit=. Oldest first, at most 1000 a page; `more: true`
 * means ask again with `after=next` for the NEWER items that follow.
 */
export type DurableConversationItemsResponse =
  | { available: true; id: string; entries: TranscriptEntry[]; next?: string; more: boolean }
  | { available: false; reason: "unsupported" | "unreachable" | "gone"; detail?: string };

/** POST /api/durable/conversation/:id/reopen. The pane that now shows the conversation, when the program says. */
export type ReopenConversationResponse =
  | { ok: true; paneId?: string }
  | {
      ok: false;
      error: string;
      code?: ApiErrorCode;
      detail?: ApiErrorDetail;
    };

/**
 * One turn of a live window, plus WHERE it sits. Mirrors `ChatEntry` in bridge/journal/live.ts.
 *
 * `seq` is assigned once by the bridge and never reassigned, which is what lets a client hold one
 * list and merge an answer into it by `uuid` without asking where a changed turn moved to. It starts
 * at 1,000,000, not at zero: a thread grows at both ends and a `?before=` page numbers DOWN.
 */
export interface ChatEntry extends TranscriptEntry {
  seq: number;
}

/**
 * What one live window answers (ADR 0073). Three positions, each doing one job:
 *
 *  - `gen` — WHICH NUMBERING. A different one from the one held means replace, never merge.
 *  - `rev` — WHEN. Send it back as `?after=<gen>:<rev>` and the next answer is what moved since.
 *  - `seq` — WHERE, on each entry. A turn that changed in place keeps it.
 *
 * Mirrors `ChatWindowBody` in bridge/journal/live.ts.
 */
export interface ChatWindowBody {
  page: "live";
  gen: number;
  /**
   * Which session, as an opaque tag. Another one than the tag held means the pane's agent started a
   * new session (pi's `/new`): drop what is held for the pane, older pages included (#526). Absent
   * from a bridge one release behind, which leaves `gen` as the only rule.
   */
  session?: string;
  rev: number;
  /** The newest `seq` the window holds. Below `oldest` when the window is empty. */
  head: number;
  /** The oldest `seq` the LIVE window holds. Older turns come off disk, through `?before=`. */
  oldest: number;
  /** Turns exist before `oldest`. What drives "load older". */
  hasOlder: boolean;
  /** Added and changed turns together, oldest first, keyed by `uuid` and positioned by `seq`. */
  upserts: ChatEntry[];
  /**
   * What the operator typed that the agent has not started on yet, oldest first. STATE, not turns:
   * the WHOLE list arrives every answer, and a client replaces rather than merges it. Empty for every
   * harness but Claude Code, which is the only one that records a queue.
   *
   * Optional here and required on the bridge, on purpose: a member one release behind answers a body
   * without it, and that reads as "nothing waiting" rather than as a broken answer (ADR 0073 point 7,
   * the route is additive-optional over a crew link).
   */
  queued?: string[];
  /**
   * The pane's queued sends as Collie's receipts know them, oldest first (ADR 0122): STATE like
   * {@link queued}, whole on every answer. Never repeated in {@link queued}, which stays the journal's.
   * Absent when there is none and from a bridge one release behind. Mirrors `ChatWindowBody` in
   * bridge/journal/live.ts.
   */
  queuedSends?: QueuedSendRow[];
  /**
   * The keys that deliver {@link queued} now, in the neutral key spelling, declared by the bridge
   * for this session's harness. Absent for every harness that has no such key and from a bridge one
   * release behind, and both read as "no Send now button". Mirrors `ChatWindowBody` in
   * bridge/journal/live.ts.
   */
  sendQueuedNow?: string[];
  /**
   * The keys that take {@link queued} back into the agent's input box, declared by the bridge for this
   * session's harness. The phone reads it only as "Edit may show"; it never sends these keys, the
   * bridge's take-back route does (`POST /api/pane/:id/dequeue`). Absent for every harness with no such
   * key and from an older bridge. Mirrors `ChatWindowBody` in bridge/journal/live.ts.
   */
  dequeueQueued?: string[];
  /**
   * The operator's newest prompt the live window holds, even when the first page left it out. STATE
   * like {@link queued}: whole on every answer, replaced rather than merged. Absent when the window
   * holds no prompt and from a bridge one release behind, and both read as "not known". Mirrors
   * `ChatWindowBody` in bridge/journal/live.ts.
   */
  lastPrompt?: ChatPrompt;
}

/**
 * One queued card as Collie's receipts know it (ADR 0122): its request id, whether it waits in the
 * harness (`queued`), Stop gave it back to the input box (`returned`, a run of texts given back
 * together is one card), or Collie cannot tell where it went (`unconfirmed`), and its text, masked when
 * the bridge masks. Mirrors `QueuedSendWire` in bridge/journal/receipt-queue.ts.
 */
export interface QueuedSendRow {
  requestId: string;
  state: "queued" | "returned" | "unconfirmed";
  text: string;
  /**
   * On a returned card only: the text is the bridge's own, whole and unmasked, so Edit may take it into the
   * composer (ADR 0122, the 2026-11-22 addendum). Absent from an older bridge, and from a masked or kept-line text.
   */
  whole?: true;
}

/** The operator's newest prompt, capped by the bridge. Mirrors `ChatPrompt` in bridge/journal/live.ts. */
export interface ChatPrompt {
  uuid: string;
  ts: string;
  text: string;
  truncated?: boolean;
}

/**
 * A `?before=` page: older turns off disk, numbered into the same `gen` the live window uses. It
 * cannot say where the live tail got to, so it does not pretend to — no `rev`, no `head`, no
 * `oldest`. Mirrors `ChatOlderBody` in bridge/journal/live.ts.
 */
export interface ChatOlderBody {
  page: "older";
  gen: number;
  /** The session the page was read from, as {@link ChatWindowBody.session} names it. */
  session?: string;
  upserts: ChatEntry[];
  /** Turns exist before `upserts[0]` too. */
  hasOlder: boolean;
}

/** Either answer, discriminated by `page`. Mirrors `ChatBody` in bridge/journal/live.ts. */
export type ChatBody = ChatWindowBody | ChatOlderBody;

/** `?after=<gen>:<rev>` — the revision the client holds, in the numbering it holds it in. */
export interface ChatAfter {
  gen: number;
  rev: number;
}

/** `?before=<seq>:<uuid>` — the oldest turn the client holds, by both of its names. */
export interface ChatBefore {
  seq: number;
  uuid: string;
}

/**
 * GET /api/pane/:id/chat — what moved in this pane's session since the cursor sent (ADR 0073).
 *
 * `available: false` is an ordinary answer for a pane with nothing to show: a shell, an agent that
 * named no session, a log that cannot be read. **A 404 is a different fact and must never be drawn
 * like one:** the route is additive-optional over the crew link, so a member one release behind has
 * no route at all, and the honest reading there is "update this machine". Mirrors bridge/types.ts.
 */
export type PaneChatResponse =
  | {
      paneId: string;
      available: false;
      reason: "disabled" | "no-session" | "no-log";
      /**
       * Why a `no-session` answer has no session, when the bridge knows a reason the person can act
       * on (bridge/types.ts). `shared-folder`: another pane runs the same harness in this folder and
       * this pane's command line names no session (#508). Absent from an older bridge.
       */
      detail?: "shared-folder";
    }
  | ({ paneId: string; available: true } & ChatBody);

/** GET /api/pane/:id/subagent/:agentId — one Claude subagent's own JSONL transcript. */
export type PaneSubagentResponse =
  | { paneId: string; agentId: string; available: false }
  | {
      paneId: string;
      agentId: string;
      available: true;
      entries: TranscriptEntry[];
      fileTruncated: boolean;
    };

/**
 * `error` is the bridge's English sentence and stays what a client displays when it has nothing
 * better; `code` + `detail` are the machine half, which `lib/api-error-message.ts` turns into the
 * operator's language. `code` was once only ever `"prompt_changed"` — it now names any catalogued
 * refusal, so a client must fall back on a code it doesn't recognise rather than treat it as a bug.
 * Mirrors ActionResponse in bridge/types.ts.
 */
export type ActionResponse =
  | { ok: true }
  | {
      ok: false;
      error: string;
      textDelivered?: boolean;
      code?: ApiErrorCode;
      detail?: ApiErrorDetail;
      /** On a 409 `prompt_changed` only: the bridge's reason code for the refusal. */
      reason?: string;
    };

/** What `POST /api/pane/:id/seen` answers (ADR 0201): the state the pane has now, and whether this call changed it. */
export interface SeenAnswer {
  ok: true;
  seen: boolean;
  changed: boolean;
  requestId?: string;
}

/** The seen route's answer, or its coded refusal (`seen.bad_body`, `seen.not_found`, `seen.not_agent`, `seen.not_settled`). */
export type SeenResult = SeenAnswer | Extract<ActionResponse, { ok: false }>;

/** The four levels of `POST /api/order` (ADR 0202). */
export type OrderLevel = "group" | "space" | "tab" | "pane";

/** What `POST /api/order` answers: the receipt of one move, `order` the parent's ids in their new order. */
export interface OrderAnswer {
  ok: true;
  receipt: { requestId: string; outcome: "moved" | "unchanged"; via: "mux" | "collie"; order: string[] };
}

/** The order route's answer, or its coded refusal (`order.bad_body`, `order.unknown_row`, `order.mux_failed`, ...). */
export type OrderResult = OrderAnswer | Extract<ActionResponse, { ok: false }>;

/**
 * What `POST /api/pane/:id/parent` answers (ADR 0205): `outcome` is `set`, `cleared` or `unchanged`; `stored` what
 * the bridge keeps for the pane now (`under` a parent, `root`, or `none`: the claims decide); `relation` the row's
 * resolved parent and source on its own machine right after the write (never the role), absent for a root. Mirrors bridge/pane-parent-route.ts.
 */
export interface ParentAnswer {
  ok: true;
  receipt: { requestId: string; outcome: "set" | "cleared" | "unchanged"; stored: "under" | "root" | "none"; relation?: Pick<PaneRelation, "parent" | "source"> };
}

/**
 * The parent route's refusal: a `relation.*` code and the bridge's English sentence. The family is not in
 * `ApiErrorCode` yet (bridge/error-codes.ts `RELATION_REFUSALS`), so `describeApiError` shows `error` as it is.
 */
export interface ParentRefusal {
  ok: false;
  code: RelationRefusalCode;
  error: string;
}

/** The `relation.*` codes of the parent route (ADR 0205). Mirrors `RELATION_REFUSALS` in bridge/error-codes.ts. */
export type RelationRefusalCode =
  | "relation.bad_body"
  | "relation.unknown_row"
  | "relation.unknown_parent"
  | "relation.self"
  | "relation.cycle"
  | "relation.recorded"
  | "relation.other_space"
  | "relation.id_reused"
  | "relation.unavailable"
  | "relation.member_too_old";

/** The parent route's answer, or its refusal. */
export type ParentResult = ParentAnswer | ParentRefusal;

export type UploadResponse =
  | { ok: true; path: string }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

/** A freshly-created shell pane — enough to navigate into before the next poll lands. */
export interface CreatedPane {
  paneId: string;
  workspaceId: string;
  workspaceLabel: string;
  tabId: string;
  cwd: string;
}

/** Result of creating a new tab/space — on success `pane` is the fresh shell to navigate into. */
export type CreateResponse =
  // `replayed`: the answer to a launch whose request id the bridge already held (ADR 0091). The pane
  // is the one the first request made; nothing new was started. `noPrompts`: the answer to a fresh
  // one-off `run` says whether its line carries a flag known to skip permission prompts (ADR 0095).
  | { ok: true; pane: CreatedPane; replayed?: true; noPrompts?: boolean }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

/**
 * Which role the bridge plays in a crew (CREW_PROTOCOL.md §3). Mirrors CrewMode in bridge/types.ts.
 * `solo` is a lead with zero peers — today's Collie, exactly.
 */
export type CrewMode = "solo" | "lead" | "peer";

/**
 * One operator-declared palette row (a `[[commands]]` table in their `commands.toml`). Mirrors
 * OperatorCommand in
 * bridge/types.ts. Resolved against the shipped catalog by `commandsFor()`, which hands a pane
 * these rows instead of the catalog when any of them address it — see agent-commands.ts for why a
 * plugin- or user-registered command can only arrive this way.
 */
export interface OperatorCommand {
  /** Herdr agent name this applies to, lowercased. Omitted = every agent. */
  agent?: string;
  command: string;
  description: string;
  takesArg: boolean;
  argHint: string;
  /** The operator marking their own row dangerous. Optional so an older bridge stays readable. */
  confirm?: boolean;
  /**
   * The operator putting this row on the harness bar above the key rail. Resolved by `barFor()` in
   * lib/harness-bar.ts, which replaces-or-falls-back over the `bar = true` rows ALONE — so a bar row
   * never blanks the Agent palette for that pane (ADR 0043). Optional, like `confirm`, so an older
   * bridge stays readable.
   */
  bar?: boolean;
  /** The bar button's text, already shortened to 12 characters. Absent = the command without its slash. */
  barLabel?: string;
}

/**
 * One operator-declared Keys-tray preset (a `[[keys]]` table in their `keys.toml`). Mirrors
 * OperatorKeyRow in bridge/types.ts. Resolved against the shipped presets by `ctrlPresetsFor()`,
 * which hands a pane these rows instead of the shipped ones when any of them address it. Only the
 * tray's preset CATALOG is configurable — its keyboard is fixed.
 */
export interface OperatorKeyRow {
  /** Herdr agent name this applies to, lowercased. Omitted = every agent. */
  agent?: string;
  /** The button's text, and its identity within one scope. */
  label: string;
  /** Chords in Herdr's `pane.send_keys` spelling; more than one is sent as ONE ordered batch. */
  keys: string[];
  /** The operator putting their own row behind the tray's two-tap confirm. */
  danger?: boolean;
}

/**
 * Every capability a multiplexer adapter may declare. Mirrors `MUX_CAPABILITIES` in
 * bridge/mux/capabilities.ts, which is where each one's meaning and its backing route are written
 * down — the two trees do not share a module, so this list is a copy the way `STATUS_RANK` is.
 *
 * A name here is only ever used to ASK. Nothing in `web/src` may key off which multiplexer answered
 * (scripts/check-mux-names.sh), and that is the difference this list exists to keep.
 */
export const MUX_CAPABILITIES = [
  "paneGrid",
  "gridScrollback",
  "agentDetection",
  "agentSessionRef",
  "typeText",
  "sendKeys",
  "renamePane",
  "closePane",
  "setFocus",
  "createTab",
  "renameTab",
  "closeTab",
  "createSpace",
  "createWorktree",
  "pushTopologyEvents",
  "pushPaneEvents",
  // A durable program's own controls, declared from its `caps` (bridge/mux/capabilities.ts). Unlike
  // every capability above, an unanswered one reads ABSENT here: see `muxDeclared`.
  "sendTurn",
  "steerTurn",
  "abortTurn",
  "starters",
  "renameSpace",
  "programActions",
  // The program serves its own conversation list and the items of one (`/api/durable/conversations`),
  // and takes a reopen of a closed one. Both are read through `muxDeclared`, so they fail closed.
  "programHistory",
  "reopenConversation",
  // A start as a new pane beside a pane (M110): the bridge's `POST /api/launch` with `place.kind: "pane"`.
  // No control of the app reads it yet; a program reads it per machine. Read through `muxDeclared`, so an
  // older bridge that never names it counts as "no".
  "splitPane",
] as const;

export type MuxCapability = (typeof MUX_CAPABILITIES)[number];

/**
 * What the bridge says about the multiplexer underneath (`/api/config`). Mirrors `MuxConfig` in
 * bridge/types.ts.
 *
 * `name` is for display and support — the subject of a sentence, never a branch. Read the
 * capabilities through lib/mux-capability.ts rather than reaching in here: that module owns the one
 * rule that an unanswered capability counts as PRESENT.
 */
export interface MuxConfig {
  name: string;
  /** Total over {@link MUX_CAPABILITIES} on any bridge that knows the capability. */
  capabilities: Partial<Record<MuxCapability, boolean>>;
  /** Neutral key spellings this multiplexer refuses. */
  unsupportedKeys: string[];
  /**
   * How many spaces this multiplexer can hold — not how many exist right now.
   *
   * `"one"` drops the space strip and makes the tab strip the top level. ABSENT (an older bridge, a
   * cached page) reads as `"many"`; the rule and its reasoning live in lib/mux-capability.ts beside
   * every other "what is true of the multiplexer" answer.
   */
  spaces?: "one" | "many";
  /** The adapter's own words for the capabilities it lacks — the text an explanation renders. */
  notes: Partial<Record<MuxCapability, string>>;
  /**
   * Where the bridge serves this multiplexer's mark, for an `<img src>`. Absent on a bridge whose
   * adapter has no mark (and on every bridge older than the field), and absent means NO IMAGE — the
   * header renders its text alone rather than standing something in.
   *
   * The path arrives as DATA and is never spelled here: a mark chosen in the frontend would be a
   * lookup keyed by the multiplexer's name, which is the one thing this app must not do
   * (lib/mux-capability.ts, scripts/check-mux-names.sh).
   */
  logoUrl?: string;
  /**
   * How soon this bridge sees a topology change nobody announced. Mirrors `MuxTopologyLatency` in
   * bridge/mux/capabilities.ts.
   *
   * **Absent on any bridge older than the field, and absent reads as `push`** — the same fail-open
   * direction the capabilities take (lib/mux-capability.ts). Read it through `muxTopologyLatency()`
   * rather than here, so that rule lives in exactly one place.
   */
  topologyLatency?: MuxTopologyLatency;
  /**
   * Which pane signals this multiplexer reports. Mirrors `MuxConfig.paneSignals` in bridge/types.ts.
   * ABSENT (an older bridge) reads as none: a signal's setting shows only where its kind is listed.
   */
  paneSignals?: PaneSignalKind[];
}

/**
 * How soon Collie sees a change made in the operator's own terminal — declared by the bridge, never
 * measured here (ADR 0031).
 *
 * `push` means the multiplexer announces it, so there is nothing to say and the UI says nothing.
 * `bounded` means the bridge censuses and `ms` is the longest a change can sit unseen — which is
 * what makes "synced Ns ago" honest information rather than decoration.
 */
export type MuxTopologyLatency =
  | { kind: "push" }
  | { kind: "bounded"; ms: number };

/**
 * One operator-declared Quick-dock group (a `[[replies]]` table in their `quick-replies.toml`).
 * Mirrors OperatorQuickReplyRow in bridge/types.ts. Resolved against the shipped groups by
 * `quickRepliesFor()`, which hands a pane these rows instead of the shipped ones when any of them
 * address it.
 */
export interface OperatorQuickReplyRow {
  /** Herdr agent name this applies to, lowercased. Omitted = every agent. */
  agent?: string;
  /** The group's heading, and its identity within one scope. */
  title: string;
  /** The literal strings sent — each is typed into the pane and submitted verbatim. */
  items: string[];
}

/**
 * One operator-declared UI typeface (a `[[font]]` row in their `theme.toml`). Mirrors
 * `OperatorFontRow` in bridge/types.ts.
 *
 * These ADD to the shipped faces rather than replacing them, which is where `theme.toml` parts
 * company with the ADR 0018 trio — a font cannot fire an action, so it shadows nothing (ADR 0033).
 *
 * NO URL CROSSES THE WIRE, only the basename: `lib/operator-fonts.ts` builds `/api/fonts/<name>`
 * itself, and re-validates every field here before any of it reaches a stylesheet.
 */
export interface OperatorFontRow {
  /** Display name AND the CSS family name. */
  family: string;
  /** The file's bare name, which is also the row's identity and the tail of its URL. */
  basename: string;
  /** `font-weight` for the `@font-face`, e.g. `400` or `400 700`. Absent = the browser's default. */
  weight?: string;
}

/**
 * One operator-declared launcher row (`launchers.toml`). Mirrors Launcher in
 * bridge/types.ts. A tap creates a throwaway Space and types this shell line verbatim
 * into its fresh shell — herdr deletes a Space when its last pane closes, so quit → gone
 * with nothing to clean up. The label is what the dashboard button shows; when the
 * operator omits it the bridge defaults it to the command's first token.
 */
export interface Launcher {
  /** The shell line typed into the new Space's shell, verbatim. Also the allowlist key /api/launch matches. */
  command: string;
  /** Button label. Defaults to the command's first whitespace-separated token. */
  label: string;
  /**
   * Absolute directory the new Space (or tab) opens in. Absent means "here": from the dashboard,
   * the bridge's home dir; from a pane, that pane's own cwd. Present, it is pinned and shown
   * shortened under home (`shortenHome`) wherever the row's folder is displayed.
   */
  cwd?: string;
  /** `launchers.toml` or a phone (ADR 0094). Absent from an older bridge: read as the operator's. */
  source?: "operator" | "added";
  /** An added row's id, for rename and remove. */
  id?: string;
  /** `agent` when a harness reads the row; absent or `command` for a plain line. */
  kind?: "agent" | "command";
  /** The harness that reads an agent row. */
  harness?: string;
  /** The line skips permission prompts: badge it, and confirm once per device before it starts. */
  noPrompts?: boolean;
  /** Added rows: the pairing label of the device that added it, when, and how. */
  addedBy?: string;
  addedAt?: number;
  addedAs?: "recipe" | "text";
}

/** One option chip of a recipe. Mirrors `RecipeOptionWire` in bridge/types.ts. */
export interface RecipeOption {
  id: string;
  /** The chip's words: the CLI's own vocabulary, never translated. */
  label: string;
  /** What the option appends to the line, for a preview; the bridge builds the real line. */
  args: string;
  /** Options sharing a group exclude each other. */
  group?: string;
  /** The option makes the agent act without asking. */
  noPrompts?: true;
}

/** One harness's recipe. Mirrors `RecipeWire` in bridge/types.ts. */
export interface Recipe {
  harness: string;
  label: string;
  binary: string;
  options: RecipeOption[];
}

/** What "Add your own" needs about one machine. Mirrors `LaunchersAdding` in bridge/types.ts. */
export interface LaunchersAdding {
  /** `[phone] adds` in that machine's `launchers.toml`: phone rows may be added and may start. */
  adds: boolean;
  /** `[phone] free_text`: a line typed by hand may be added and may start. Off by default. */
  freeText: boolean;
  /** `[phone] run`: a one-off line may run there, and a `recentRuns` entry may run again. On by default (ADR 0095). */
  run: boolean;
  /** The absolute path of that machine's `launchers.toml`, written or not. */
  file: string;
  count: number;
  max: number;
  recipes: Recipe[];
  /** Added rows that do not start there now. The same rows are in `items`, unavailable. */
  off: { id: string; label: string; command: string; kind: "agent" | "command"; harness?: string; reason: "adds_off" | "free_text_off" }[];
}

/** Why an item does not start on that machine now. Mirrors `LauncherItem.reason` in bridge/types.ts. */
export type LauncherItemReason = "not_found" | "adds_off" | "free_text_off" | "no_folder";

/**
 * One thing the New page may start on ONE machine, with its availability there (ADR 0094). Mirrors
 * `LauncherItem` in bridge/types.ts. An unavailable item is a disabled option with its reason; the
 * reasons a whole machine has (not taking writes, an older Collie) are the phone's own to add.
 */
export interface LauncherItem {
  /** `harness:<id>`, `row:<command>` or `shell`. Stable per machine. */
  key: string;
  /** What `startLaunch` sends for it. */
  start: { harness: string } | { command: string } | { shell: true } | { starter: string };
  group: "agents" | "commands";
  label: string;
  harness?: string;
  command?: string;
  cwd?: string;
  /** `program`: a starter the durable program offers (ADR 0102). */
  source: "builtin" | "operator" | "added" | "program";
  noPrompts: boolean;
  /** False on a starter: it takes no text, so the page shows no prompt field for it. Absent on every other item. */
  takesPrompt?: false;
  /** Whether it may start on a new branch: agents and the shell, never a command row. */
  branch: boolean;
  available: boolean;
  reason?: LauncherItemReason;
  /**
   * `lead`: one of the lead's rows, offered for this machine (ADR 0127). Mirrors `LauncherItem.from`
   * in bridge/types.ts: set only in a lead's answer for another host, absent on a machine's own items.
   */
  from?: "lead";
  id?: string;
  addedBy?: string;
  addedAt?: number;
  addedAs?: "recipe" | "text";
}

/** POST /api/launchers/added and /rename. Mirrors `AddedLauncherResponse` in bridge/types.ts. */
export type AddedLauncherResponse =
  | { ok: true; row: Launcher; replayed?: true }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

/**
 * GET /api/launchers — the rows for ONE host (a crew has one file per member), read live off its
 * `launchers.toml`. `home` is that host's own home dir, for shortening a pinned `cwd` without the
 * client knowing which machine answered (a peer's home is not this browser's, and is not even
 * necessarily the same string as the lead's).
 */
export interface LaunchersResponse {
  launchers: Launcher[];
  home: string;
  /**
   * The agents this host starts by id, and whether each binary is on its login PATH (ADR 0091).
   * Mirrors `harnesses` in bridge/types.ts. ABSENT from a bridge older than 1.19.0, which starts
   * none by id: the New page then offers no agents for that machine and says why.
   */
  harnesses?: HarnessInfo[];
  /** "Add your own" for that machine (ADR 0094). Absent from a bridge older than 1.19.0: offer no add. */
  adding?: LaunchersAdding;
  /** Every agent, row and the shell, each with its availability there (ADR 0094). Absent from an older bridge. */
  items?: LauncherItem[];
  /**
   * The one-off lines run on that machine, newest first, at most twelve (ADR 0095). Mirrors
   * `recentRuns` in bridge/types.ts. Listed while `[phone] run` is off too, each then unavailable.
   * Absent from an older bridge: offer no history.
   */
  recentRuns?: RecentRun[];
}

/** One line in a machine's one-off command history. Mirrors `RecentRunWire` in bridge/types.ts. */
export interface RecentRun {
  /** The line, exactly as it ran. Running it again is `startRun(line, …)`. */
  line: string;
  /** The folder it last ran in, absolute, or `null` for home. */
  cwd: string | null;
  /** Epoch ms of the last run. */
  at: number;
  /** The line skips permission prompts: badge it, and confirm once per device before it runs. */
  noPrompts: boolean;
  available: boolean;
  /** `run_off`: the operator turned one-off runs off on that machine. */
  reason?: "run_off";
}

/**
 * POST /api/launch/check: what a typed one-off line would be, before it runs (ADR 0095, amendment).
 * A read. `problem` is the character rule's refusal (and then `noPrompts` is false). Mirrors
 * `LaunchCheckResponse` in bridge/types.ts.
 */
export interface LaunchCheckResponse {
  ok: true;
  /** The line carries a flag known to skip permission prompts: confirm once per device before it runs. */
  noPrompts: boolean;
  problem?: "empty" | "too_long" | "forbidden_character";
}

/** POST /api/launch/recent/remove and /clear. Mirrors `RecentRunsResponse` in bridge/types.ts. */
export type RecentRunsResponse =
  | { ok: true; removed: number }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

// ── SENT (M61): the record of shell lines a person sent through Collie ───────────────────────────
// The wire contract of GET /api/sent, POST /api/sent/remove and POST /api/sent/clear. Held in memory
// only: nothing here is stored on the phone.

/** Where the bridge reads from: this machine, or (on a crew lead) this machine and every member. */
export type SentScope = "here" | "all";

/** One distinct line on one machine. Repeats are merged by the bridge into `count`. */
export interface SentEntry {
  /** Stable per line on its machine (the first 16 hex characters of the line's sha256). */
  id: string;
  line: string;
  /** Absolute folder, or `null` for home. */
  cwd: string | null;
  /** Epoch ms of the newest record. */
  at: number;
  /** Entry kinds, never harness names. */
  kind: "shell" | "run";
  count: number;
  /** The machine id the crew already uses. */
  host: string;
}

/** One machine the bridge asked, and whether it answered. */
export interface SentMachine {
  host: string;
  label: string;
  ok: boolean;
  /** That machine records nothing (`COLLIE_SENT=off`). */
  off?: boolean;
  reason?: "old_version" | "unreachable" | "timeout";
}

/** GET /api/sent. `entries` is newest first. */
export interface SentAnswer {
  entries: SentEntry[];
  /** A later page exists on at least one machine. */
  more: boolean;
  /** This bridge records nothing. */
  off: boolean;
  machines: SentMachine[];
}

/** POST /api/sent/remove and /clear. Idempotent: a missing id still answers ok. */
export type SentWriteResponse =
  | { ok: true }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

/** One agent a host can start by id. Mirrors `HarnessInfo` in bridge/types.ts. */
export interface HarnessInfo {
  /** The id `POST /api/launch` takes as `harness`, and the brand key `AgentIcon` draws. */
  id: string;
  /** What the page calls it. */
  label: string;
  /** Whether the binary was found on that host's login PATH. */
  found: boolean;
}

/**
 * GET /api/folders, and the answer to POST /api/folders/star — ONE host's folder list for the
 * New page (#289), read off that machine's own `folders.json`. `recent` is newest first (at
 * most eight, only folders a space was created in), `favourites` in starred order (at most twelve),
 * and the two never overlap. `home` is that host's home dir, never an entry, for shortening a folder
 * to `~/…` without the client knowing which machine answered. A host on an older version answers
 * 404, which the page reads as "no list" and never as an error.
 */
export interface FoldersResponse {
  recent: string[];
  favourites: string[];
  home: string;
}

/** One sub-folder in a browse answer: its name only, and whether it holds a `.git` entry (#467). */
export interface FolderBrowseEntry {
  name: string;
  git: boolean;
}

/**
 * GET /api/folders/browse — the New page's folder browser (#467, bridge/folder-browse.ts). `path` is
 * the nearest folder that exists at or above the asked text, spelled under home as the text was;
 * `filter` is the rest of the text after it ("" when the text named a folder); `folders` are the
 * sub-folders of `path` whose names start with `filter`, case-insensitive, sorted by name, at most
 * 200; `parent` is the folder above `path`, or `null` at home, the bound.
 */
export interface FolderBrowseResponse {
  path: string;
  parent: string | null;
  folders: FolderBrowseEntry[];
  filter: string;
  truncated: boolean;
}

/**
 * GET /api/folders/complete — the New page's folder completion while a person types (bridge/folder-browse.ts,
 * `completeFolders`). The text after the field's last `/` is the fragment, the text before it the parent;
 * `folders` are the parent's sub-folder NAMES that start with the fragment, then those that contain it,
 * case-insensitive, at most 30. Names only: no size, no time, no file, nothing about what a folder holds.
 * Every refusal, and a parent that does not exist, is this same shape with no folders.
 */
export interface FolderCompleteResponse {
  folders: string[];
  truncated: boolean;
}

export interface BridgeConfig {
  push: boolean;
  vapidPublicKey: string;
  /** The bridge's API number (M102 spec 14, lib/api-version.ts). Absent from an older bridge. */
  apiVersion?: number;
  /**
   * The suggested-prompts contract number (ADR 0200): `1` means this host's panes may carry `suggestions`.
   * Absent from an older bridge or crew member, whose panes carry none.
   */
  suggestions?: number;
  /**
   * The file-mention contract number (ADR 0203): `1` means this host's panes may carry `mention` and its pane
   * Files listing `cwdDir`. Absent from an older bridge or crew member.
   */
  mention?: number;
  /**
   * The version of the seen route (`POST /api/pane/:id/seen`, ADR 0201) this host reads; `1` is the first. Per
   * host on a `?host=<member>` answer. **Absent means an older bridge or member with no route**: the app hides
   * its "Mark seen" row from that, never from a failed tap.
   */
  paneSeen?: number;
  /**
   * The version of the order route (`POST /api/order`, ADR 0202) this host reads; `1` is the first. Per host on a
   * `?host=<member>` answer. **Absent means an older bridge or member**: the app draws no Move entry and no drag
   * for that machine's rows.
   */
  order?: number;
  /**
   * The version of the relation contract (ADR 0204) this host serves: `1` its rows carry the resolved `relation`,
   * `2` (ADR 0205) it also serves `POST /api/pane/:id/parent`, a person's choice of a pane's parent. Per host on a
   * `?host=<member>` answer. **Below 2 or absent**: the app offers no way to put a session under another one there.
   */
  paneRelation?: number;
  /** Build id of the bundle the bridge is currently serving (for stale-cache detection). */
  build?: string;
  /**
   * The bridge's crew mode. **Absent means `solo`** — a solo bridge emits no such key, so its
   * `/api/config` body stays byte-identical to the pre-federation one. Always read it as
   * `mode ?? "solo"`; never infer the mode from behaviour.
   */
  mode?: CrewMode;
  /** The operator's own palette rows. Absent when there is no `commands.toml`. */
  operatorCommands?: OperatorCommand[];
  /** The operator's own Keys-tray presets. Absent when there is no `keys.toml`. */
  operatorKeys?: OperatorKeyRow[];
  /**
   * The operator's own keyboard shortcuts, raw: action name to binding strings (`[]` is unbound).
   * Absent when there is no `shortcuts.toml` with a `[keys]` table. The app parses them itself.
   */
  operatorShortcuts?: { [name: string]: string[] };
  /** The operator's own Quick-dock groups. Absent when there is no `quick-replies.toml`. */
  operatorQuickReplies?: OperatorQuickReplyRow[];
  /** The operator's own UI typefaces. Absent when there is no `theme.toml` (ADR 0033). */
  operatorFonts?: OperatorFontRow[];
  /**
   * The multiplexer and its declared capabilities. **Absent on a bridge older than this field**, and
   * that absence is read as "everything is supported" — a mid-upgrade Herdr operator must never
   * watch controls disappear while a cached config is in flight (lib/mux-capability.ts).
   */
  mux?: MuxConfig;
  /**
   * Speech-to-text, when the operator configured a provider (ADR 0029). Mirrors `SttCapability` in
   * bridge/types.ts.
   *
   * **Absent is the feature being off**, and it is also what every bridge older than the field
   * sends — so the phone reads "no key" as "no microphone" and draws no record button at all. The
   * feature is absent, not disabled.
   */
  stt?: SttCapability;
  /**
   * The Whistle model on the host (ADR 0096). Mirrors `WhistleStatus` in bridge/types.ts. **Absent
   * is an older bridge, or a crew member's own answer**, and Settings then offers no setup tap.
   */
  whistle?: WhistleStatus;
  /**
   * What this collie accepts as an attachment. Mirrors `UploadCapability` in bridge/types.ts.
   *
   * **Absent is a bridge older than the field**, and the phone reads that as the contract that
   * shipped before it: 10 MB, images only (lib/attachments.ts owns that fallback). So a
   * mid-upgrade operator sees the old picker rather than an empty one.
   */
  upload?: UploadCapability;
  /**
   * Whether the bridge masks secret shapes before text reaches this phone (`COLLIE_REDACT`). The
   * phone only SHOWS this and never sets it: a switch on the phone would let any paired or stolen
   * phone unmask. **Absent is an older bridge** (or a member-scoped read), shown as unknown.
   */
  redact?: boolean;
}

/**
 * What `/api/config` says about attachments — the two facts the picker needs before it opens.
 * Both are the HOST's own settings, so a crew member with a different cap answers for itself.
 */
export interface UploadCapability {
  /** Largest attachment accepted, decoded, in bytes. */
  maxBytes: number;
  /** Image extensions accepted, bare and lowercase. The bridge sniffs these from the bytes. */
  imageTypes: string[];
  /** Text and PDF extensions accepted, bare and lowercase — taken from the name, then checked against the bytes (carried in `textTypes` for wire compatibility; not all entries are UTF-8 text). */
  textTypes: string[];
}

/**
 * What `/api/config` says about speech-to-text — a label and a yes/no, never the endpoint, the model
 * or the credential. The phone decides whether to draw a button, not where the audio goes.
 */
export interface SttCapability {
  /** The provider's id, e.g. `openai-compatible`. A label to show, never a branch. */
  provider: string;
  /** Whether it could serve a request right now. */
  available: boolean;
  /** Operator-facing prose when it could not. Absent when it could. */
  reason?: string;
  /**
   * What the phone must upload. Present only for the `whistle` provider (ADR 0096 Decision 4):
   * `wav-16k` is 16 kHz mono 16-bit little-endian PCM WAV, and nothing else is accepted. Absent means
   * the recording as the browser made it.
   */
  input?: "wav-16k";
  /**
   * The longest recording this provider takes, in milliseconds. Present only when it differs from
   * the phone's 5-minute default: the `whistle` provider takes 4 minutes, because a WAV is about four
   * times the size of a compressed recording and the 8 MiB upload cap stays.
   */
  maxDurationMs?: number;
}

/** Where the host's copy of the Whistle model stands (ADR 0096 Decision 2). */
export type WhistleState = "absent" | "downloading" | "ready" | "failed";

/**
 * The math pack on the host (ADR 0132), as `GET`, `POST` and `DELETE /api/math` answer it. Mirrors
 * `MathPackStatus` in bridge/math/store.ts. A status read fetches nothing; only the POST downloads.
 * `error` is one word for the line under the rows, never an upstream body.
 */
export type MathPackStatus =
  | { state: "absent"; error?: "download-failed" | "low-space" | "hash-mismatch" | "bad-pack" }
  | { state: "downloading"; received: number; total: number | null }
  | { state: "ready"; version: string; source: "store" | "build"; bytes: number | null }
  | { state: "unavailable"; reason: "dev-build" | "no-pack" };

/**
 * The host's copy of the community theme registry (M59 spec 06), as `GET` and `POST
 * /api/themes/registry` answer it. Mirrors `RegistryStatus` in bridge/themes/registry.ts. `themes`
 * is typed as raw JSON on purpose: the phone runs `readRegistryEntry` over every entry before it
 * draws one, whatever the host checked.
 */
export interface ThemeRegistryStatus {
  fetchedAt: string | null;
  ageMs: number | null;
  generated: string | null;
  themes: JsonValue[];
  dropped: number;
  fetching: boolean;
  error?: "fetch-failed" | "too-big" | "bad-registry";
  /** The address in use, only when the operator's `COLLIE_THEME_REGISTRY_URL` replaced the default. */
  address?: string;
}

/**
 * The Whistle model on the host and the host engine's switch, as `GET /api/stt/whistle` and
 * `/api/config` report them. Mirrors `WhistleStatus` in bridge/types.ts.
 */
export interface WhistleStatus {
  state: WhistleState;
  /** Exact size of the pinned model, for the button and the bar. Always present. */
  bytes: number;
  /** Present while downloading: the bytes received so far. */
  received?: number;
  /** Present only when state is "ready": the held file's sha256, lowercase hex, a hash this build accepts. */
  sha256?: string;
  /** Present only when state is "ready" and the manifest names it: the Hugging Face revision the file came from. */
  revision?: string;
  /** Present only when state is "ready" and the manifest names it: when the host fetched the file, an ISO 8601 time. */
  fetchedAt?: string;
  /** Present when state is "failed": operator-facing prose, no paths. */
  reason?: string;
  /** True when the host STT provider is `whistle`. */
  hostEngine: boolean;
  /** True when another provider is configured, so Settings cannot turn the host engine on. */
  hostTaken: boolean;
}

/**
 * Why Settings may not switch the host to one choice (ADR 0097). Mirrors `SttHostSwitchReason` in
 * bridge/types.ts, where each word is explained.
 */
export type SttHostSwitchReason =
  | "env"
  | "terminal"
  | "unreadable"
  | "not-ready";

/** Whether one choice may be made from Settings, and if not, why. */
export interface SttHostSwitch {
  ok: boolean;
  /** Absent when `ok`. */
  reason?: SttHostSwitchReason;
}

/** The two choices Settings offers for the host's speech provider. */
export type SttHostChoice = "whistle" | "off";

/**
 * What the host's speech settings name, by name only. Never a path, an argument other than one model
 * file's name, a key, or a URL's path. Mirrors `SttHostSetup` in bridge/types.ts.
 */
export interface SttHostSetup {
  /** `local-cli`: the command's basename (`whistle-stt`, `whisper-cli`). */
  command?: string;
  /** `local-cli`: a model file's name. `openai-compatible`: the model. `whistle`: the pinned version, seven characters. */
  model?: string;
  /** `openai-compatible`: the service's host, with its port when it has one (`api.groq.com`). */
  endpoint?: string;
}

/**
 * The host's speech provider, as `GET /api/stt/host` and `PUT /api/stt/host` report it (ADR 0097).
 * Mirrors `SttHostStatus` in bridge/types.ts.
 */
export interface SttHostStatus {
  /** `whistle`, `openai-compatible`, `local-cli`, or `none`. A name this app does not know, such as the `codex` an old host file may still name, is shown as is. */
  provider: string;
  available: boolean;
  /** The host's own words when it cannot serve a request. English: it comes from the host. */
  reason?: string;
  /** Where the provider is named: the host's `stt.json`, the host's environment, or nowhere. */
  configuredBy: "file" | "env" | "none";
  switchable: Record<SttHostChoice, SttHostSwitch>;
  /** The paired device that last changed the option from Settings, by its pairing label. Absent on an older host, or when it was last set elsewhere. */
  changedBy?: string;
  /** When that device changed it, an ISO 8601 time. Present exactly when `changedBy` is. */
  changedAt?: string;
  /** What the settings name: the command, the model, the service's host. Absent on an older host, or when they name nothing. */
  setup?: SttHostSetup;
}

/**
 * Notification type preferences (GET/POST /api/notifications/prefs). Which agent statuses push, set
 * bridge-wide (fans out to every device, like the snooze). Mirrors NotifyPrefs in bridge/notify-prefs.ts.
 */
export interface NotifyPrefs {
  /** Push when an agent becomes blocked (waiting on your input). Default on. */
  blocked: boolean;
  /** Push when an agent finishes its task. Default off. */
  done: boolean;
  /** Send each alert as its own notification, one per agent, instead of one summary per machine.
   *  Default off. */
  individual: boolean;
  /** Push when a new Collie version is available (a restart or upgrade is waiting). Default on. */
  updates: boolean;
  /** Push before an agent pane's prompt cache expires. Default off, and it covers EVERY pane — the
   *  panes watched one by one from their own settings sheet keep warning either way (ADR 0042). */
  cache: boolean;
  /** Push when a machine's CPU or memory stays above one of its alert rules (ADR 0084). Default on:
   *  a rule is something the operator set on purpose, so this switch only silences them all at once. */
  machines: boolean;
  /** No longer read for any decision: no ask and no card sends a notification (ADR 0179 addendum). The field stays, still
   *  parsed and written back by the bridge, so a notify-prefs file round-trips between this build and an older one. */
  decisions: boolean;
  /** A needs-you push says what the agent waits on, in its own words, masked (ADR 0186). Default on. The
   *  bridge's `push_words = false` turns the words off whatever this says. Absent from an older bridge. */
  words?: boolean;
  /** A push when a program in a pane asks for one (OSC 9 or OSC 777, ADR 0206). Default off. Offer the switch only
   *  where a session's `MuxConfig.paneSignals` lists `notification`. Absent from an older bridge: read it as off. */
  program?: boolean;
}

/**
 * GET/POST /api/notifications/cache-watch — one pane's place in the cache watch list.
 *
 * `global` is `prefs.cache`, so the sheet can say Settings already covers this pane rather than show a
 * switch that looks off while warnings are going out. `watchable` is false when the pane names no
 * harness session, carries no cache reading at all, or reads `unknown` — the switch is then disabled
 * and the reason is named. `warnSeconds` comes from the bridge so the copy quotes its number.
 */
export interface CacheWatchState {
  on: boolean;
  global: boolean;
  watchable: boolean;
  warnSeconds: number;
}

/** One row of the watched-pane list under the Settings switch. `id` is an opaque handle, never a ref. */
export interface CacheWatchListEntry {
  id: string;
  label: string;
  /** The crew member this pane lives on. Absent for a local pane, never null. */
  host?: string;
  session?: string;
  /** Absent when the entry's pane is not in the current snapshot. Such a row lists, and still removes. */
  paneId?: string;
}

/** GET /api/notifications/cache-watch/list — the whole bridge's list, not one pane's. */
export interface CacheWatchListResponse {
  entries: CacheWatchListEntry[];
}

/**
 * POST /api/notifications/clear — the pane slots the clear emptied (`paneTag` of the session's herd
 * tag and the pane id), one per pane it marked seen that has no alert left. A pane still blocked on
 * the operator is not listed: its slot keeps counting.
 */
export interface NotificationsClearResponse {
  clearedSlots: string[];
}

/** Lower sorts first — "needs you" at the top. Mirrors STATUS_RANK on the server. */
export const STATUS_RANK = {
  blocked: 0,
  working: 1,
  unknown: 2,
  idle: 3,
  done: 4,
} satisfies Record<AgentStatus, number>;

/** Translated status labels, resolved fresh on every call — a caller that renders one must also
 *  call `useLocale()` so it re-renders when the active language changes (see hooks/use-locale.ts). */
export function statusLabel(status: AgentStatus): string {
  return t(`status.label.${status}`);
}

/**
 * The same status in the PAST tense, for a herd drawn from the saved copy (M46 spec 10): a cached
 * row says what the pane was doing when the phone last heard, never what it is doing now.
 */
export function statusLabelPast(status: AgentStatus): string {
  return t(`status.past.${status}`);
}

/**
 * Where a new worktree's branch starts (ADR 0089, amended): the repo's default branch, which the
 * bridge resolves, or a named ref (the page sends the pane's own branch). Mirrors
 * `WorktreeBaseRequest` in bridge/worktree-base.ts.
 */
export type WorktreeBaseChoice = { kind: "default" } | { kind: "ref"; ref: string };

/**
 * GET /api/worktree/plan — what a branch from a folder would be, before Start (ADR 0093). Mirrors
 * `WorktreePlanResponse` in bridge/types.ts. `branchValid`, `defaultTarget` and `parentTarget` are
 * there only when the query named a branch (and a parent).
 */
export type WorktreePlanResponse =
  | {
      ok: true;
      repoRoot: string;
      defaultBranch: string | null;
      currentBranch: string | null;
      remembered?: { base: "default" | "current"; folder: "default" | "parent"; parent?: string };
      branchValid?: boolean;
      defaultTarget?: { path: string; exists: boolean; reason?: string };
      /** Where `defaultTarget` comes from: this machine's "Worktree folder" setting, or Herdr's rule. */
      defaultSource?: "setting" | "rule";
      /** The setting fails the folder rule now, so there is no `defaultTarget` and a create would refuse. */
      defaultRefusal?: { error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };
      parentTarget?:
        | { ok: true; path: string }
        | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };
    }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };

/**
 * GET /api/worktree/folder, and the answer to POST /api/worktree/folder/set: one machine's "Worktree
 * folder" setting (ADR 0093 note). Mirrors `WorktreeFolderSettingResponse` in bridge/types.ts. `dir` is
 * `null` when unset; `path` is its real path when it passes the folder rule now, `problem` the refusal
 * when it does not; `fallback` is the folder the default uses while it is unset.
 */
export interface WorktreeFolderSettingResponse {
  ok: true;
  dir: string | null;
  path?: string;
  problem?: { error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };
  fallback: string;
}

/** Where a new branch's folder goes (ADR 0093): the machine's default place, or a child of a parent folder. */
export type WorktreeFolderChoice = { kind: "default" } | { kind: "parent"; parent: string };

/**
 * POST /api/worktree — the new space, and whether the launcher was typed into it
 * (ADR 0089). Mirrors `WorktreeCreateResponse` in bridge/types.ts. A launcher that failed after the
 * create is still `ok: true`: the worktree exists, `pane` is where it is.
 */
export type WorktreeCreateResponse =
  | {
      ok: true;
      pane: CreatedPane;
      alreadyOpen: false;
      launcherStarted: boolean;
      launcherError?: string;
      replayed?: true;
    }
  | { ok: false; error: string; code?: ApiErrorCode; detail?: ApiErrorDetail };
/** A small mark next to a pane's title: a count, or a short word. Mirrors `PaneBadge` in bridge/types.ts. */
export type PaneBadge = { count: number } | { text: string };

/** The pane signal kinds a multiplexer may declare. Mirrors `PANE_SIGNAL_KINDS` in bridge/mux/pane-signals.ts. */
export type PaneSignalKind = "bell" | "notification" | "progress" | "ports" | "clipboard";

/** A program's progress report. Mirrors `PaneProgressReport` in bridge/mux/pane-signals.ts. */
export interface PaneProgressReport {
  state: "set" | "indeterminate" | "pause" | "error";
  /** 0 to 100, whole. Absent for `indeterminate`, and when the program gave no number. */
  value?: number;
}

/** One listening port. Mirrors `PanePort` in bridge/mux/pane-signals.ts. No `url`: show it with no link. */
export interface PanePort {
  port: number;
  url?: string;
}

/** That a pane holds a copy. Mirrors `PaneClipboardMark` in bridge/mux/pane-signals.ts. */
export interface PaneClipboardMark {
  /** The bridge's own opaque id; pass it to `readPaneClipboard`. */
  id: string;
  /** The copy's size in bytes. */
  bytes: number;
  /** When the bridge took it, epoch ms. It keeps a copy 10 minutes. */
  at: number;
  /** Over the bridge's cap: there is no text to fetch. */
  tooLarge?: true;
}

/** How far a working pane is: up to 12 steps, or a percent. Mirrors `PaneProgress` in bridge/types.ts. */
export type PaneProgress =
  | { kind: "steps"; steps: { label: string; state: "done" | "running" | "todo" }[] }
  | { kind: "percent"; value: number; label?: string };



/**
 * One subscription window's reading. Mirrors `UsageLimit` in bridge/usage.ts. `window` is the
 * harness's own key as an open string: `5h` and `7d` keep their meaning, `7d:<scope>` is a weekly
 * window scoped to a model (its `label` names it), a length such as `30d` is a window of another
 * length, and `spend` is a gateway spend limit. A key this build does not know is drawn by its label,
 * else by the key itself.
 */
export interface UsageLimit {
  window: string;
  /** Percent of the window used, 0 to 100. */
  used: number;
  /** When the window resets, epoch ms. */
  resetsAt?: number;
  /** The harness's own name for a scoped window (`Opus`). Absent when it has none. */
  label?: string;
}

/** A pane's usage numbers. Mirrors `PaneUsage` in bridge/usage.ts; every part absent when unreported. */
export interface PaneUsage {
  /** Percent of the context window used, 0 to 100. Only where the harness stated the window. */
  context?: number;
  /**
   * The tokens in the context (input, cache creation and cache read of the newest request). Drawn in
   * place of {@link context} when that is absent, because no window was stated (components/model-tag.tsx).
   */
  contextTokens?: number;
  limits?: UsageLimit[];
  /**
   * The session's running cost in US dollars. Claude Code reports it through the wrapped status line;
   * pi, Oh My Pi and OpenCode write it in their logs and the bridge sums it; Codex reports none.
   * **Absent, never a placeholder**: no `0` for "unknown". Drawn after the dots (components/model-tag.tsx).
   */
  cost?: number;
}
