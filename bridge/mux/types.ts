// THE MUX PORT — everything Collie needs from a multiplexer, in Collie's words.
//
// A *multiplexer* is what owns the pane. A *harness* is what runs inside it (claude, codex, pi, omp).
// Two axes, two registries, and they never key off each other — see registry.ts.
//
// WHY A PORT AND NOT A CLIENT. `bridge/types.ts` already decoupled the DOMAIN from Herdr's wire
// shapes ("These are OUR types … the rest of the app talks in these terms"), and the frontend holds
// no multiplexer vocabulary at all. What was missing is the other half: an INTERFACE the bridge
// depends on instead of a concrete class, so a second multiplexer is a module rather than a branch
// in every route. ADR 0022 records why "just point the Herdr client at it" is not that.
//
// THREE CONTRACT-OWNED THINGS LIVE HERE, because getting them wrong later is expensive:
//
//  • **The unsupported answer** ({@link MuxOutcome}) — one shape, distinguishable from a failure, so
//    a route never has to guess what a rejected call meant.
//  • **Identity** — see identity.ts. Stable across a reconnect, unique within a collie.
//  • **Subscription semantics** — see {@link MuxAdapter.watch}. The promise is the contract's; how
//    an adapter keeps it (a real stream, a poll, or a hybrid) is the adapter's.
//
// The neutral key spelling is the fourth (keys.ts), and the reason it exists is that all three
// multiplexers spell `ctrl+c` differently.
//
// WHAT IS NOT HERE, deliberately: a rendered terminal. `readGrid` returns text the multiplexer has
// ALREADY rendered, carrying colour and nothing else; Collie runs no emulator and never will
// (ADR 0008). An adapter whose multiplexer will not hand over a rendered screen declines the
// capability — it does not get a VT parser written for it.

import type { AgentSessionRef, ForegroundProcess } from "../journal/types.ts";
import type { AgentStatus, AnswerRequest, BlockedBy, Ask, AskDecided, ControlRequest, PaneAction, PaneTree } from "../types.ts";
import type { MuxCapability, MuxCapabilityDeclaration } from "./capabilities.ts";
import type { MuxIdentity } from "./identity.ts";
import type { MuxClipboardRead, MuxPortList, PaneClipboardMark, PanePort, PaneProgressReport, PaneSignal } from "./pane-signals.ts";
import type { ProgramStatus } from "./program-status.ts";

export type {
  MuxCapability,
  MuxCapabilityDeclaration,
  MuxSpaceCapacity,
  MuxTopologyLatency,
} from "./capabilities.ts";
export { declareCapabilities, MUX_CAPABILITIES, supportsCapability } from "./capabilities.ts";
export type { MuxIdentity, MuxIdentityProblem } from "./identity.ts";
export { checkIdentitySet, idsLostBetween, isValidMuxId } from "./identity.ts";
export type { MuxKey, MuxModifier, MuxNamedKey } from "./keys.ts";
export { canonicalMuxKey, formatMuxKey, isMuxKey, parseMuxKey } from "./keys.ts";

// ── The one refusal shape ─────────────────────────────────────────────────────

/**
 * Why a call did not happen, or may not have. Five reasons, and the first one is not a failure at all:
 *
 *  • `unsupported` — this multiplexer has no such thing, and never will while it is this
 *    multiplexer. The route renders an explanation, not an error (M10/06). It names the
 *    {@link MuxCapability} so the UI can reuse one wording rule instead of parsing prose.
 *  • `gone` — the pane or tab existed and does not any more. The operator's screen is stale; the
 *    remedy is to go back, not to retry.
 *  • `refused` — the multiplexer understood and said no (a key it will not send, a label it will
 *    not take). Retrying the same call gets the same answer.
 *  • `unreachable` — the multiplexer did not answer. This is the only one worth retrying, and it is
 *    what drives the connected/disconnected banner.
 *  • `unconfirmed` — a write left Collie and the multiplexer did not confirm it in time (herdr-core
 *    holds a terminal's keys behind its slow history reads and delivers them later). The call MAY
 *    STILL HAPPEN, so it is neither a failure nor worth a retry. THE RULE: a caller never sends the
 *    same write again on this answer; the next read of the pane decides what happened. A route says
 *    "not confirmed", never "failed".
 *
 * An adapter MUST return this rather than throw for anything it declared absent — that is checked by
 * conformance (M10/03), because a throw is what forces every route to guess.
 */
export type MuxRefusal =
  | { readonly reason: "unsupported"; readonly capability: MuxCapability; readonly detail: string }
  | { readonly reason: "gone"; readonly detail: string }
  | { readonly reason: "refused"; readonly detail: string }
  | { readonly reason: "unreachable"; readonly detail: string }
  | { readonly reason: "unconfirmed"; readonly detail: string };

/** A refusal, as a failed outcome. */
export type MuxRefusalOutcome = { readonly ok: false } & MuxRefusal;

/** A call's answer: a value, or one {@link MuxRefusal}. */
export type MuxOutcome<T> = { readonly ok: true; readonly value: T } | MuxRefusalOutcome;

/** A call that succeeds with nothing to say. */
export type MuxAck = MuxOutcome<void>;

/** Which page of a program's history to read (M53 spec 11): after an opaque cursor, at most `limit`. */
export interface MuxHistoryPage {
  readonly after?: string;
  readonly limit?: number;
}

/** One conversation in a program's own list (WIRE.md 7.16), cleaned. */
export interface MuxConversationRow {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly workspaceId?: string;
  readonly tabId?: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly state: "open" | "closed";
  readonly items: number;
  /** The pane that shows an open conversation, when the adapter's last listing has it. */
  readonly paneId?: string;
}

/** A reopen the program took: the pane that shows the conversation again, when the next listing has it. */
export interface MuxReopened {
  readonly paneId?: string;
}

export interface MuxConversationPage {
  readonly items: readonly MuxConversationRow[];
  readonly next?: string;
}

/**
 * One item of a conversation as the program serves it, cleaned by the adapter (WIRE.md 7.16). The shape is the
 * wire's `Item`; the durable journal reads it the way it reads a pane log row (bridge/journal/durable.ts).
 */
export interface MuxConversationItem {
  readonly id: string;
  readonly kind: string;
  readonly ts?: string;
}

export interface MuxConversationItems {
  readonly items: readonly MuxConversationItem[];
  readonly next?: string;
  readonly more: boolean;
}

/**
 * What a move answered (ADR 0202): `moved`, the multiplexer's own order changed; `keep`, this multiplexer
 * cannot move that here (it predates the verb), so the bridge keeps its own order list instead.
 */
export type MuxMoved = "moved" | "keep";

/** Success. */
export function muxOk<T>(value: T): MuxOutcome<T> {
  return { ok: true, value };
}

/** Success with nothing to return — a send, a rename, a close. */
export function muxAck(): MuxAck {
  return { ok: true, value: undefined };
}

/** "This multiplexer has no such thing." The answer a route explains rather than reports. */
export function muxUnsupported(capability: MuxCapability, detail: string): MuxRefusalOutcome {
  return { ok: false, reason: "unsupported", capability, detail };
}

/** "That pane/tab is gone." */
export function muxGone(detail: string): MuxRefusalOutcome {
  return { ok: false, reason: "gone", detail };
}

/** "Understood, and no." */
export function muxRefused(detail: string): MuxRefusalOutcome {
  return { ok: false, reason: "refused", detail };
}

/** "The multiplexer did not answer." */
export function muxUnreachable(detail: string): MuxRefusalOutcome {
  return { ok: false, reason: "unreachable", detail };
}

