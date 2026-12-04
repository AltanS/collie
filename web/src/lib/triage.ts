// The one classification the whole app agrees on: what needs you, then what's newly ready, then
// what's running, then everything else. Every mark reads it (the row wash, the chip dots, the
// summary line), kept in one place so no two surfaces can disagree about what needs you.
//
// It CLASSIFIES; it no longer places. No list is laid out by bucket any more: the dashboard and the
// pane switcher both keep every pane where it sits (ADR 0063), and a bucket only decides a mark.
//
// It puts each pane in a BUCKET and keeps the order the bridge sent inside it (see {@link triage}).
// The two timestamps the bridge keeps per pane (bridge/activity.ts) still decide one bucket:
//   lastActiveAt — when the agent last changed status
//   lastSeenAt   — when you last opened or drove it through Collie
// "settled since you last looked" is `lastActiveAt > lastSeenAt`, which is the Ready·unseen bucket.
import type { AgentStatus, AgentView } from "./types";
import { t } from "./i18n";
import { isTrickPane, realAgentPanes } from "./tricks/places";

/** Which way the Recent section runs. Attention sections never invert. */
export type RecentDir = "newest" | "oldest";

export type TriageKey = "needs" | "ready" | "working" | "recent";

export interface TriageSection {
  key: TriageKey;
  label: string;
  /** Render the heading in the alert colour (the "needs you" group). */
  accent?: boolean;
  /** Section bullet class — the same status palette the badges use, so a section's colour can't
   *  drift from the status it collects. */
  dot: string;
  /** Whether the user may fold this section away. Attention sections may not: collapsing an alert
   *  defeats the alert. */
  collapsible?: boolean;
  agents: AgentView[];
}

/**
 * An agent that finished while you weren't looking. NOT a stored flag — it's this comparison, which
 * is why opening the pane clears it with no bookkeeping: the read bumps `lastSeenAt` past
 * `lastActiveAt` and the agent falls into Recent on the next poll.
 *
 * Herdr 0.9 reports a completion as `idle`; its TUI derives `done` from its own read receipts.
 * Collie owns separate receipts, so both settled statuses must use OUR timestamps. First sightings
 * are seeded with equal timestamps by the ledger; an idle pane is not unread just because it exists.
 * Both timestamps absent (an older bridge) yields `false`, so the section is simply empty there.
 */
export function isUnseen(a: AgentView): boolean {
  // A bell no attached terminal had in front (ADR 0206) marks any pane, a shell too, until it is opened.
  if (rangUnseen(a)) return true;
  // A child the multiplexer recorded reports its finish to its parent (`quietWhenDone`, set by the bridge,
  // ADR 0204): it is never unseen on its own. A blocked one still needs you; that is `bucketOf`'s first rule.
  return a.kind !== "shell" && a.quietWhenDone !== true && (a.status === "done" || a.status === "idle") && settledUnseen(a);
}

/** Whether a program in the pane rang the bell after the pane was last opened (`lastBellAt`, ADR 0206). */
export function rangUnseen(a: Pick<AgentView, "lastBellAt" | "lastSeenAt">): boolean {
  return a.lastBellAt !== undefined && a.lastSeenAt !== undefined && a.lastBellAt > a.lastSeenAt;
}

/**
 * Whether a pane stopped on an error (`blockedBy: "error"`): `blocked`, so it needs you, but it waits on
 * no answer. No question card, no dialog guard; it rests like a finished pane once seen ({@link shownStatus}).
 */
export function isErrorBlocked(a: Pick<AgentView, "status" | "blockedBy">): boolean {
  return a.status === "blocked" && a.blockedBy === "error";
}

/**
 * Whether a pane waits on an answer: a question, a dialog or an answer box. Every `blocked` pane but one
 * that stopped on an error; a plain `blocked` from an older machine is a question.
 */
export function isQuestion(a: Pick<AgentView, "status" | "blockedBy">): boolean {
  return a.status === "blocked" && a.blockedBy !== "error";
}