/** "Sent, and not confirmed in time: it may still land." Never retried; see {@link MuxRefusal}. */
export function muxUnconfirmed(detail: string): MuxRefusalOutcome {
  return { ok: false, reason: "unconfirmed", detail };
}

/**
 * Whether this outcome is the capability answer rather than a failure.
 *
 * The distinction routes actually branch on: an absent capability is a state of the world to
 * describe, a failure is something that went wrong.
 */
export function isUnsupported<T>(outcome: MuxOutcome<T>): boolean {
  return !outcome.ok && outcome.reason === "unsupported";
}

// ── What a multiplexer knows about ────────────────────────────────────────────

/**
 * One pane, as the MULTIPLEXER knows it.
 *
 * Deliberately smaller than the bridge's `AgentView`: everything Collie adds on top — when you last
 * looked at a pane, whether it is unseen, the session name read out of the pane's own text — is the
 * bridge's knowledge, not the multiplexer's. Keeping the two apart is what stops a future adapter
 * being asked to invent a field only Collie's ledger could ever fill.
 */
export interface MuxPane extends MuxIdentity {
  readonly paneId: string;
  readonly spaceId: string;
  readonly spaceLabel: string;
  /**
   * True when `spaceLabel` is a name of the space's own: one the operator or the multiplexer's own naming
   * gave it, never the id it fell back to and never a label derived from a folder. Walky talky reads it
   * (bridge/walky/space.ts): a named space joins the space of the same name on another machine, an unnamed
   * one stays on its machine. Each adapter says it; absent means `spaceLabel !== spaceId`.
   */
  readonly spaceNamed?: boolean;
  /** The space's position, as the multiplexer orders them. 1-based; 0 when it has no ordering. */
  readonly spaceNumber: number;
  readonly tabId: string;
  /** The tab's label, when it carries information. Absent for a positional default. */
  readonly tabLabel?: string;
  /**
   * True when `tabLabel` is a name the OPERATOR set, not the multiplexer's own: never a positional
   * default, and never tmux's automatic window name (which the adapter reports as the pane's folder).
   * Only such a name may name a pane (bridge/state-engine.ts, `soleTabName`). Absent otherwise.
   */
  readonly tabNamed?: true;
  /** The pane's working directory. Empty when the multiplexer does not report one. */
  readonly cwd: string;
  /**
   * **The pane the operator's own terminal is showing.** Not "the pane Collie is showing", and not a
   * pane Collie chose — it is a FACT about the multiplexer, read every snapshot.
   *
   * The phone never moves it as a side effect of navigation: a pane is focused because a human, or a
   * named tap on the `setFocus` row, put it there. Every adapter answers this on the floor, because
   * every multiplexer knows it; only *changing* it is a capability
   * ({@link MuxAdapter.setFocus}).
   *
   * Focus is per-CLIENT on every multiplexer here, so "no client attached" is a real answer and the
   * honest one is `false` on every pane. What each adapter reads it off is in MUX_CONTRACT.md
   * § Contract-owned rules, with the probe.
   */
  readonly focused: boolean;
  /** False once the pane's process has ended but its record survives. A send to it answers `gone`. */
  readonly alive: boolean;
  /**
   * Which agent runs here, lower-cased, or `"shell"` for a bare shell.
   *
   * Requires the `agentDetection` capability. An adapter without it reports every pane as a shell —
   * it does NOT guess from a process name, because a wrong agent name picks a wrong harness grammar
   * and a wrong journal adapter.
   */
  readonly agent: string;
  /** How that agent is doing. `"unknown"` is the honest answer without `agentDetection`. */
  readonly status: AgentStatus;
  /**
   * Why a `blocked` pane needs a person, when it is NOT a question: `"error"` when the program reported
   * that its turn stopped on a failure (herdr-core's OSC 7501 `state=error`: an API 5xx, an overload, a
   * stream that broke off). Such a pane asks for a look and waits on nothing: no dialog is open, Load
   * older reads, and a send goes as on an idle pane. Absent on every other pane, so a plain `blocked`
   * stays a question. The herdr-core and rex adapters set it, from the program's own report; a
   * screen-detected dialog takes it away (bridge/state-engine.ts).
   */
  readonly blockedBy?: BlockedBy;
  /**
   * **What the program said about itself**, its own OSC 7501 root record, cleaned (program-status.ts):
   * `state`, and `kind`, `msg`, `progress`, `app`, `title` when it sent them. The program's words, beside
   * Collie's verdict (`status`, `blockedBy`), never instead of it: nothing in the bridge decides a status,
   * an ask or a push from it.
   *
   * Only an adapter that reads the protocol fills it (herdr-core, rex), and only on a pane whose agent the
   * report named. Every other adapter leaves it absent; none reads a screen to make one. It lasts as long
   * as the multiplexer keeps the report: both of those drop it when the program exits, though the protocol
   * says `done` and `error` stay, and the adapter passes that on as it is (MUX_CONTRACT.md).
   */
  readonly programStatus?: ProgramStatus;
  /**
   * THE PANE SIGNALS' FACTS (bridge/mux/pane-signals.ts). NEVER SET BY AN ADAPTER: an adapter reports
   * signals through {@link MuxWatchOptions.onPaneSignal}, and the bridge's wrapper
   * (bridge/pane-signals-mux.ts) keeps them and puts these on the pane of the next snapshot. Numbers, a
   * state word, a link the bridge built and an opaque id; no program text, address or pid.
   */
  readonly paneProgress?: PaneProgressReport;
  /** See {@link paneProgress}. Sorted by port, one entry per port. */
  readonly ports?: readonly PanePort[];
  /** See {@link paneProgress}. That a copy is held, never its text. */
  readonly clipboard?: PaneClipboardMark;
  /**
   * The operator's own label for this pane — ONLY a name given through Collie's {@link
   * MuxAdapter.renamePane}, and never a title the pane's program printed.
   *
   * A multiplexer with one title slot (tmux, zellij) cannot tell the two apart from its listing, so
   * its adapter remembers the labels it set itself and reports everything else as {@link
   * terminalTitle}. The rule and what it costs after a restart: MUX_CONTRACT.md § Contract-owned
   * rules, *Pane naming*.
   */
  readonly paneLabel?: string;
  /**
   * What the pane's process says it is doing — its terminal title, when it says anything useful.
   *
   * The DEFAULT reading of a one-slot multiplexer's title: anything the adapter did not itself put
   * there is the program's, because that is the honest way round. It may also be left over from a
   * program that has since exited — see {@link foregroundCommand} and the bridge's staleness rule.
   */
  readonly terminalTitle?: string;
  /**
   * One line the program wants under this pane's title, when it sends one. Only an adapter whose
   * panes have no screen to read fills it (the `durable` adapter, WIRE.md section 3). Display text,
   * cleaned and capped by the adapter that read it.
   */
  readonly subtitle?: string;
  /**
   * A small mark next to this pane's title: a count, or a short word. Same producer as {@link subtitle}.
   */
  readonly badge?: { readonly count: number } | { readonly text: string };
  /**
   * How far a working conversation is: a list of steps, or a percent (WIRE.md section 7.12). Same producer as
   * {@link subtitle}. Meaningful in any state; the phone draws it while the pane works or waits.
   */
  readonly progress?:
    | { readonly kind: "steps"; readonly steps: readonly { readonly label: string; readonly state: "done" | "running" | "todo" }[] }
    | { readonly kind: "percent"; readonly value: number; readonly label?: string };
  /**
   * Where this pane sits in a tree of agents that start agents, when whoever started it said so. Only
   * an adapter whose multiplexer keeps per-pane metadata fills it (Herdr's pane tokens). Validated by
   * the adapter that read it: opaque ids, a short role word. A claim, not a fact: the resolver
   * (bridge/pane-relation.ts) judges it, and it never matches or overrides {@link muxParent}.
   */
  readonly tree?: PaneTree;
  /**
   * The pane that started this one, as the MULTIPLEXER recorded it at spawn (herdr-core `terminal.parent`):
   * a pane id of the same snapshot. Omitted when the parent has exited, lives on another machine, or a
   * cycle would form. Only an adapter whose multiplexer keeps such a record fills it.
   */
  readonly muxParent?: string;
  /**
   * Set when an unlabelled child terminal borrows an ancestor's space and tab without owning a split
   * pane of its own (`hc run --bg --parent`), so single-pane tab naming and the in-pane strip ignore
   * it unless it is the open pane.
   */
  readonly unpaned?: true;
  /**
   * The session the agent in this pane named, when it named one — the journal's key, and the reason
   * `agentSessionRef` is a capability rather than an assumption (bridge/journal/registry.ts).
   *
   * Server-side only: it never reaches the phone (see `toPaneWire`).
   */
  readonly agentSession?: AgentSessionRef;
  /**
   * WHICH harness wrote {@link agentSession}, when that is no longer {@link agent}.
   *
   * One case sets it: a pane whose agent has EXITED. Its beacon expired, so the pane reads as a
   * plain shell again (`agent` is `"shell"`, no status) — and the conversation it left behind is
   * still on disk. The journal registry is keyed by harness name, so without this the ref would name
   * a log no adapter could open.
   *
   * Server-side only, exactly as `agentSession` is, and INVISIBLE: nothing on the wire is derived
   * from it, so a pane carrying one is byte-identical to any other shell pane. It is a lookup key
   * and never an identity — reading it as one would put the ghost back.
   */
  readonly sessionAgent?: string;
  /**
   * Upper bound on the lines one read of this pane can return. The only reliable "is there more"
   * signal, and it means something only with `gridScrollback`.
   */
  readonly readableLines?: number;
  /**
   * `true` when a program draws this pane's WHOLE screen (vim, less, a picker): its rows are laid out
   * for the pane's width, and its start is the top row, not the last one. Present only when the
   * multiplexer says so, or an adapter can tell it from facts it states beside the rule. ABSENT means
   * "cannot tell" as well as "no", and is never filled in: zero scrollback alone is also a fresh or a
   * cleared shell. An agent pane may carry it; what the phone does with it is the phone's rule.
   */
  readonly fullScreen?: true;
  /**
   * The command name the multiplexer says is in this pane's foreground right now — tmux's
   * `pane_current_command`, zellij's `terminal_command`. Absent when the multiplexer reports none.
   *
   * It is the RAW FACT the adapter already holds, reported as a raw fact. Exactly TWO modules in the
   * tree read it, and both spend it on presentation only — it never reaches {@link agent}, {@link
   * status}, the session ref or triage:
   *
   *  • `bridge/beacon/hint.ts`, where it may become a sentence for the operator.
   *  • `bridge/state-engine.ts`, where "a shell in the foreground under a non-empty {@link
   *    terminalTitle}" marks that title STALE — the title outlived the program that printed it
   *    (MUX_CONTRACT.md § traps). The pane's name and status are unchanged by that mark; the phone
   *    merely renders the title quietly instead of as the pane's name.
   *
   * It stops there. It does not go on the wire, because a process name arriving on the phone is the
   * identity this field is not.
   *
   * **IT IS NOT IDENTITY, AND NOTHING MAY TREAT IT AS ONE.** {@link MuxPane.agent} carries the whole
   * reason: a wrong agent name picks a wrong harness grammar AND a wrong journal adapter, so the
   * port's answer to "which agent runs here" is `agentDetection` or `"shell"` — never a process
   * name, however much this one looks like an identity.
   *
   * One exception: a foreground process name is never identity on its own, but an adapter whose agent
   * report is absent for a pane (herdr-core, when the program sends no OSC 7501) may take an exact,
   * known program name from its table as a provisional identity, with status `unknown` and never a
   * status word. No prefix, no path component.
   */
  readonly foregroundCommand?: string;
  /**
   * A finished English sentence for the operator about this pane, composed server-side.
   *
   * Presentation, and only presentation: it is text the phone renders and does not interpret. It
   * names no harness and no multiplexer, arms nothing, and its presence or absence changes no
   * capability, no grammar and no sort. See the module that composes it, beside the decorator.
   */
  readonly hint?: string;
  /**
   * The next prompts the agent in this pane published, in its order: one to three texts, absent when
   * none. Today only the Herdr adapter fills it, from the pane's `suggestion_1..3` tokens.
   *
   * Presentation, and only presentation: untrusted text a program wrote, cleaned by the adapter with the
   * one cleaner of program text (bridge/suggestions.ts). The state engine turns it into the pane's
   * `suggestions` (source `tag`) and drops it unless the agent has settled. Its presence or absence
   * changes no capability, no grammar and no sort.
   */
  readonly suggestions?: readonly string[];
  /**
   * Content revision from the multiplexer's snapshot — changes when the pane's screen changes.
   * Herdr provides this natively; tmux and zellij can only derive it per-read, so it is absent
   * from their snapshot and optional here.
   */
  readonly revision?: number;
}

/** One space — a project-scoped container of tabs. Collie's word; the port never uses another. */
export interface MuxSpace {
  readonly spaceId: string;
  readonly number: number;
  readonly label: string;
  readonly focused: boolean;
  readonly activeTabId: string;
  readonly tabCount: number;
  readonly paneCount: number;
  /**
   * The root of the Git repo this space sits in, when the multiplexer knows one.
   *
   * A FACT, declared like {@link MuxCapabilityDeclaration.spaces} and for the same reason: it
   * answers "which repo", never "can you". An adapter that keeps no repo mapping omits it, and
   * omission is the honest fail-closed direction — no repo, no worktree rows, and nothing had to
   * guess. It is here rather than derived from a pane's cwd because deriving it would mean Collie
   * walking the filesystem for `.git`, which is exactly the Git work ADR 0032 keeps out of the port.
   */
  readonly repoRoot?: string;
  /**
   * Whether this space is a LINKED worktree of {@link repoRoot} rather than the repo's own checkout.
   *
   * Absent wherever `repoRoot` is: the pair travels together, and asking one without the other is
   * always a bug. `false` means "this is the repo itself", which is what a worktree row nests under.
   */
  readonly isWorktree?: boolean;
  /**
   * The space's own folder, when the multiplexer keeps one: herdr reports the checkout of the
   * worktree a workspace sits in, tmux reports `session_path` (the folder a session was started
   * in). zellij keeps none, and omits it. A FACT the adapter reads, never a guess from the panes:
   * the Changes view derives its fallback from the panes itself (bridge/changes-root.ts).
   */
  readonly folder?: string;
}

/** One tab within a space — a layout holding one or more panes. */
export interface MuxTab {
  readonly tabId: string;
  readonly spaceId: string;
  readonly number: number;
  readonly label: string;
  readonly focused: boolean;
  readonly paneCount: number;
}

/**
 * Everything at once — the floor of the contract, and not a capability.
 *
 * A multiplexer that cannot answer this has nothing for Collie to render. Whether the adapter gets
 * it in one round trip or three is its own business.
 */
export interface MuxSnapshot {
  readonly panes: readonly MuxPane[];
  readonly spaces: readonly MuxSpace[];
  readonly tabs: readonly MuxTab[];
}

// ── Reading a pane ────────────────────────────────────────────────────────────