/**
 * The status a pane's dot draws. The multiplexer's `done` means "finished its turn", and the green
 * disc means "finished and nobody opened it yet" (issue 665). Once the shared seen mark has caught up
 * (ADR 0003) a finished pane rests as `idle`, a ring. A pane that stopped on an error
 * ({@link isErrorBlocked}) needs you until then and rests the same way, because it asks for a look and
 * not for an answer; the next status the agent reports replaces it. Shell panes and every other
 * status pass through.
 */
export function shownStatus(a: AgentView): AgentStatus {
  if (a.kind === "shell") return a.status;
  if (a.status === "done" && !isUnseen(a)) return "idle";
  if (isErrorBlocked(a) && !settledUnseen(a)) return "idle";
  return a.status;
}

/** Whether the pane's last status change is newer than the last time it was seen (both from the bridge). */
function settledUnseen(a: AgentView): boolean {
  return (a.lastActiveAt ?? 0) > (a.lastSeenAt ?? 0);
}

/** Which section an agent belongs to. The single classifier — {@link triage} and
 *  {@link worstTriage} both route through it, so a list and a chip can't disagree. */
export function bucketOf(a: AgentView): TriageKey {
  // A trick session is outside triage (M94): it never needs you, is never ready and never counts as
  // working. Every list function below reads `realAgentPanes`; this holds for a single pane too.
  if (isTrickPane(a)) return "recent";
  // A pane that stopped on an error needs you only until it is seen (shownStatus).
  if (shownStatus(a) === "blocked") return "needs";
  if (isUnseen(a)) return "ready";
  if (a.status === "working") return "working";
  return "recent";
}

/**
 * The buckets that mean "a human is required here": what the dashboard's summary line counts, what
 * lights a heading, and the one predicate the "Focus" tab filters by (ADR 0066, renamed by ADR 0068).
 */
export const ATTENTION: ReadonlySet<TriageKey> = new Set<TriageKey>(["needs", "ready"]);

/** Whether a pane is in an {@link ATTENTION} bucket. */
export function needsYou(a: AgentView): boolean {
  return ATTENTION.has(bucketOf(a));
}

/**
 * Whether a pane is blocked on you: the "needs" bucket alone, the red ones. A finished pane you have not opened
 * ("ready") is not, and neither is a trick page. {@link countBlocked} counts with it and the Actions sheet's
 * "Needs you" block lists with it.
 */
export function isBlockedOnYou(a: AgentView): boolean {
  return bucketOf(a) === "needs";
}

/**
 * How many panes are blocked on you (the "needs" bucket alone): the "Focus" tab's red count.
 * A finished pane you have not opened is not counted here; the tab marks it with the quiet dot
 * instead, because a count should mean something is waiting on you (ADR 0066).
 */
export function countBlocked(agents: readonly AgentView[]): number {
  let n = 0;
  for (const a of realAgentPanes(agents)) if (isBlockedOnYou(a)) n++;
  return n;
}

/**
 * How many panes have an alert out on the bridge (bridge/notifications.ts), for the installed app's
 * icon (lib/app-badge.ts): the blocked ones, and the finished ones you have not opened, each only
 * while that kind notifies.
 */
export function countAlerting(agents: readonly AgentView[], kinds: { blocked: boolean; done: boolean }): number {
  let n = 0;
  for (const a of realAgentPanes(agents)) {
    const bucket = bucketOf(a);
    if ((bucket === "needs" && kinds.blocked) || (bucket === "ready" && kinds.done && a.manualUnseen !== true)) n++;
  }
  return n;
}

/** Whether any pane is in the "ready" bucket: finished and unseen. The "Focus" tab's dot. */
export function hasReady(agents: readonly AgentView[]): boolean {
  return realAgentPanes(agents).some((a) => bucketOf(a) === "ready");
}