/**
 * What to read.
 *
 * `scope` is neutral by necessity, not by taste: `viewport` is what is on screen now, `recent` is
 * the viewport plus whatever the multiplexer kept behind it. Without `gridScrollback` the two are
 * the same answer.
 *
 * `styling` is on the contract because it is BEHAVIOURAL, not cosmetic: on at least one multiplexer
 * the two formats take different paths through the terminal core, and one of them can move the
 * operator's own screen (see the note above the read in bridge/server.ts). A caller that only wants
 * words must be able to say so. The session-name scrape in state-engine.ts reads `preserve`, because
 * colour is what tells a `/rename` name from a mode badge.
 */
export interface MuxGridRequest {
  readonly scope: "viewport" | "recent";
  readonly lines: number;
  readonly styling: "preserve" | "strip";
  /** What the bridge knows about the pane that the multiplexer may not. See {@link MuxReadHint}. */
  readonly hint?: MuxReadHint;
  /**
   * Why the bridge reads, for a `recent` read. OPTIONAL, and absent means `poll`.
   *
   * - `poll`: the mirror's refresh, every 1.5 s while a phone looks at the pane, and the bridge's own
   *   checks of a send.
   * - `older`: a person tapped Load older and asks for the rows above the screen.
   *
   * An adapter that reads its scrollback at no cost answers both alike and may ignore the field.
   * herdr-core reads history only on `older`: its history read can hold the terminal's keys for 25 s
   * (herdr-core/adapter.ts, `readGrid`), so a `poll` there reads the screen alone, marked `truncated`.
   */
  readonly purpose?: MuxReadPurpose;
}

/** Why the bridge reads a pane's scrollback. See {@link MuxGridRequest.purpose}. */
export type MuxReadPurpose = "poll" | "older";

/**
 * What the bridge knows about the pane that the multiplexer may not; an adapter may ignore it.
 * OPTIONAL on both sides: a caller that knows nothing sends none, and the conformance suite never
 * requires an adapter to act on it.
 *
 * `blocked`: the bridge's state engine reads the pane as waiting on a person (the screen shows an
 * ask), even when the multiplexer reports the program `working`, as herdr-core does for pi's
 * dialogs. herdr-core answers an `older` read of such a pane with its screen alone and starts no
 * history read, because the core holds the terminal's keys behind a history read
 * (herdr-core/adapter.ts, `readGrid`).
 */
export interface MuxReadHint {
  readonly blocked?: boolean;
}

/**
 * A pane's screen as the multiplexer rendered it.
 *
 * `text` carries colour/weight escapes and nothing else — no cursor moves, no alternate-screen
 * switches, nothing that would need an emulator to interpret (ADR 0008). It is parsed for colour and
 * rendered as text nodes; that is the XSS boundary, and it does not move.
 */
export interface MuxGrid {
  readonly paneId: string;
  readonly text: string;
  /** The multiplexer truncated the read to fit its own limits. */
  readonly truncated: boolean;
  /**
   * The multiplexer says rows may be missing from this read: show it, decide nothing on it. Distinct
   * from {@link truncated}, which means the scrollback was cut. The Send Protocol takes a partial read
   * as no read and waits for a whole one. Absent on a whole read, and on every adapter that cannot tell.
   */
  readonly partial?: true;
  /**
   * The multiplexer hands out plain text with no ANSI colour escapes even when `styling: "preserve"`
   * is requested. Consumers that rely on colour to distinguish two renderings (such as a Claude
   * `/rename` title vs a coloured mode badge in the input rule) must not guess from this grid.
   * Absent on adapters that preserve styling.
   */
  readonly unstyled?: true;
  /**
   * A sentence for the person, set only on an `older` read ({@link MuxGridRequest.purpose}) that
   * answered without the rows above the screen, and saying why: on herdr-core, the agent waits on a
   * person, or the core still runs an earlier history read. Absent on every other read and adapter.
   */
  readonly olderNote?: string;
  /**
   * A number that CHANGES when this pane's content changes and never decreases while the pane lives.
   *
   * The race guard leans on it: a tap is refused when the screen it was derived from has moved on.
   * A multiplexer with no native revision must derive one (a counter advanced on changed content is
   * enough) — the contract needs the property, not the mechanism, and an adapter that returned a
   * constant here would disable the guard silently.
   */
  readonly revision: number;
}

/** A freshly-created shell pane — enough to navigate into it before the next snapshot. */
export interface MuxCreatedPane {
  readonly paneId: string;
  readonly spaceId: string;
  readonly spaceLabel: string;
  readonly tabId: string;
  readonly cwd: string;
}

/** What a new tab asks for. */
export interface MuxTabRequest {
  readonly spaceId: string;
  readonly label?: string;
  /**
   * Where to open it, or nothing.
   *
   * A BLANK STRING IS NOTHING, and it is not a defensive nicety: {@link MuxPane.cwd} is empty when
   * the multiplexer reports no working directory, and the launch route hands a neighbouring pane's
   * `cwd` straight through here. So "unknown" arrives spelled `""`, and an adapter that turned that
   * into a flag asked its multiplexer to open a tab in a directory called nothing (measured on
   * zellij, M22/04: `--cwd ` with no value, and zellij refused the whole launch).
   * MUX_CONTRACT.md § Contract-owned rules, *A blank cwd*.
   */
  readonly cwd?: string;
}

/**
 * What a split asks for (M110): a new pane beside `paneId`, on its right or below it, taking half of its
 * area, in its tab. `cwd` follows {@link MuxTabRequest.cwd}: blank is nothing.
 */
export interface MuxSplitRequest {
  readonly paneId: string;
  readonly direction: "right" | "down";
  readonly cwd?: string;
}

/** What a new space asks for. `cwd` follows {@link MuxTabRequest.cwd}: blank is nothing. */
export interface MuxSpaceRequest {
  readonly cwd: string;
  readonly label?: string;
  /**
   * A fact about the folder, not a request: `cwd` is a linked git worktree of the repository at
   * `repoRoot`, which is the MAIN repository root, never a linked checkout's top level. The bridge
   * guarantees it (the worktree route reads it from git; `withRepoFacts` fills it from disk for any
   * other caller), on the machine that owns the folder. MUX_CONTRACT.md, *A worktree space*:
   *
   *  - an adapter MUST open the folder and answer the same {@link MuxCreatedPane} shape with the fact
   *    as without it, and MUST NOT refuse or answer differently because it is present;
   *  - it MAY use the fact to file the space under its repository in its own record (Herdr's
   *    `worktree.open`), and an adapter with no such record ignores it;
   *  - when its own worktree call is missing or refuses, it MUST fall back to its plain open;
   *  - a rejection that may have opened the folder (timeout, dropped connection) is a refusal the
   *    caller can retry, and the adapter MUST NOT follow it with a plain open in the same call.
   */
  readonly worktree?: { readonly repoRoot: string };
}

/**
 * The directory a create request actually asked for, or `undefined` when it asked for none.
 *
 * One function rather than three `!== undefined && !== ""` tests, because the rule is the
 * contract's and a per-adapter spelling of it is how it comes to be spelled three ways
 * (MUX_CONTRACT.md § Contract-owned rules, *A blank cwd*).
 */
export function requestedCwd(cwd: string | undefined): string | undefined {
  return cwd === undefined || cwd.trim().length === 0 ? undefined : cwd;
}

// ── Learning that something changed ───────────────────────────────────────────

/**
 * Whether a phone is watching this collie right now.
 *
 * `watched` means a read arrived recently enough that somebody is plainly looking at the screen;
 * `idle` means nobody is. The bridge decides which (bridge/state-engine.ts), and it is the ONLY
 * thing the port carries about attention — not a device, not a count, not a session.
 */
export type MuxAttention = "watched" | "idle";

/**
 * How a watcher is told to look again.
 *
 * THE PROMISE IS THE CONTRACT'S AND IT IS SMALL, on purpose: *after something changes, a callback
 * fires within the adapter's stated bound.* Notifications are hints to RE-READ, never state — a
 * caller that builds its view out of them is wrong, and the existing poker already works this way.
 *
 * That smallness is what lets an adapter keep the promise by polling. Herdr streams; tmux's control
 * mode streams; zellij streams content but has no topology event, so its adapter polls that half
 * (M10/05). All three satisfy this interface, and the difference is visible only in the capability
 * declaration (`pushTopologyEvents` / `pushPaneEvents`), where a caller can read it and widen its
 * own cadence — never in the semantics.
 *
 * Ordering: callbacks may COALESCE (two changes, one call) but must not REORDER a change before the
 * call that reports the state preceding it. `onDown` fires at most once; `close()` is idempotent.
 */
export interface MuxWatchOptions {
  /** Panes whose content/status to watch. Empty = topology only. */
  readonly panes: readonly string[];
  /**
   * Is somebody looking right now? Read by an adapter that CENSUSES, and ignored by one that pushes.
   *
   * A census costs a process and a round trip, so its cadence is a trade between an idle host and a
   * watching operator — and the bridge is the only party that knows which of the two it is (a request
   * arrived within the last few seconds). The port carries the fact, never the numbers: how much
   * faster `watched` runs is the adapter's own decision, stated in its `topologyLatency` ceiling.
   *
   * A GETTER, not a value, and not a setter on the handle: the watch reads it exactly when it
   * re-arms, so nothing has to be pushed at a subscription and no second lifecycle appears beside
   * the one `close()` already owns. Absent ⇒ the adapter behaves as it did before attention existed.
   */
  attention?(): MuxAttention;
  /** Something about the pane/tab/space structure changed. Re-read the snapshot. */
  onTopologyChange(): void;
  /** This pane's content or status changed. Re-read it. */
  onPaneChange(paneId: string): void;
  /** The watch is live. */
  onUp(): void;
  /** The watch ended, for any reason, exactly once. Reconnect/backoff belong to the caller. */
  onDown(reason: string): void;
  /**
   * A program in this pane sent a PANE SIGNAL (bridge/mux/pane-signals.ts): a bell, a notification, a
   * progress report, its port list, a copy. Called only by an adapter that declares the kind
   * (`paneSignals`), in the order the multiplexer sent them, and never instead of {@link onPaneChange}:
   * the caller decides whether a signal is worth a re-read. Optional: a caller that does not keep
   * signals leaves it out, and an adapter then drops them. The signal is RAW program output; whoever
   * receives it cleans it before anything leaves the bridge.
   */
  onPaneSignal?(paneId: string, signal: PaneSignal): void;
}

/**
 * ONE OTHER INSTANCE OF THIS MULTIPLEXER, ON THIS MACHINE.
 *
 * What "instance" means is the multiplexer's own answer, and it is the thing a second Collie session
 * would be built against: a Herdr session's socket, and nothing at all on a multiplexer that keeps no
 * such list. `endpoint` is opaque here exactly as {@link MuxTarget.endpoint} is opaque in the
 * registry, and for the same reason: one adapter's address is meaningless to another.
 *
 * `name` is what the operator's phone will call it, so it is short, stable, and the multiplexer's own
 * word for the thing. It is a Map key in `bridge/sessions.ts` and NEVER used to build a path.
 *
 * IT CARRIES NO HOST, and it may never grow one: everything listed here runs on this machine, which
 * is the whole of what a mux adapter can see (ADR 0011, ADR 0022, ADR 0036). Another machine is
 * reached by talking to the Collie on it.
 */
export interface MuxSession {
  readonly name: string;
  readonly endpoint: string;
}

/** The handle a watch hands back. `close()` is idempotent. */
export interface MuxSubscription {
  close(): void;
}

// ── Starters ──────────────────────────────────────────────────────────────────

/** One named way to begin a conversation, as the program offers it (ADR 0102). Cleaned text. */
export interface MuxStarter {
  readonly id: string;
  readonly label: string;
}

/**
 * What a program offers to start, and the name it gave its own machine. Empty while it is
 * unreachable, and `reachable` says which kind of empty it is: a program with nothing to start, or a
 * program that could not be asked.
 */
export interface MuxStarters {
  readonly hostName: string;
  readonly starters: readonly MuxStarter[];
  readonly reachable: boolean;
}

/**
 * What a start came to (ADR 0102). The phone treats each kind differently: `started` opens the pane;
 * `failed` and `refused` show a reason, and the same request id may run again; `unsupported` never
 * will work; `unreachable` means nothing reached the program; `unknown` means it may have run, so the
 * caller keeps its receipt and "Try again" sends the same request id.
 */
export type MuxStarterOutcome =
  | { readonly kind: "started"; readonly paneId: string; readonly replayed: boolean }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "unsupported"; readonly detail: string }
  | { readonly kind: "refused"; readonly detail: string }
  | { readonly kind: "unreachable"; readonly detail: string }
  | { readonly kind: "unknown"; readonly detail: string };

// ── The port ──────────────────────────────────────────────────────────────────

/**
 * One multiplexer, behind Collie's contract.
 *
 * Every method that a multiplexer may not have returns {@link MuxOutcome} and answers `unsupported`
 * with the capability it needs. The two that do not — {@link reachable} and {@link snapshot} — are
 * the floor: an adapter that cannot answer them is not an adapter.
 *
 * The methods are host-local by rule. Nothing here takes a host, and nothing here may grow one: a
 * remote machine is reached by talking to the Collie that runs on it, never by dialling its
 * multiplexer across a machine boundary (ADR 0011).
 */
export interface MuxAdapter {
  /** Registry key of the multiplexer behind this adapter. For display and support, never a branch. */
  readonly mux: string;
  /** What this adapter can do. Declared, never inferred from {@link mux}. */
  readonly capabilities: MuxCapabilityDeclaration;

  /**
   * This multiplexer's mark, as SVG source — the bytes served at `/api/mux/logo.svg`.
   *
   * SUPPLIED BY THE ADAPTER, exactly like {@link capabilities} and for the same reason: the phone
   * prints what arrives and recognises nothing, so a picture keyed by name in `web/src` would
   * re-weld the app to one multiplexer just as surely as a name branch would
   * (scripts/check-mux-names.sh). Every adapter in this build ships one in its own `logo.ts`.
   *
   * OPTIONAL, and absent is a real answer: an adapter with no mark publishes no `logoUrl`, and the
   * header renders exactly the text it rendered before this field existed. Nothing downstream may
   * substitute a placeholder for it.
   */
  readonly logo?: string;

  /** Is the multiplexer answering? Drives the connected/disconnected banner. */
  reachable(): Promise<boolean>;

  /** Every pane, space and tab of the configured target. The floor. */
  snapshot(): Promise<MuxSnapshot>;

  /**
   * **Look now.** Take one fresh listing and, if this adapter's watch is a census, reset it to its
   * floor. After the returned promise resolves, the very next {@link snapshot} reflects the
   * multiplexer's CURRENT topology.
   *
   * ON THE FLOOR, NOT A CAPABILITY, and the reason is that every multiplexer can already do it: it
   * asks for nothing the adapter does not do on its own schedule anyway. What it buys is the
   * schedule — an operator who just tapped, or just came back to the app, should not wait out a
   * census interval to see a tab they renamed in their own terminal (ADR 0031).
   *
   * It CHANGES NOTHING. That is what lets `POST /api/refresh` be gated as a read and lets the live
   * conformance probe call it against somebody's real session.
   *
   * It never throws for a multiplexer that is simply not answering — a refresh that could not happen
   * is one stale interval, exactly like the poll it was trying to short-cut, and the disconnected
   * banner already carries that news. An adapter whose snapshot is always a fresh round trip (Herdr)
   * keeps this promise by resolving immediately, and says so in its own doc comment.
   */
  refresh(): Promise<void>;