/** Display order, most urgent first. */
export const TRIAGE_ORDER: readonly TriageKey[] = ["needs", "ready", "working", "recent"];

/**
 * The status one representative {@link StatusDot} should show for a bucket, so a tab chip, a space
 * chip and a list row all draw the same colour for the same meaning.
 */
export const TRIAGE_STATUS = {
  needs: "blocked",
  ready: "done",
  working: "working",
  recent: "idle",
} satisfies Record<TriageKey, AgentStatus>;

/**
 * The most urgent bucket among a set of panes — what a tab or space chip should advertise. Null when
 * the set holds no agent at all, which is deliberately NOT the same as "idle": an empty tab has
 * nothing to report, and showing it a resting dot would claim otherwise.
 */
export function worstTriage(agents: readonly AgentView[]): TriageKey | null {
  let best: number | null = null;
  for (const a of realAgentPanes(agents)) {
    const rank = TRIAGE_ORDER.indexOf(bucketOf(a));
    if (best === null || rank < best) best = rank;
  }
  return best === null ? null : TRIAGE_ORDER[best]!;
}

/** Fresh every call so a caller re-rendering after a `setLocale()` picks up the new language —
 *  see the `useLocale()` note on every component that calls {@link triage} / {@link sectionHeaderProps}. */
function sectionMeta() {
  return {
    needs: { key: "needs", label: t("status.section.needsYou"), accent: true, dot: "bg-status-blocked" },
    ready: { key: "ready", label: t("status.section.readyUnseen"), dot: "bg-status-done" },
    working: { key: "working", label: t("status.section.working"), dot: "bg-status-working" },
    recent: { key: "recent", label: t("status.section.recent"), dot: "bg-status-idle", collapsible: true },
  } satisfies Record<TriageKey, Omit<TriageSection, "agents">>;
}

/**
 * Bucket and order a herd. Returns every section (including empty ones) in fixed display order —
 * callers drop the empties, which keeps "which sections exist" a property of this module rather
 * than something each view re-derives.
 *
 * The first three sections are pinned: they never move and never invert. `dir` reaches Recent only.
 *
 * ── A BUCKET KEEPS THE ORDER IT WAS SENT ─────────────────────────────────────
 * This buckets and it no longer SORTS. Each section used to be re-sorted by `lastActiveAt` (and
 * Recent by `lastSeenAt`), so a row moved under your thumb every time an agent took a turn: the pane
 * you were reaching for was somewhere else by the time you got there, and the list you learned this
 * morning was a different list this afternoon. The bridge already sends one stable order — space,
 * then tab, then the pane's position in its tab, never status (bridge/state-engine.ts) — and that is
 * the multiplexer's own arrangement, the one the operator made. Within a bucket, panes therefore
 * read in the order they sit on the desk.
 *
 * `dir` still reverses Recent, because that one is the operator asking, not the clock deciding.
 * "When did I last touch this" has not gone anywhere: it is on the row, as its time.
 */
export function triage(agents: readonly AgentView[], dir: RecentDir = "newest"): TriageSection[] {
  const needs: AgentView[] = [];
  const ready: AgentView[] = [];
  const working: AgentView[] = [];
  const recent: AgentView[] = [];

  const into = { needs, ready, working, recent };
  for (const a of realAgentPanes(agents)) into[bucketOf(a)].push(a);

  if (dir === "oldest") recent.reverse();

  const meta = sectionMeta();
  return [
    { ...meta.needs, agents: needs },
    { ...meta.ready, agents: ready },
    { ...meta.working, agents: working },
    { ...meta.recent, agents: recent },
  ];
}

/** The other direction — for the toggle. */
export function flipDir(dir: RecentDir): RecentDir {
  return dir === "newest" ? "oldest" : "newest";
}

/** Statuses that put an agent in an attention section (so a caller can tint a row without
 *  re-deriving the rule). */
export function isAttention(status: AgentStatus): boolean {
  return status === "blocked";
}