  /** One pane's rendered screen. Needs `paneGrid`; `recent` past the viewport needs `gridScrollback`. */
  readGrid(paneId: string, request: MuxGridRequest): Promise<MuxOutcome<MuxGrid>>;

  /**
   * The same rows with soft wraps undone, when the multiplexer can produce them.
   *
   * The mirror renders the grid, so a URL longer than the pane arrives in fragments and the web app
   * can only make an anchor out of the first one — a truncated href (`web/src/lib/links.ts`). This
   * read is what says what the whole URL was. OPTIONAL by design: a multiplexer without it (or one
   * whose panes never soft-wrap) simply yields no repair, exactly as today.
   *
   * Read in the same escape-carrying form as `readGrid`, and the caller strips the styling: this is
   * only ever read for the URLs in it. Not `text`, which is the format Herdr was observed to harvest
   * an idle alt-screen pane with, scrolling the operator's terminal; `ansi` never was
   * (HERDR_API.md → `pane.read`).
   */
  readLogicalText?(paneId: string, lines: number): Promise<MuxOutcome<string>>;

  /**
   * The named ways this multiplexer can begin a conversation (ADR 0102). OPTIONAL: only a durable
   * program has starters, and every other adapter simply has none. A program that cannot be reached
   * lists none, rather than failing.
   */
  listStarters?(): Promise<MuxStarters>;

  /**
   * Run one starter with the phone's request id, passed through unchanged so a repeat is the
   * program's own replay (ADR 0102). Never retried here: an outcome that may have run is `unknown`.
   */
  startStarter?(starterId: string, requestId: string): Promise<MuxStarterOutcome>;

  /**
   * The open asks of one pane, as data (ADR 0100), oldest first, cleaned. OPTIONAL: only an adapter
   * whose panes raise asks as data has it (`durable`). `undefined` for a pane that carries no asks
   * field, which is every pane of every other adapter. It reads the adapter's last listing and asks
   * nothing new, because `localSnapshot` calls it at serialise time.
   */
  openAsks?(paneId: string): readonly Ask[] | undefined;

  /**
   * Answer one ask by its id (ADR 0100). OPTIONAL, with {@link openAsks}: absent is the refusal the
   * answer route renders. ONE CALLER: `POST /api/pane/:id/answer`, which runs for a person's tap and
   * has written its receipt first. Nothing else in the bridge may call it, and an adapter never
   * answers on its own, not on a restart and not after a timeout.
   *
   * A definite answer is a value (`taken`, `too-late`, `stale`). An answer that may or may not have
   * reached the program is `unknown`, also a value, because the caller keeps its receipt for it. A
   * refusal says nothing ran: `gone` (no such pane), `refused` (a bad option, a reused request id,
   * a program that takes no answers) or `unreachable` (nothing was sent).
   */
  answerAsk?(paneId: string, answer: AnswerRequest): Promise<MuxOutcome<MuxAnswerResult>>;

  /**
   * The newest turn id of one pane, from the adapter's last listing (ADR 0101). OPTIONAL, with
   * {@link controlTurn}: only an adapter whose panes take guarded controls has it (`durable`).
   * `undefined` for a pane that carries no `turnId` field. Asks nothing new: it is called at
   * serialise time.
   */
  paneTurn?(paneId: string): string | undefined;

  /**
   * The belt actions one pane's program lists, from the adapter's last listing (M53 spec 07). OPTIONAL, and
   * only an adapter that declares `programActions` has it (`durable`). `undefined` for a pane that lists none.
   * Asks nothing new: it is called at serialise time, like {@link paneTurn}. A tap on one comes back through
   * {@link controlTurn} as an `action` control.
   */
  paneActions?(paneId: string): readonly PaneAction[] | undefined;

  /**
   * Send text to, or stop, the turn the phone named (ADR 0101). OPTIONAL, with {@link paneTurn}:
   * absent is the refusal the send and abort routes render, and the reason the reply and keys routes
   * refuse such a pane. ONE CALLER: `POST /api/pane/:id/send` and `/abort`, which have written their
   * receipt first. The adapter checks the name against its latest listing before anything leaves
   * (`bridge/durable/control.ts`), and never retries.
   */
  controlTurn?(paneId: string, request: ControlRequest): Promise<MuxControlOutcome>;

  /**
   * One page of the program's own list of conversations, open and closed, newest first (M53 spec 11, WIRE.md
   * 7.16). OPTIONAL, with {@link conversationItems}: only an adapter that declares `programHistory` has it
   * (`durable`). `after` is the `next` of the page before, opaque. A read: nothing on the program changes.
   */
  listConversations?(page: MuxHistoryPage): Promise<MuxOutcome<MuxConversationPage>>;

  /**
   * One page of one conversation's items, oldest first, open or closed alike (M53 spec 11). `gone` for a
   * conversation the program does not know. A read, served by the program, never by the bridge's own log.
   */
  conversationItems?(id: string, page: MuxHistoryPage): Promise<MuxOutcome<MuxConversationItems>>;

  /**
   * Ask the program to show a closed conversation again, under the same pane id (M53 spec 11). OPTIONAL: only
   * an adapter that declares `reopenConversation` has it. One POST with a fresh request id, never retried: an
   * outcome that may have acted is a refusal that says so, because an ack has no room for "unknown".
   */
  reopenConversation?(id: string): Promise<MuxOutcome<MuxReopened>>;

  /**
   * The pane's foreground processes, as argv. OPTIONAL by design: a multiplexer without the
   * call simply yields no hint, exactly as today.
   *
   * Read for TWO purposes, and neither makes it the pane's identity:
   *  • telling live sessions apart when several share a folder. A journal adapter that can read
   *    its session out of its own command line (Muse's `resume <uuid>`) answers the pane's own
   *    session from this; without it, discovery can only guess newest, and every pane in the
   *    folder shows the same transcript.
   *  • the launch window (`bridge/launch-window.ts`): a send to a pane the multiplexer names no
   *    agent on reads it once, and a known harness binary there means the agent is starting, so
   *    the send waits for that harness's input box instead of typing into the shell. It only ever
   *    holds a send back; {@link MuxPane.agent} stays what the multiplexer said.
   */
  foregroundProcesses?(paneId: string): Promise<MuxOutcome<readonly ForegroundProcess[]>>;

  /**
   * The ports programs in the pane listen on, read now (bridge/mux/pane-signals.ts). OPTIONAL: only an
   * adapter that declares the `ports` signal has it. The bridge asks once per pane, when it holds no
   * list for it (a new pane, or after the watch was down); from then on the `ports` signal replaces the list.
   */
  readPorts?(paneId: string): Promise<MuxOutcome<MuxPortList>>;

  /**
   * The text of a copy too large for its `clipboard` signal, by the signal's `ref`, up to `maxBytes`
   * bytes of UTF-8. OPTIONAL: only an adapter whose `clipboard` signal can leave the text out has it.
   * The bridge reads at once, because a multiplexer keeps a copy briefly (Rex: about a minute). `gone`
   * when the multiplexer no longer has it.
   */
  readClipboard?(paneId: string, ref: number, maxBytes: number): Promise<MuxOutcome<MuxClipboardRead>>;

  /**
   * The pane's terminal labels from the multiplexer's latest snapshot, for journal discovery
   * (`DiscoverHints.labels`). OPTIONAL: only herdr-core keeps labels the program can set from inside
   * the terminal (`hc label`). Answers from the last snapshot with no call of its own, and
   * `undefined` for a pane that snapshot did not list. A label is a hint (ADR 0024), never a ref.
   */
  paneLabels?(paneId: string): Record<string, string> | undefined;

  /** Type literal text into a pane, submitting nothing. Needs `typeText`. */
  typeText(paneId: string, text: string): Promise<MuxAck>;

  /**
   * Paste literal text into a pane as ONE bracketed paste, submitting nothing (M56 spec 05). OPTIONAL
   * by design, like {@link foregroundProcesses}: only a multiplexer whose own paste call wraps the
   * text in the paste markers when the program asked for them has it (tmux `paste-buffer -p`). Collie
   * never writes the markers itself. One caller: the Send Protocol (bridge/surface/protocol.ts), and
   * only where the harness's profile allows a paste. The text holds no line break.
   */
  pasteText?(paneId: string, text: string): Promise<MuxAck>;

  /**
   * Paste the WHOLE text into a pane as ONE bracketed paste, line breaks included, submitting nothing.
   * OPTIONAL: only a multiplexer whose text call writes raw bytes has it (Herdr's `pane.send_text`),
   * and there the adapter frames the text in `ESC[200~ … ESC[201~` itself, so a line break inside is
   * pasted content and never a submit. The one exception to {@link pasteText}'s "Collie never writes
   * the markers" rule, and the same framing `.adr/0010`'s addendum already sends to Claude. One caller:
   * the Send Protocol, and only where the harness's profile says it takes a bracketed paste. The text
   * carries no control byte (`sendLines` cut them, the paste markers included).
   */
  pasteBlock?(paneId: string, text: string): Promise<MuxAck>;

  /**
   * Send keys in the contract's neutral spelling (keys.ts), applied in order. Needs `sendKeys`.
   *
   * ONE CALLER: the key gate (bridge/surface/key-gate.ts, M56 spec 05). Every route that sends keys
   * asks the gate, and a test there fails on any other caller outside the adapters.
   *
   * A key the multiplexer cannot send is `refused` and is listed in `unsupportedKeys` — the whole
   * door is not closed because one key is missing.
   */
  writeKeys(paneId: string, keys: readonly string[]): Promise<MuxAck>;

  /** Set or clear a pane's operator label (`null` clears). Needs `renamePane`. */
  renamePane(paneId: string, label: string | null): Promise<MuxAck>;

  /** Close a pane, ending what runs in it. Needs `closePane`. */
  closePane(paneId: string): Promise<MuxAck>;

  /**
   * Show this pane in the OPERATOR's terminal — after it resolves, {@link MuxPane.focused} is this
   * pane. Needs `setFocus`.
   *
   * The one place the phone may move a human's screen, and it exists only behind a named tap ("Show
   * in terminal"). Nothing else in the bridge or the web app may call it: navigating on the phone
   * must never drag the desktop along ([ADR 0031](../../.adr/)).
   *
   * The promise is the WHOLE act. A multiplexer that can bring the pane's tab forward but cannot say
   * which pane inside it ends up focused declares this ABSENT — a half-kept promise silently shows a
   * neighbouring pane, which is the "degrade rather than lie" failure conformance exists to catch
   * (zellij is exactly that case; see MUX_CONTRACT.md).
   *
   * A pane that has gone away answers `gone`, like every other pane-addressed call.
   */
  setFocus(paneId: string): Promise<MuxAck>;

  /** New tab in a space, opening a fresh shell. Needs `createTab`. */
  createTab(request: MuxTabRequest): Promise<MuxOutcome<MuxCreatedPane>>;

  /**
   * A new pane beside one pane, opening a fresh shell. Needs `splitPane` (M110).
   *
   * Exactly: right or down, half of the anchor's area, in the anchor's tab. Not a general create: a later
   * modifier (a ratio, `left`, `up`, a split of the whole tab) is a capability of its own.
   *
   * It NEVER moves the focus, also when the anchor sits in a background tab or space (MUX_CONTRACT.md, *A
   * split never moves focus*). An anchor that is gone answers `gone`; a pane the multiplexer will not split
   * (too small) answers `refused` with its own sentence; an answer that was lost answers `unconfirmed`, and
   * the route then types nothing and looks for nothing (ADR 0193: a split is never adopted by a look).
   */
  splitPane(request: MuxSplitRequest): Promise<MuxOutcome<MuxCreatedPane>>;

  /** Set a tab's label. Needs `renameTab`. */
  renameTab(tabId: string, label: string): Promise<MuxAck>;

  /**
   * Set a space's name. Needs `renameSpace`. OPTIONAL by design, like {@link controlTurn}: only an adapter that
   * can name a space declares the capability and has the method (`durable`, from its program's `caps.rename`).
   * An adapter without it is never asked, and `bridge/server.ts` answers `unsupported` for it.
   */
  renameSpace?(spaceId: string, label: string): Promise<MuxAck>;

  /** Close a tab and every pane in it. Needs `closeTab`. */
  closeTab(tabId: string): Promise<MuxAck>;

  /**
   * Move a space in front of another space of the same session (`beforeSpaceId`), or to the end (`null`), in
   * the multiplexer's own order, so its own interface shows the new order too (ADR 0202). OPTIONAL, and not a
   * capability: nothing degrades without it. The bridge keeps its own order list for an adapter that has no
   * such method, or whose method answers `"keep"` (an older multiplexer without the verb), and
   * `POST /api/order` names which (`via: "mux" | "collie"`). It never moves the person's focus. A space that
   * is gone answers `gone`; a multiplexer that says no answers `refused`, and nothing moved.
   */
  moveSpace?(spaceId: string, beforeSpaceId: string | null): Promise<MuxOutcome<MuxMoved>>;

  /**
   * Move a tab in front of another tab of the same space (`beforeTabId`), or to the end (`null`). The same
   * rules as {@link moveSpace}. A pane has no such method: a pane "move" in a multiplexer is a swap in the
   * split layout, which changes what the desk shows, so a pane's place is always the bridge's own list.
   */
  moveTab?(tabId: string, beforeTabId: string | null): Promise<MuxOutcome<MuxMoved>>;

  /** New space, opening a fresh shell. Needs `createSpace`. */
  createSpace(request: MuxSpaceRequest): Promise<MuxOutcome<MuxCreatedPane>>;

  /**
   * The OTHER instances of this multiplexer on this machine, each with the endpoint to dial it.
   * Needs `listSessions`.
   *
   * One bridge can front several of them: `bridge/sessions.ts` starts a runtime per answer, and the
   * phone selects one with `?session=<name>`. The primary is the one the operator configured, and it
   * is listed like any other when the multiplexer lists it.
   *
   * THE DECLARED-FALSE ANSWER IS `unsupported`, naming this capability, not a throw, and not an
   * empty list. An empty list is a real answer with a different meaning ("this multiplexer keeps
   * such a list, and right now it holds nothing else"), and the two must stay tellable apart: the
   * first pins the registry to the primary for good, the second is a state that changes by itself.
   *
   * A read, and a cheap one: it is called on the registry's rescan timer, so an adapter that has to
   * shell out to answer says so in its own note (MUX_CONTRACT.md).
   *
   * Host-local like every other method here. A session is on THIS machine or it is not this
   * adapter's to report (ADR 0036).
   */
  listSessions(): Promise<MuxOutcome<readonly MuxSession[]>>;

  /** Watch for change. Always available — an adapter with no push satisfies it by polling. */
  watch(options: MuxWatchOptions): MuxSubscription;
}

/**
 * The adapter's plain DATA fields, carried across a decorator unchanged.
 *
 * WHY THIS IS A FUNCTION AND NOT THREE LINES IN EACH WRAPPER. Both decorators (beacon/decorate.ts,
 * beacon/hint.ts) rebuild the adapter as an object literal that names every field — they cannot
 * spread it, because an adapter written as a class keeps its methods on a prototype. That shape has
 * one failure mode and it is silent: a new field on {@link MuxAdapter} is simply not mentioned, so
 * it survives every test that talks to a raw adapter and vanishes the moment the real bridge wraps
 * one. `logo` did exactly that, on all three live instances, while the unit tests stayed green.
 *
 * So the data fields are gathered HERE, once, and each decorator spreads the result. Adding a field
 * to the contract is then one edit in this file rather than three that nothing forces you to make —
 * and `decorate.test.ts`'s surface tripwire fails if the next one is added anywhere else.
 *
 * Methods stay out of it deliberately: a decorator delegating a verb is a decision it makes verb by
 * verb (it may wrap one), whereas data has nothing to decide.
 *
 * The field is OMITTED rather than set to `undefined` when the adapter has none, so
 * `"logo" in adapter` keeps answering the same question after wrapping as before it.
 */
export function muxDataFields(adapter: MuxAdapter): Pick<MuxAdapter, "logo"> {
  return adapter.logo === undefined ? {} : { logo: adapter.logo };
}

/** The OPTIONAL methods a decorator carries through, each only when the adapter has it. */
export type MuxOptionalMethod =
  | "readLogicalText"
  | "listStarters"
  | "startStarter"
  | "openAsks"
  | "answerAsk"
  | "paneTurn"
  | "paneActions"
  | "controlTurn"
  | "foregroundProcesses"
  | "readPorts"
  | "readClipboard"
  | "paneLabels"
  | "pasteText"
  | "pasteBlock"
  | "renameSpace"
  | "moveSpace"
  | "moveTab"
  | "listConversations"
  | "conversationItems"
  | "reopenConversation";

/**
 * The OPTIONAL methods, gathered the way {@link muxDataFields} gathers the optional data fields.
 *
 * A decorator spreads this rather than conditionally spreading inline, so a multiplexer that cannot
 * unwrap (tmux) never comes out of a decorator appearing to offer the read: absent stays absent.
 */
export function muxOptionalMethods(
  adapter: MuxAdapter,
): Pick<MuxAdapter, MuxOptionalMethod> {
  const methods: Pick<MuxAdapter, MuxOptionalMethod> = {};
  const readLogicalText = adapter.readLogicalText?.bind(adapter);
  if (readLogicalText !== undefined) methods.readLogicalText = readLogicalText;
  const listStarters = adapter.listStarters?.bind(adapter);
  if (listStarters !== undefined) methods.listStarters = listStarters;
  const startStarter = adapter.startStarter?.bind(adapter);
  if (startStarter !== undefined) methods.startStarter = startStarter;
  // The two ask methods travel together (ADR 0100): an adapter that lists asks answers them.
  const openAsks = adapter.openAsks?.bind(adapter);
  if (openAsks !== undefined) methods.openAsks = openAsks;
  const answerAsk = adapter.answerAsk?.bind(adapter);
  if (answerAsk !== undefined) methods.answerAsk = answerAsk;
  // The two control methods travel together too (ADR 0101): an adapter that names turns takes controls.
  const paneTurn = adapter.paneTurn?.bind(adapter);
  if (paneTurn !== undefined) methods.paneTurn = paneTurn;
  const paneActions = adapter.paneActions?.bind(adapter);
  if (paneActions !== undefined) methods.paneActions = paneActions;
  const controlTurn = adapter.controlTurn?.bind(adapter);
  if (controlTurn !== undefined) methods.controlTurn = controlTurn;
  const foregroundProcesses = adapter.foregroundProcesses?.bind(adapter);
  if (foregroundProcesses !== undefined) methods.foregroundProcesses = foregroundProcesses;
  // The two pane signal reads (ADR 0206): an adapter that sends `ports` or `clipboard` signals has them.
  const readPorts = adapter.readPorts?.bind(adapter);
  if (readPorts !== undefined) methods.readPorts = readPorts;
  const readClipboard = adapter.readClipboard?.bind(adapter);
  if (readClipboard !== undefined) methods.readClipboard = readClipboard;
  const paneLabels = adapter.paneLabels?.bind(adapter);
  if (paneLabels !== undefined) methods.paneLabels = paneLabels;
  const pasteText = adapter.pasteText?.bind(adapter);
  if (pasteText !== undefined) methods.pasteText = pasteText;
  const pasteBlock = adapter.pasteBlock?.bind(adapter);
  if (pasteBlock !== undefined) methods.pasteBlock = pasteBlock;
  const renameSpace = adapter.renameSpace?.bind(adapter);
  if (renameSpace !== undefined) methods.renameSpace = renameSpace;
  // The two moves of ADR 0202: absent means the bridge keeps its own order list for that level.
  const moveSpace = adapter.moveSpace?.bind(adapter);
  if (moveSpace !== undefined) methods.moveSpace = moveSpace;
  const moveTab = adapter.moveTab?.bind(adapter);
  if (moveTab !== undefined) methods.moveTab = moveTab;
  // The program's history (M53 spec 11): the list, the items of one, and a reopen.
  const listConversations = adapter.listConversations?.bind(adapter);
  if (listConversations !== undefined) methods.listConversations = listConversations;
  const conversationItems = adapter.conversationItems?.bind(adapter);
  if (conversationItems !== undefined) methods.conversationItems = conversationItems;
  const reopenConversation = adapter.reopenConversation?.bind(adapter);
  if (reopenConversation !== undefined) methods.reopenConversation = reopenConversation;
  return methods;
}

/**
 * What a program said to one send or abort (ADR 0101). `ok` is final. `stale` carries what is current
 * (the pane's newest turn and its open asks), and nothing ran. `unknown` may or may not have landed:
 * a timeout, a dropped connection or a 5xx after the request left. The rest say nothing ran:
 * `unsupported` (the program cannot take this act), `refused` (a bad body, a reused request id),
 * `gone` (no such pane) and `unreachable` (nothing was sent).
 */
export type MuxControlOutcome =
  | { readonly kind: "ok"; readonly replayed: boolean }
  | { readonly kind: "stale"; readonly turnId: string; readonly askIds: readonly string[] }
  | { readonly kind: "unknown"; readonly detail: string }
  | { readonly kind: "unsupported"; readonly detail: string }
  | { readonly kind: "refused"; readonly detail: string }
  | { readonly kind: "gone"; readonly detail: string }
  | { readonly kind: "unreachable"; readonly detail: string };

/**
 * What a program said to one answer (ADR 0100). `taken` and `too-late` are final. `stale` carries
 * the ask's current form when the program sent one. `unknown` is an answer that may or may not have
 * landed: a timeout, a dropped connection or a 5xx after the request left. `too-late` carries
 * `decided` when the program said who decided first and when (a 409 `decided`, WIRE.md 7.3).
 */
export type MuxAnswerResult =
  | { readonly kind: "taken"; readonly replayed: boolean }
  | { readonly kind: "too-late"; readonly replayed: boolean; readonly decided?: AskDecided }
  | { readonly kind: "stale"; readonly ask: Ask | null }
  | { readonly kind: "unknown"; readonly detail: string };
