// The blocks of a session stream: user turns, replies, thinking, notices and tool cards.
//
// These draw a session as the agent's own record has it (`lib/chat-items.ts`), which is the half of
// Chat that a journal can feed. They came out of the session-stream prototype, where they were built
// against THESE primitives from the start — `MarkdownText` for agent prose, `DiffView` for a diff,
// `mirror-space` for command output, `OneOf` for every reserved slot — so the move changed the
// address and not the drawing.
//
// ── WHAT A CARD CANNOT DO ON ITS OWN, AND THE SLOT THAT SAYS SO ──────────────
// A card may have something waiting on it: a permission dialog, a question. Collie has no channel
// that can say so. A session log records that a dialog was ANSWERED, never that one is open, so file
// mode emits no such event and there is no collie code path that could fill it. The card therefore
// carries a {@link CardWaiting} SLOT that a host fills, and collie declares no `Ask`, no `Answer`
// and no channel: a seam with no caller is a guess (ADR 0073 point 8), and the first real dialog
// channel deserves to shape its own types rather than inherit a prototype's.
//
// The one filler there is says only where to look, never what to ask. A question tool call
// (`kind: "question"`) draws what it asked and, once answered, what was chosen; while it waits, the
// dock below the stream already holds the pane's own dialog as tappable options, and
// `lib/question-waiting.ts` fills the slot's `note` with a line saying so, when the join is exact.
// The options on the card are therefore never buttons: answering lives in one place.
//
// ── TRANSLATED, SINCE THE SCREEN THAT MOUNTS THEM LANDED ────────────────────
// M41/10 left the copy here as English literals on purpose: nothing rendered these, so no operator
// could read a word of them. M41/11 mounts them (`components/session-stream.tsx`) and pays the debt
// it named — every string below is a `t()` key with an entry in all seven catalogues.
//
// EVERY COMPONENT HERE THAT CALLS `t()` ALSO CALLS `useLocale()`. That is the repo rule (CLAUDE.md
// → Frontend data layer) and it is load bearing twice over: `t()` reads a module store at call
// time, so a component needs a reason to render again when the answer changes — and two of these
// are `memo`, so a parent re-rendering is not that reason. What a card DRAWS is still never
// translated: a path, a command, a query, a URL, a sub-agent's name, a tool's own name and a
// harness's own name are the agent's words or the machine's, and they go through as they arrived.

import { createContext, memo, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { DiffView, TokenLine, useSyntaxTokens } from "@/components/changes-view";
import { JournalImage } from "@/components/journal-image";
import { isPlainClick, useFileLinks } from "@/components/file-links";
import { MarkdownText } from "@/components/markdown-text";
import { MIRROR_INVERT, MIRROR_SPACE } from "@/components/mirror-space";
import { StatusDot } from "@/components/status-badge";
import { TrickAnswerRow, useAnsweredTrickCard } from "@/components/trick-answer-row";
import { WalkyCard } from "@/components/walky-card";
import { WalkyIds } from "@/components/walky-id-chip";
import { useWalkyLive, useWalkyLog, useWalkyReads, useWalkySelf } from "@/components/walky-log";
import { sentTargetWords } from "@/components/walky-name-chip";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Collapse } from "@/components/ui/collapse";
import { CopyableBlock } from "@/components/ui/copyable-block";
import { DividedLine } from "@/components/ui/divided-line";
import { OneOf } from "@/components/ui/one-of";
import { SectionLabel } from "@/components/ui/section-label";
import { useLocale } from "@/hooks/use-locale";
import { isProgressLine, type ChatItem, type ChatToolCall, type ChatToolStatus } from "@/lib/chat-items";
import { useChatLook, type ChatLook } from "@/lib/chat-look";
import { findFilePaths } from "@/lib/file-paths";
import type { PendingState } from "@/lib/durable-pending";
import { clockTime, clockTimeOf } from "@/lib/format";
import { t, tn, type PluralKey } from "@/lib/i18n";
import { useViewTurnText } from "@/lib/agent-view/store";
import { useScope } from "@/lib/session";
import {
  directionOf,
  parseWalkyCommand,
  resultId,
  shellLineOf,
  stateWord,
  standingOf,
  type EnvelopeHeader,
  type WalkyCommand,
  type WalkyRow,
} from "@/lib/walky";
import type { Hunk, ToolQuestion } from "@/lib/types";
import type { DiffRow } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { FOCUS_RING, HOVER_FILL } from "@/components/ui/button";
import { USER_WELL, USER_WELL_HUG, USER_WELL_META, USER_WELL_TEXT, USER_WELL_TIME } from "@/components/user-well";
import { Icon } from "@/components/icons/icon";
import type { IconKey } from "@/components/icons/keys";

/**
 * How a harness spells its own name. Its own word, so it never goes through a dictionary.
 *
 * A `Map` rather than an object, because the caller's key is any string Herdr reported and a lookup
 * that has to widen its own table to accept one is a table that has stopped saying anything
 * (agent-icon-data.ts does the same, for the same reason).
 */
const HARNESS_LABELS = new Map([
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["opencode", "opencode"],
  ["pi", "pi"],
  ["antigravity", "Antigravity"],
  ["agy", "Antigravity"],
  ["grok", "Grok"],
  ["hermes", "Hermes Agent"],
  ["muse", "Muse"],
  ["kiro", "Kiro"],
  ["dsh-tui", "dsh-TUI"],
]);

/** The harness's own name for itself, or the key back when nobody has taught us one. */
export function harnessLabel(harness: string): string {
  return HARNESS_LABELS.get(harness) ?? harness;
}

// ---------- the host's slot ----------

/**
 * What a HOST has waiting on one tool card, and what it leaves behind when that is gone.
 *
 * Collie fills none of these, and that is the point: the ask path is ABSENT here rather than
 * dormant. A host that holds a live dialog channel supplies `id` and `body` while it waits, and
 * `note` in their place afterwards; the card owns the glide between the two so the blocks around it
 * never jump (DESIGN.md §11, hard rule 1).
 */
export interface CardWaiting {
  /** Names the waiting thing, for the `data-waiting` anchor a host scrolls to. */
  id?: string;
  /** Drawn on the card while it waits. The host owns its chrome; the card owns the glide. */
  body?: ReactNode;
  /** One line drawn in `body`'s place as it leaves, for a close the reader did not cause. */
  note?: string;
}

/**
 * Per item id, what a host has waiting on that item's card. Empty everywhere in collie.
 *
 * A context rather than a prop because {@link ToolGroup} renders its own {@link ItemView}s, so a
 * prop would have to be threaded through a component whose job has nothing to do with it.
 */
export const CardWaitingCtx = createContext<Record<string, CardWaiting>>({});

/** The card's and the sheet's title: "Agent · {agent}" with a name, plain "Agent" without one. */
export function agentLabel(agent: string | undefined): string {
  return agent === undefined ? t("chat.card.agentPlain") : t("chat.card.agent", { agent });
}

/** What the subagent bottom sheet needs when a `task` card is tapped. */
export interface SubagentTarget {
  readonly cardKey: string;
  /** Absent when the call named no agent type and no model; the card then reads plain "Agent". */
  readonly agent?: string;
  readonly summary: string;
  readonly agentId?: string;
  readonly status: ChatToolStatus;
  readonly output?: string;
  /** The bridge kept only the start of `output`. */
  readonly outputTruncated?: boolean;
}

export interface SubagentSheetHandle {
  readonly activeCardKey: string | null;
  readonly open: (target: SubagentTarget) => void;
  readonly sync: (target: SubagentTarget) => void;
}

/** Supplied by `SubagentSheet` on the pane route; `null` in unit tests that mount `ToolCard` bare. */
export const SubagentSheetCtx = createContext<SubagentSheetHandle | null>(null);

// ---------- items ----------

/**
 * A step that is never folded: a delegated agent call, a question the agent put to the person, and
 * the agent's own walky talky `send` or `reply` (its card carries the sent message and its receipt).
 * `groupRuns` splits a run around it, and the stream draws it as a card even while tool calls are off.
 *
 * The walky test is `parseWalkyCommand`, the same parser `ToolCard` uses to pick its card, so the
 * step that draws as a walky card is the step that stands alone. `who`, `status` and `inbox` stay
 * ordinary commands: a received message has its own card already.
 */
export function standsAlone(item: ChatItem): boolean {
  if (item.kind !== "tool") return false;
  // A picture the call returned is the reason to look at it, so it never folds out of sight.
  if (item.image !== undefined) return true;
  if (item.tool.kind === "task" || item.tool.kind === "question") return true;
  const line = shellLineOf(item.tool);
  const walky = line === null ? null : parseWalkyCommand(line);
  return walky?.verb === "send" || walky?.verb === "reply";
}

/**
 * Split the stream into single items and runs of consecutive tool items.
 *
 * `minRun` is where a run becomes a fold. Three by default: two steps side by side read as two
 * things that happened, and folding them buys a line and costs a tap.
 *
 * ONE means every step folds, including a lone one, and that is how "tool calls off" is drawn
 * (Settings → Look and feel). The stream then carries one summary line where the cards were, which is
 * the same treatment collie's History page gives a turn's steps — one idea, one look, two surfaces.
 *
 * AN AGENT CALL AND A QUESTION NEVER JOIN A FOLD. A delegated `task` carries a summary and, later,
 * a report the person came for (its card opens the subagent sheet), and a `question` is an event
 * the person must see. Folded in with 18 commands both were out of sight, and the fold's label did
 * not count the agent. Each stands alone and splits the run around it: the steps before it fold
 * as one group (or stand as single cards, by `minRun`), then the card, then the steps after it.
 */
export function groupRuns(items: ChatItem[], minRun = 3): ChatItem[][] {
  const out: ChatItem[][] = [];
  let run: ChatItem[] = [];
  const flush = () => {
    if (run.length >= minRun) out.push(run);
    else for (const i of run) out.push([i]);
    run = [];
  };
  for (const item of items) {
    if (standsAlone(item)) {
      flush();
      out.push([item]);
    } else if (item.kind === "tool" || (item.kind === "thinking" && !isProgressLine(item))) run.push(item);
    else {
      flush();
      out.push([item]);
    }
  }
  flush();
  return out;
}

/** A live run shows only its newest steps; the rest wait behind one tap. */
export const LIVE_TAIL = 6;

/** Chat look D (lib/chat-look.ts): a fold row's edge. Reserved in every word, so only its colour changes. */
function foldEdge(steps: ChatLook["steps"]): string {
  return steps === "today" ? "rounded-md border border-border" : "rounded-md border border-transparent";
}

/** Chat look D: the folded run's one row. `today` is the string the row has always worn. */
const FOLDED_RUN = {
  today: "rounded-md border border-border",
  quiet: "rounded-md border border-transparent",
  ground: "rounded-md border border-transparent bg-muted/40",
  // Square, because a left accent is never drawn with a rounded corner.
  rail: "rounded-none border border-transparent border-l-rule",
} as const;

/** Chat look D: an open run's frame. */
const OPEN_RUN = {
  today: "flex flex-col gap-1.5",
  quiet: "flex flex-col gap-1.5",
  ground: "flex flex-col divide-y divide-border rounded-md bg-muted/40",
  rail: "flex flex-col gap-1.5 border-l border-rule pl-2",
} as const;

/**
 * True inside an open run. A card there drops its own frame under Chat look D's `ground` and `rail`, so the
 * run reads as one thing rather than a stack of boxes. Outside a run a card keeps its frame in every word.
 */
const InRunCtx = createContext(false);

/** The classes a card adds to drop its frame inside a run, or false where it keeps it. */
function useRunFrame(): string | false {
  const inRun = useContext(InRunCtx);
  const steps = useChatLook().steps;
  return inRun && (steps === "ground" || steps === "rail") && "border-transparent bg-transparent shadow-none";
}

/**
 * A full-width fold row: the 44px tap floor as a drawn box (DESIGN.md §6), muted small chrome text,
 * the same shape as the pane's own "Show entire history" row (agent-chat.tsx).
 */
const FOLD_ROW =
  `flex min-h-11 w-full min-w-0 items-center justify-center gap-1.5 px-3 text-xs font-medium text-muted-foreground transition-colors active:bg-muted ${FOCUS_RING} ${HOVER_FILL}`;

export const ToolGroup = memo(
  function ToolGroup({ items, liveOpens = true }: { items: ChatItem[]; liveOpens?: boolean }) {
    useLocale();
    const steps = useChatLook().steps;
    const waiting = useContext(CardWaitingCtx);
    // A RUNNING STEP OPENS ITS OWN RUN, UNLESS THE READER SAID NOT TO.
    //
    // `liveOpens` is Settings → Look and feel's "Tool calls", threaded down. Off, it was honoured only
    // by `groupRuns(items, 1)` — which decides GROUPING, not whether a group draws open — so a run
    // with a step still running opened itself anyway, and `held` below then latched it open for
    // good. In a live session almost every run is running at some point, so "off" folded nothing:
    // reported 2026-09-30 against a thread of full Run cards with the setting off.
    //
    // A tap still opens any run. The reader asking for one is a different act from a tool asking
    // for itself, and only the second one is refused here.
    const live = liveOpens && items.some((i) => (i.kind === "tool" && i.status === "running") || waiting[i.id]);
    const [open, setOpen] = useState(false);
    // A run that was live on screen keeps its live layout once it finishes. Folding it the moment
    // its last step is done (the step the reader just allowed, say) would pull the card out from
    // under the eye: a state change may repaint, not re-lay-out (DESIGN.md §2). A run that was
    // already finished when the page drew it opens folded, as before.
    const [held, setHeld] = useState(false);
    if (live && !held) setHeld(true);
    const tools = items.filter((i): i is Extract<ChatItem, { kind: "tool" }> => i.kind === "tool");
    // `step`, not `t` — `t` is the translator in this file now.
    const count = (k: string) => tools.filter((step) => step.tool.kind === k).length;
    // Each kind is counted on its own and read through `tn()`, so every part of the summary is a
    // whole noun phrase in its own language rather than a number glued to a word.
    const parts: readonly (readonly [number, PluralKey])[] = [
      [count("execute"), "chat.run.commands"],
      [count("edit"), "chat.run.edits"],
      [count("read"), "chat.run.reads"],
      [count("search") + count("fetch"), "chat.run.searches"],
      [count("task"), "chat.run.agents"],
      [count("other") + count("plan") + count("question") + count("delete") + count("move"), "chat.run.others"],
    ];
    const summary = parts
      .filter(([n]) => n > 0)
      .map(([n, key]) => tn(key, n))
      .join(", ");
    const failed = tools.filter((step) => step.status === "failed" || step.status === "denied").length;
    // `held` is READ through `liveOpens` rather than cleared by it: turning tool calls off must fold
    // a run that latched open while they were on, and a stale `true` behind a false gate says that
    // without a second state write during render.
    if (open || live || (held && liveOpens)) {
      const firstWaiting = items.findIndex((i) => waiting[i.id]);
      const start = open
        ? 0
        : Math.max(0, Math.min(items.length - LIVE_TAIL, firstWaiting >= 0 ? firstWaiting : items.length));
      return (
        <div className={OPEN_RUN[steps]}>
          {open ? (
            <button
              type="button"
              aria-expanded
              className={cn(FOLD_ROW, "justify-start", foldEdge(steps))}
              onClick={() => setOpen(false)}
            >
              <Icon name="disclosure" className="size-3.5 shrink-0 rotate-90" />
              <span className="min-w-0 truncate">{summary}</span>
            </button>
          ) : (
            start > 0 && (
              <button
                type="button"
                aria-expanded={false}
                className={cn(FOLD_ROW, "justify-start", foldEdge(steps))}
                onClick={() => setOpen(true)}
              >
                <Icon name="disclosure" className="size-3.5 shrink-0" />
                {/* `tabular-nums` on the whole run rather than on one span: the sentence is one
                    message now, and every number in it (the count and the summary's own) steps. */}
                <span className="min-w-0 truncate tabular-nums">{tn("chat.run.earlier", start, { summary })}</span>
              </button>
            )
          )}
          <InRunCtx.Provider value>
            {items.slice(start).map((i) => (
              <ItemView key={i.id} item={i} />
            ))}
          </InRunCtx.Provider>
        </div>
      );
    }
    const last = tools[tools.length - 1];
    const step = last ? stepLine(last.tool) : null;
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className={`flex min-h-11 w-full min-w-0 flex-col justify-center gap-0.5 ${FOLDED_RUN[steps]} px-3 py-1.5 text-left transition-colors active:bg-muted ${FOCUS_RING} ${HOVER_FILL}`}
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Icon name="disclosure" className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{summary}</span>
          {failed > 0 && <BadBadge>{tn("chat.run.failed", failed)}</BadBadge>}
        </span>
        {step && (
          <span className="flex min-w-0 items-baseline gap-1.5 pl-5 text-xs text-muted-foreground">
            {step.verb && <span className="shrink-0">{step.verb}</span>}
            <span className={cn("min-w-0 truncate", step.mono ? "font-mono text-[11px] [font-variant-ligatures:none]" : "font-content")}>
              {step.subject}
            </span>
          </span>
        )}
      </button>
    );
  },
  // The waiting slot arrives through a context, and a context change re-renders its consumers
  // whatever this says, so the comparator only has to answer for the items — and for `liveOpens`,
  // which is a prop, and which a comparator that ignored it would pin to whatever it was on mount.
  (a, b) =>
    a.liveOpens === b.liveOpens &&
    a.items.length === b.items.length &&
    a.items.every((x, k) => x === b.items[k]),
);

/**
 * One step in a few words: a verb in chrome type and the subject it acted on.
 *
 * `mono` says which face the subject wears — a path, a command or a query is mono, and a sentence an
 * agent wrote is prose (DESIGN.md §5).
 */
export interface StepLine {
  verb: string;
  subject: string;
  mono: boolean;
}

/** One step, in a few words, for a folded run and for a host's own chrome. */
export function stepLine(call: ChatToolCall): StepLine {
  switch (call.kind) {
    case "edit":
      return { verb: t(call.created ? "chat.step.created" : "chat.step.edited"), subject: shortPath(call.path), mono: true };
    case "execute":
      return call.description
        ? { verb: "", subject: call.description, mono: false }
        : { verb: "$", subject: call.command.split("\n")[0]!, mono: true };
    case "read":
      return { verb: t("chat.step.read"), subject: shortPath(call.path), mono: true };
    case "search":
      return { verb: t("chat.step.searched"), subject: call.query, mono: true };
    case "fetch":
      return { verb: t("chat.step.fetched"), subject: call.url, mono: true };
    // A sub-agent's name and a tool's own name are the harness's vocabulary, never a dictionary's.
    case "task":
      return { verb: call.agent === undefined ? `${t("chat.card.agentPlain")}:` : `${call.agent}:`, subject: call.summary, mono: false };
    // The plan's label is Collie's word; the count is two numbers and needs no translation.
    case "plan":
      return { verb: t("chat.card.plan"), subject: planCount(call), mono: false };
    case "question":
    case "other":
      return { verb: `${call.name}:`, subject: call.summary.split("\n")[0] ?? "", mono: false };
    case "delete":
      return { verb: t("chat.step.deleted"), subject: shortPath(call.path), mono: true };
    case "move":
      return { verb: t("chat.step.moved"), subject: shortPath(call.path), mono: true };
  }
}

/** Agent prose: MarkdownText wears `font-content`, never the app face (DESIGN.md §5). */
function Speech({ text, partial }: { text: string; partial: boolean }) {
  return <Growing partial={partial}><MarkdownText text={text} stretches /></Growing>;
}

/**
 * A progress line the agent printed to the person: speech, so never behind a fold, but quieter than a reply. Muted
 * ink at the stream's text size, behind a small dot, as the terminal sets it apart with its own `●`.
 */
function ProgressLine({ text, partial }: { text: string; partial: boolean }) {
  return (
    <Growing partial={partial}>
      <div data-progress-line="true" className="flex gap-2.5">
        <span aria-hidden="true" className="mt-[0.6em] size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
        <MarkdownText text={text} className="min-w-0 flex-1 text-muted-foreground" />
      </div>
    </Growing>
  );
}

/** A recap the harness wrote to the person when they came back to the session: muted, under its own label. */
function Recap({ text }: { text: string }) {
  return (
    <div data-recap="true" className="flex flex-col">
      <SectionLabel placement="above">
        <span aria-hidden="true">※ </span>
        {t("chat.card.recap")}
      </SectionLabel>
      <MarkdownText text={text} className="text-muted-foreground" />
    </div>
  );
}

export const ItemView = memo(function ItemView({ item }: { item: ChatItem }) {
  useLocale();
  const waiting = useContext(CardWaitingCtx)[item.id];
  switch (item.kind) {
    case "user":
      // A turn that opens with an envelope header is a CLAIM to be a message; only the pane's own log
      // can make it one. The other user turns never subscribe to the log, so a poll redraws none of them.
      // A turn the bridge typed for an agent view carries Collie's head and tail around the person's words:
      // drawn without them, and only on a turn the bridge marks as sent through the view (display only).
      return item.walky === undefined ? <ViewUserTurn text={item.text} ts={item.ts} /> : <EnvelopeTurn text={item.text} ts={item.ts} header={item.walky} />;
    case "reply":
      if (item.recap === true) return <Recap text={item.text} />;
      return <Speech text={item.text} partial={item.partial === true} />;
    case "thinking":
      // A progress line the agent printed to the person is speech, not behind a fold, but quieter than a reply.
      if (isProgressLine(item)) return <ProgressLine text={item.text} partial={item.partial === true} />;
      return (
        <Disclosure label={t("chat.card.thinking")} icon="disclosure">
          {() => (
            <Growing partial={item.partial === true}>
              <MarkdownText text={item.text} className="px-5 pb-1 italic text-muted-foreground" />
            </Growing>
          )}
        </Disclosure>
      );
    case "notice":
      return <Notice item={item} />;
    case "compacted":
      return <Compacted item={item} />;
    case "image":
      return <ChatImage url={item.url} alt={t("transcript.attachmentAlt")} />;
    case "tool":
      if (item.image === undefined) return <ToolCard tool={item.tool} status={item.status} waiting={waiting} callId={item.id} />;
      return (
        <div className="flex flex-col gap-1.5">
          <ToolCard tool={item.tool} status={item.status} waiting={waiting} callId={item.id} />
          <ChatImage url={item.image} alt={t("transcript.toolImageAlt")} />
        </div>
      );
  }
});

function ChatImage({ url, alt }: { url: string; alt: string }) {
  const scope = useScope();
  return (
    <div className="min-w-0">
      <JournalImage ref_={url} alt={alt} scope={scope} />
    </div>
  );
}

/**
 * A text the program is still writing (WIRE.md 7.15): `data-partial` makes the stylesheet put a cursor at the end of its
 * last block (`.stream-grow` in index.css), and `aria-busy` tells a reader the text is not final. The cursor is a
 * pseudo-element after the last block's own text, so it adds no row, and its going when the last version arrives moves
 * nothing (DESIGN.md §2). A finished text is drawn exactly as it always was: no wrapper attribute changes its box.
 */
function Growing({ partial, children }: { partial: boolean; children: ReactNode }) {
  if (!partial) return <>{children}</>;
  return (
    <div data-partial="true" aria-busy="true" className="stream-grow">
      {children}
    </div>
  );
}

/** A machine note longer than this, or on more than one line, folds. Shorter ones are a status line. */
const NOTICE_FOLD_CHARS = 160;

/**
 * A notice, set apart from speech. A machine note can be a pasted skill or reminder, so a long one
 * folds behind its label, left-aligned like every other block of prose; a short one stays a centred
 * status line.
 */
function Notice({ item }: { item: Extract<ChatItem, { kind: "notice" }> }) {
  const divided = useChatLook().quiet === "divided";
  const folds = item.note === true && (item.text.length > NOTICE_FOLD_CHARS || item.text.includes("\n"));
  if (!folds && divided) return <DividedLine partial={item.partial === true}>{item.text}</DividedLine>;
  if (!folds) {
    return (
      <p data-partial={item.partial === true ? "true" : undefined} className="py-1 text-center text-xs text-muted-foreground">
        {item.text}
      </p>
    );
  }
  return (
    <Disclosure label={t("transcript.systemLabel")} icon="disclosure">
      {() => <MarkdownText text={item.text} className="px-5 pb-1 text-sm text-muted-foreground" />}
    </Disclosure>
  );
}

/**
 * A compaction. Claude Code draws one rule and a label; so does this, and the recap behind it is
 * the reader's to ask for (Settings → Look and feel). With the recap withheld there is no text to
 * build, only the marker. With it, the recap folds behind the same label and its body enters the
 * DOM only while open.
 */
function Compacted({ item }: { item: Extract<ChatItem, { kind: "compacted" }> }) {
  const divided = useChatLook().quiet === "divided";
  if (item.text === undefined && divided) {
    return (
      <DividedLine>
        {t("transcript.summaryLabel")}
        {item.ts && ` · ${clockTimeOf(item.ts)}`}
      </DividedLine>
    );
  }
  if (item.text === undefined) {
    return (
      <p className="py-1 text-center text-xs text-muted-foreground">
        {t("transcript.summaryLabel")}
        {item.ts && ` · ${clockTimeOf(item.ts)}`}
      </p>
    );
  }
  const text = item.text;
  return (
    <Disclosure label={t("transcript.summaryLabel")} icon="disclosure">
      {() => <MarkdownText text={text} className="px-5 pb-1 text-sm text-muted-foreground" />}
    </Disclosure>
  );
}

/**
 * A person's turn in the stream that may be a line the bridge typed for an agent view: the head and the
 * tail come off for display only, and only when the line is one the bridge lists as sent through a view
 * (lib/agent-view/store.ts `useViewTurnText`). Any other turn draws as it was typed.
 */
function ViewUserTurn({ text, ts }: { text: string; ts?: string }) {
  const shown = useViewTurnText(text);
  return ts === undefined ? <UserTurn text={shown} /> : <UserTurn text={shown} ts={ts} />;
}

/**
 * The reader's own turn, as collie's transcript draws one (transcript-view.tsx): a bordered well
 * with a "You" caption. The caption is chrome; the words are content (`font-content`, §5).
 *
 * ── AND IT IS THE ONE THING ON THE PAGE WITH A COLOUR ──
 * A `bg-muted/50` well was a grey box in a column of grey boxes: a reader scrolling back for "what
 * did I actually ask" had to READ each block to find their own. The wash is `status-working`, the
 * brand's orange, so the reader's own turns are findable at a glance and at arm's length.
 *
 * ORANGE AND NOT THE INFO BLUE, which was the first cut. Inline code wears that blue now
 * (markdown-text.tsx), and History draws Markdown inside a user turn, so a chip would have landed
 * on a ground of its own hue and had only its edge left to separate it. Two colours, two jobs: the
 * blue is "this is literal", the orange is "this is yours".
 */
export function UserTurn({ text, ts, pending, pendingAt, notInLog = false, clamp = false }: { text: string; ts?: string; pending?: PendingState; pendingAt?: number; notInLog?: boolean; clamp?: boolean }) {
  const look = useChatLook().userTurn;
  const time = ts && pending === undefined ? clockTimeOf(ts) : "";
  if (look === "time-end" || look === "hug") {
    return <BareUserTurn text={text} time={time} pending={pending} pendingAt={pendingAt} notInLog={notInLog} hug={look === "hug"} clamp={clamp} />;
  }
  // Chat look B3 (lib/chat-look.ts): the well on the neutral ground, the orange left on the icon alone.
  const neutral = look === "neutral";
  return (
    <div
      data-slot={pending === undefined ? undefined : "pending-turn"}
      data-pending={pending}
      className={cn(
        neutral ? "rounded-md border border-border bg-muted px-3 py-2" : "rounded-md border border-status-working/25 bg-status-working/8 px-3 py-2",
        // A line the program has not written back yet: the same well at a lower weight, so it reads as "mine, on its way".
        pending !== undefined && "opacity-70",
      )}
    >
      <div
        className={
          neutral
            ? "mb-1 flex items-center gap-1.5 text-[11px] font-semibold label-caps text-muted-foreground"
            : "mb-1 flex items-center gap-1.5 text-[11px] font-semibold label-caps text-status-working"
        }
      >
        <Icon name="user-turn" className={neutral ? "size-3.5 text-status-working" : "size-3.5"} />
        {/* The transcript's own word for the reader, so History and Chat never disagree. */}
        {t("transcript.youLabel")}
        {time && <span className="font-normal tabular-nums opacity-80">{time}</span>}
        {/* A turn that printed a walky talky header the bridge's log does not hold: still the plain turn, with a quiet word
            beside the clock saying why it is not a card (lib/walky.ts, the cross-check). */}
        {notInLog && (
          <span data-slot="walky-not-in-log" className="font-normal normal-case tracking-normal opacity-80">
            {t("walky.card.notInLog")}
          </span>
        )}
        {/* The clock takes the slot the time takes once the program's line is here, so the swap moves nothing. */}
        {pending !== undefined && (
          <span className="flex items-center gap-1 font-normal normal-case tracking-normal opacity-80">
            <Icon name="queued" className="size-3" aria-hidden="true" />
            {pending === "sending" || pending === "sent" ? (
              <span className="sr-only">{t("durable.pending.sending")}</span>
            ) : (
              <span>{t(pending === "unconfirmed" ? "durable.pending.unconfirmed" : "durable.pending.notSent")}</span>
            )}
          </span>
        )}
      </div>
      <p className={cn("font-content whitespace-pre-wrap break-words text-sm", clamp && "line-clamp-4")}>{text}</p>
    </div>
  );
}

/**
 * A user turn whose first line is a walky talky envelope header. The header is only text an agent could
 * have printed, so the card is drawn from the pane's own log, by id (`standingOf`):
 * - the log holds the id: "Message from <label>", drawn from the LOG's row;
 * - the log was read and lacks it: the plain turn, and after ONE more read of the list that still lacks
 *   it, a quiet "no log record on this machine" beside the clock;
 * - the log could not be read: the plain turn, claiming nothing.
 *
 * WHY THE WAIT. The log row and the typed line reach the phone through two reads that need not agree
 * at the same instant, so the first poll that shows the turn may simply be early. The turn remembers
 * the read count (`useWalkyReads`, bumped by the loader per answered read) at which it first saw
 * itself absent, and marks only once the count has moved past it. A row that arrives in between turns
 * the turn into the card; a turn that goes absent again starts the wait over.
 */
function EnvelopeTurn({ text, ts, header }: { text: string; ts?: string; header: EnvelopeHeader }) {
  const standing = standingOf(useWalkyLog(), header.id);
  const self = useWalkySelf();
  const reads = useWalkyReads();
  const answeredCard = useAnsweredTrickCard(standing.standing === "held" ? standing.row : null);
  const absent = standing.standing === "absent";
  // The read count at which this turn first found itself absent, or null while it is not. Set while
  // rendering (React's "adjust state when a value changes" form) so the first absent render and the
  // note of it are the same render.
  const [absentSince, setAbsentSince] = useState<number | null>(null);
  if (absent && absentSince === null) setAbsentSince(reads);
  else if (!absent && absentSince !== null) setAbsentSince(null);
  // A held id that this pane SENT is not a message it received: a header that borrows it stays the plain turn.
  if (standing.standing === "held" && directionOf(standing.row, self) === "received") {
    // The person's tap on a trick approval card, typed into this session: one row of the card's own line, not a message card.
    if (answeredCard !== undefined && standing.row.kind === "operator") return <TrickAnswerRow row={standing.row} decision={answeredCard} />;
    return <WalkyCard row={standing.row} />;
  }
  return <UserTurn text={text} ts={ts} notInLog={absent && absentSince !== null && reads > absentSince} />;
}

/**
 * Chat look B1 and B2 (lib/chat-look.ts): the well with no caption row. The time, or the pending clock in its place,
 * floats at the right of the text's last line, so a short line costs no second row; a full last line pushes it under.
 * `hug` sizes the well to its text, at most 85 percent of the column, at the right.
 */
function BareUserTurn({
  text,
  time,
  pending,
  pendingAt,
  notInLog,
  hug,
  clamp,
}: {
  text: string;
  time: string;
  pending?: PendingState;
  /** When the person tapped Send: the clock takes the width the time will take, so the turn that replaces it keeps its lines (M104). */
  pendingAt?: number;
  notInLog: boolean;
  hug: boolean;
  /** At most four lines, the agent view's request block's (components/agent-view-screen.tsx). */
  clamp: boolean;
}) {
  const meta = time !== "" || notInLog || pending !== undefined;
  return (
    <div
      data-slot={pending === undefined ? undefined : "pending-turn"}
      data-pending={pending}
      className={cn(
        USER_WELL,
        hug && USER_WELL_HUG,
        pending !== undefined && "opacity-70",
      )}
    >
      {/* The caption row is gone, so the speaker is named for the screen reader alone. */}
      <span className="sr-only">{t("transcript.youLabel")}</span>
      <p className={cn(USER_WELL_TEXT, clamp && "line-clamp-4")}>
        {text}
        {meta && (
          <span className={USER_WELL_META}>
            {time && <span className={USER_WELL_TIME}>{time}</span>}
            {notInLog && (
              <span data-slot="walky-not-in-log" className="opacity-80">
                {t("walky.card.notInLog")}
              </span>
            )}
            {pending !== undefined && (
              <span className="flex items-center gap-1 opacity-80">
                {(pending === "sending" || pending === "sent") && pendingAt !== undefined ? (
                  // One cell, as wide as the time that comes in its place, the clock at its right: unseen width only.
                  <span className="grid">
                    <span aria-hidden="true" className="invisible col-start-1 row-start-1">
                      {clockTime(pendingAt)}
                    </span>
                    <span className="col-start-1 row-start-1 flex items-center justify-end">
                      <Icon name="queued" className="size-3" aria-hidden="true" />
                    </span>
                  </span>
                ) : (
                  <Icon name="queued" className="size-3" aria-hidden="true" />
                )}
                {pending === "sending" || pending === "sent" ? (
                  <span className="sr-only">{t("durable.pending.sending")}</span>
                ) : (
                  <span>{t(pending === "unconfirmed" ? "durable.pending.unconfirmed" : "durable.pending.notSent")}</span>
                )}
              </span>
            )}
          </span>
        )}
      </p>
    </div>
  );
}

/** The person's own line, put in the thread when they sent it and not yet written back by the program (lib/durable-pending.ts). */
export function PendingTurn({ text, state, at }: { text: string; state: PendingState; at?: number }) {
  useLocale();
  return <UserTurn text={text} pending={state} pendingAt={at} />;
}

/**
 * A fold whose body enters the DOM only while it is open. The row is the 44px floor as a drawn box;
 * opening it is a shift the reader caused and watches (DESIGN.md §2, allowed case a).
 */
export function Disclosure({
  label,
  icon,
  children,
}: {
  label: ReactNode;
  icon: IconKey;
  children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(FOLD_ROW, "justify-start px-0")}>
        <Icon name={icon} className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        {label}
      </button>
      {open && children()}
    </div>
  );
}

// ---------- tool cards ----------

/** The red chip the status palette draws for a fault (status-badge.tsx's `blocked` chip). */
function BadBadge({ children }: { children: string }) {
  return (
    <Badge variant="outline" className="border-status-blocked/30 bg-status-blocked/15 text-status-blocked">
      {children}
    </Badge>
  );
}

/**
 * A tool's state at the end of its head row. Every state it can show is rendered in ONE grid cell
 * (`ui/one-of.tsx`), so the slot is as wide as the widest of them in every state and a card going
 * from running to done repaints and never moves its path (DESIGN.md §2, "a reserved slot").
 */
function StatusSlot({ status, exitCode }: { status: ChatToolStatus; exitCode?: number }) {
  const exit = exitCode != null && exitCode !== 0 ? t("chat.card.status.exit", { code: exitCode }) : null;
  const active =
    status === "running" ? "running" : status === "failed" || status === "denied" ? status : exit ? "exit" : null;
  return (
    <OneOf
      active={active}
      className="shrink-0 items-center justify-items-end"
      options={[
        {
          key: "running",
          node: <StatusDot status="working" live label={t("chat.card.status.running")} className="size-2.5" />,
        },
        { key: "failed", node: <BadBadge>{t("chat.card.status.failed")}</BadBadge> },
        { key: "denied", node: <BadBadge>{t("chat.card.status.denied")}</BadBadge> },
        ...(exit ? [{ key: "exit", node: <BadBadge>{exit}</BadBadge> }] : []),
      ]}
    />
  );
}

/** `done/total` for a plan's head and its folded line. */
function planCount(call: Extract<ChatToolCall, { kind: "plan" }>): string {
  return `${call.tasks.filter((x) => x.status === "done").length}/${call.tasks.length}`;
}

const KIND_ICON = {
  edit: "tool-edit",
  execute: "tool-execute",
  read: "tool-read",
  search: "tool-search",
  fetch: "tool-fetch",
  task: "tool-task",
  other: "tool-other",
  plan: "tool-plan",
  question: "tool-question",
  delete: "tool-delete",
  move: "tool-move",
} satisfies Record<ChatToolCall["kind"], IconKey>;

/** A card's head row: glyph, the kind as a chrome word, the subject, the state slot. */
function ToolHead({
  icon,
  label,
  badge,
  children,
  trailing,
  status,
  exitCode,
}: {
  icon: IconKey;
  label: string;
  /** A small word after the tool's name (the walky talky badge). */
  badge?: ReactNode;
  children?: ReactNode;
  trailing?: ReactNode;
  status: ChatToolStatus;
  exitCode?: number;
}) {
  // Chat look K (lib/chat-look.ts): the kind word in the muted ink a line row's word already wears.
  const muted = useChatLook().cardLabel === "muted";
  return (
    <div className="flex min-h-9 min-w-0 items-center gap-2 px-3 py-1.5 text-xs">
      <Icon name={icon} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={muted ? "shrink-0 font-medium text-muted-foreground" : "shrink-0 font-medium"}>{label}</span>
      {badge}
      <span className="flex min-w-0 flex-1 items-center">{children}</span>
      {trailing}
      <StatusSlot status={status} exitCode={exitCode} />
    </div>
  );
}

/** A path as collie's Changes view draws one: the folder muted, the file name in full ink, mono. */
export function PathLabel({ path, className }: { path: string; className?: string }) {
  const short = shortPath(path);
  const cut = short.lastIndexOf("/");
  return (
    <span className={cn("flex min-w-0 font-mono text-[11px]", className)} title={path}>
      {cut >= 0 && <span className="min-w-0 truncate text-muted-foreground">{short.slice(0, cut + 1)}</span>}
      <span className="max-w-full shrink-0 truncate font-medium text-foreground">{short.slice(cut + 1)}</span>
    </span>
  );
}

/**
 * A tool's path, tappable when it resolves under the Changes root and exists there (ADR 0088): an Edit, a Write or a
 * Read opens that file in Files, a Read at the first line it read. The label is the same
 * `PathLabel`, with the underline every in-app link wears; a path that resolves nowhere, or a screen
 * with no opener, draws the plain label. Never inside a button: the caller only uses it in a row
 * that is not one.
 */
function ToolPath({ path, line }: { path: string; line?: number }) {
  const open = useFileLinks();
  const target = open === null ? null : open(line === undefined ? { path } : { path, line });
  if (target === null) return <PathLabel path={path} />;
  return (
    <a
      href={target.href}
      onClick={(e) => {
        if (e.defaultPrevented || !isPlainClick(e)) return;
        e.preventDefault();
        target.onOpen();
      }}
      className="flex min-w-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <PathLabel path={path} className="[&>span]:underline [&>span]:underline-offset-2" />
    </a>
  );
}

/**
 * What a call printed, with every path in it that resolves under the Changes root and exists there
 * tappable (ADR 0088).
 * A Grep or a Glob prints the files it found, one per line, and those are the paths worth a tap. The
 * search's own folder (`where`) stays text: it sits inside a translated sentence, in a row that is
 * the output's toggle button, and a link inside a button is not a link. Line by line, so a wrapped
 * path is never joined across a break.
 */
function PathText({ text }: { text: string }) {
  const open = useFileLinks();
  const nodes = useMemo(() => {
    if (open === null) return null;
    const out: ReactNode[] = [];
    let base = 0;
    let at = 0;
    for (const row of text.split("\n")) {
      for (const f of findFilePaths(row)) {
        const target = open(f);
        if (target === null) continue;
        const start = base + f.start;
        const end = base + f.end;
        if (start > at) out.push(<WalkyIds key={`w${at}`} text={text.slice(at, start)} />);
        out.push(
          <a
            key={start}
            href={target.href}
            onClick={(e) => {
              if (e.defaultPrevented || !isPlainClick(e)) return;
              e.preventDefault();
              target.onOpen();
            }}
            className="underline underline-offset-2"
          >
            {text.slice(start, end)}
          </a>,
        );
        at = end;
      }
      base += row.length + 1;
    }
    if (out.length === 0) return null;
    if (at < text.length) out.push(<WalkyIds key={`w${at}`} text={text.slice(at)} />);
    return out;
  }, [open, text]);
  return <>{nodes ?? <WalkyIds text={text} />}</>;
}

/**
 * The host's part of a card, and the glide it arrives and leaves on.
 *
 * Both halves go through `Collapse` (DESIGN.md §11, hard rule 1), so the blocks around the card
 * glide rather than jump. The note takes the body's place as the body leaves, which is why they are
 * two collapses and not one: the two move together.
 */
function WaitingArea({ waiting, line }: { waiting?: CardWaiting; line?: boolean }) {
  const body = waiting?.body;
  const note = waiting?.note;
  return (
    <>
      <Collapse open={body !== undefined}>{body}</Collapse>
      <Collapse open={body === undefined && note !== undefined}>
        {note && (
          <p
            className={cn(
              "flex items-start gap-2 text-xs text-muted-foreground",
              line ? "px-2 pb-1.5" : "border-t border-border px-3 py-2.5",
            )}
          >
            <Icon name="tool-execute" className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0">{note}</span>
          </p>
        )}
      </Collapse>
    </>
  );
}

interface ToolCardProps {
  tool: ChatToolCall;
  status: ChatToolStatus;
  /** The chat item's id. It is the card's identity: the subagent sheet keys its state by it. */
  callId: string;
  waiting?: CardWaiting;
  preview?: boolean;
}

/** What the walky talky layer adds to a tool card: the badge is always there, the receipt line only when the log vouches for it. */
interface ToolWalky {
  receipt: string | null;
}

/**
 * The small "walky talky" word beside a tool's name, on a card that ran the walky talky CLI. It claims
 * nothing about any message: it says which command this is.
 */
function WalkyBadge() {
  return (
    <Badge variant="outline" data-slot="walky-tool-badge" className="px-1.5 py-0 text-[10px] font-medium">
      {t("walky.tool.badge")}
    </Badge>
  );
}

/** The one line a send or reply card shows, drawn from the LOG's row and in the words the composer's strip uses. */
function WalkyReceiptLine({ text, className }: { text: string; className: string }) {
  return (
    <p data-slot="walky-receipt" className={cn("text-xs text-muted-foreground", className)}>
      {text}
    </p>
  );
}

/**
 * A tool card that ran `collie walky` (the shell line STARTS with it). Everything the card says about a
 * message comes from the pane's log, never from the command's own text or its output:
 * - `send` / `reply`: the output's first line is the new message's id. If the log holds it, one receipt
 *   line: "Message to <the log's target>: <state>";
 * - `inbox <id>`: if the log holds the id, the message's card under the tool card;
 * - any other case, or an id the log lacks or could not vouch for: the plain card, plus the badge.
 */
function WalkyToolCard({ command, ...props }: ToolCardProps & { command: WalkyCommand }) {
  useLocale();
  const log = useWalkyLog();
  const self = useWalkySelf();
  const live = useWalkyLive();
  const output = "output" in props.tool ? props.tool.output : undefined;
  let receipt: string | null = null;
  let inbox: WalkyRow | null = null;
  if (command.verb === "send" || command.verb === "reply") {
    const id = resultId(output);
    const standing = id === null ? null : standingOf(log, id);
    // A line "Message to <target>" is about a message this pane sent: a row that reached this pane is not one.
    if (standing?.standing === "held" && directionOf(standing.row, self) === "sent") {
      receipt = t("walky.composer.outcome", {
        label: sentTargetWords(standing.row, live, self),
        state: stateWord(standing.row.receipt),
      });
    }
  } else if (command.verb === "inbox" && command.id !== null) {
    const standing = standingOf(log, command.id);
    // `inbox` reads a message that came in; a row this pane sent has no card to show here.
    if (standing.standing === "held" && directionOf(standing.row, self) === "received") inbox = standing.row;
  }
  const card = <ToolCardBody {...props} walky={{ receipt }} />;
  if (inbox === null) return card;
  return (
    <div className="flex flex-col gap-1.5">
      {card}
      <WalkyCard row={inbox} />
    </div>
  );
}

export function ToolCard(props: ToolCardProps) {
  const line = shellLineOf(props.tool);
  const command = line === null ? null : parseWalkyCommand(line);
  if (command === null) return <ToolCardBody {...props} />;
  return <WalkyToolCard {...props} command={command} />;
}

function ToolCardBody({
  tool,
  status,
  callId,
  waiting,
  preview,
  walky,
}: ToolCardProps & { walky?: ToolWalky }) {
  useLocale();
  const subagentSheet = useContext(SubagentSheetCtx);
  // `data-waiting` lets a host find the card of the thing it is waiting on (scroll to it, see if it
  // is on screen).
  const anchor = waiting?.id;
  // Two calls can share an agent and a summary, so the sheet keys by the item id, never by that text.
  const subagentCardKey = callId;
  const taskAgent = tool.kind === "task" ? tool.agent : undefined;
  const taskSummary = tool.kind === "task" ? tool.summary : "";
  const taskAgentId = tool.kind === "task" ? tool.agentId : undefined;
  const taskOutput = tool.kind === "task" ? tool.output : undefined;
  const taskOutputTruncated = tool.kind === "task" && tool.outputTruncated === true;
  const isActiveSubagent =
    tool.kind === "task" && subagentSheet !== null && subagentSheet.activeCardKey === subagentCardKey;
  const syncSubagent = subagentSheet?.sync;
  useEffect(() => {
    if (!isActiveSubagent || syncSubagent === undefined) return;
    syncSubagent({
      cardKey: subagentCardKey,
      agent: taskAgent,
      summary: taskSummary,
      agentId: taskAgentId,
      status,
      output: taskOutput,
      outputTruncated: taskOutputTruncated,
    });
  }, [isActiveSubagent, syncSubagent, subagentCardKey, taskAgent, taskSummary, taskAgentId, status, taskOutput, taskOutputTruncated]);
  // A card waiting on the reader recolours the edge it always has (DESIGN.md §2): the border is in
  // every card's base, so the body arriving changes paint, not the box.
  const frame = useRunFrame();
  const held = waiting?.body !== undefined && "border-status-blocked";
  switch (tool.kind) {
    case "edit":
      return (
        <Card data-waiting={anchor} className={cn("gap-0 py-0", frame, held)}>
          <ToolHead
            icon={tool.created ? "tool-create-file" : "tool-edit"}
            label={t(tool.created ? "chat.card.create" : "chat.card.edit")}
            status={status}
            trailing={
              <span className="shrink-0 font-mono text-xs tabular-nums">
                <span className="text-status-done">+{tool.added}</span>{" "}
                <span className="text-status-blocked">−{tool.removed}</span>
              </span>
            }
          >
            <ToolPath path={tool.path} />
          </ToolHead>
          {tool.diff && tool.diff.length > 0 && (
            <CopyableBlock text={tool.diff.map((hunk) => [hunk.header, ...hunk.lines].join("\n")).join("\n")}>
              <HunkDiff hunks={tool.diff} path={tool.path} limit={preview ? 30 : 16} />
            </CopyableBlock>
          )}
          <WaitingArea waiting={waiting} />
        </Card>
      );
    case "execute":
      return (
        <Card data-waiting={anchor} className={cn("gap-0 py-0", frame, held)}>
          <ToolHead
            icon="tool-execute"
            label={t("chat.card.run")}
            badge={walky && <WalkyBadge />}
            status={status}
            exitCode={tool.exitCode}
          >
            {tool.background && (
              <Badge variant="outline" className="mr-1.5 shrink-0 text-muted-foreground">
                {t("chat.card.background")}
              </Badge>
            )}
            {tool.description && (
              <span className="font-content min-w-0 truncate text-muted-foreground">{tool.description}</span>
            )}
          </ToolHead>
          {walky?.receipt != null && <WalkyReceiptLine text={walky.receipt} className="px-3 pb-1.5" />}
          <CommandBlock command={tool.command} output={tool.output} truncated={tool.outputTruncated} preview={preview} />
          <WaitingArea waiting={waiting} />
        </Card>
      );
    case "read":
      return (
        <LineTool anchor={anchor} icon="tool-read" label={t("chat.card.read")} status={status} waiting={waiting}>
          <ToolPath path={tool.path} line={tool.range?.[0]} />
          {tool.range && (
            <span className="shrink-0 pl-1.5 text-muted-foreground tabular-nums">
              {t("chat.card.lines", { from: tool.range[0], to: tool.range[1] })}
            </span>
          )}
        </LineTool>
      );
    case "plan":
      return <PlanTool call={tool} status={status} anchor={anchor} held={cn(frame, held) || false} />;
    case "question":
      return <QuestionTool call={tool} status={status} waiting={waiting} anchor={anchor} held={cn(frame, held) || false} />;
    case "search":
    case "fetch":
    case "task":
    case "other":
    case "delete":
    case "move": {
      // `tool.name` is the tool's own name, reported by the harness — the one label here that is
      // not Collie's word and therefore not a key.
      const label =
        tool.kind === "search"
          ? t("chat.card.search")
          : tool.kind === "fetch"
            ? t("chat.card.fetch")
            : tool.kind === "task"
              ? agentLabel(tool.agent)
              : tool.kind === "other"
                ? tool.name
                : tool.kind === "delete"
                  ? t("chat.card.delete")
                  : t("chat.card.move");
      const output = "output" in tool ? tool.output : undefined;
      const truncated = "outputTruncated" in tool && tool.outputTruncated === true;
      // What an agent or a machine wrote: a query, a URL or a path is mono; a summary is prose, so
      // it wears the content face (DESIGN.md §5).
      const subject =
        tool.kind === "search" ? (
          // The query is what was searched, so it keeps its width; the folder gives way first.
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="max-w-[70%] shrink-0 truncate font-mono text-[11px] [font-variant-ligatures:none]">{tool.query}</span>
            {tool.where && (
              <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                {t("chat.card.searchIn", { where: shortPath(tool.where) })}
              </span>
            )}
          </span>
        ) : tool.kind === "fetch" ? (
          <span className="min-w-0 truncate font-mono text-[11px] [font-variant-ligatures:none]">{tool.url}</span>
        ) : tool.kind === "delete" ? (
          <PathLabel path={tool.path} />
        ) : tool.kind === "move" ? (
          <span className="min-w-0 truncate font-mono text-[11px]">
            {shortPath(tool.path)} → {shortPath(tool.to ?? "")}
          </span>
        ) : !("summary" in tool) || tool.summary.includes("\n") ? null : (
          <span
            className={cn(
              "font-content min-w-0 truncate text-muted-foreground",
              tool.kind === "other" && tool.quiet && "opacity-60",
            )}
          >
            {tool.summary}
          </span>
        );
      const body = (tool.kind === "task" || tool.kind === "other") && tool.summary.includes("\n") ? tool.summary : null;
      const onTap =
        tool.kind === "task" &&
        subagentSheet !== null &&
        (tool.agentId !== undefined || output !== undefined || status === "running")
          ? () =>
              subagentSheet.open({
                cardKey: subagentCardKey,
                agent: tool.agent,
                summary: tool.summary,
                agentId: tool.agentId,
                status,
                output,
                outputTruncated: truncated,
              })
          : undefined;
      return (
        <LineTool
          anchor={anchor}
          icon={KIND_ICON[tool.kind]}
          label={label}
          status={status}
          output={output}
          truncated={truncated}
          body={body}
          waiting={waiting}
          quiet={tool.kind === "other" && tool.quiet === true}
          onTap={onTap}
          badge={walky && <WalkyBadge />}
          note={walky?.receipt}
        >
          {subject}
        </LineTool>
      );
    }
  }
}

const PLAN_GLYPH = {
  pending: { icon: "plan-pending", tone: "text-muted-foreground", key: "chat.card.plan.pending" },
  in_progress: { icon: "plan-in-progress", tone: "text-status-working", key: "chat.card.plan.inProgress" },
  done: { icon: "plan-done", tone: "text-status-done", key: "chat.card.plan.done" },
  blocked: { icon: "plan-blocked", tone: "text-status-blocked", key: "chat.card.plan.blocked" },
  dropped: { icon: "plan-dropped", tone: "text-muted-foreground", key: "chat.card.plan.dropped" },
} as const;

/**
 * A task list: done/total in the head, one row per task. Every row reserves its glyph cell, so a
 * task moving from pending to done repaints the glyph and nothing moves (DESIGN.md §2); a dropped
 * task is struck through and muted. Titles are the agent's words, so they wear the content face.
 */
function PlanTool({
  call,
  status,
  anchor,
  held,
}: {
  call: Extract<ChatToolCall, { kind: "plan" }>;
  status: ChatToolStatus;
  anchor?: string;
  held: string | false;
}) {
  useLocale();
  return (
    <Card data-waiting={anchor} className={cn("gap-0 overflow-hidden py-0", held)}>
      <ToolHead
        icon="tool-plan"
        label={t("chat.card.plan")}
        status={status}
        trailing={<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{planCount(call)}</span>}
      />
      {call.tasks.length === 0 ? (
        <p className="border-t border-border px-3 py-2.5 text-xs text-muted-foreground">{t("chat.card.plan.empty")}</p>
      ) : (
        <ul data-slot="list-group" className="border-t border-border">
          {call.tasks.map((task, i) => {
            const glyph = PLAN_GLYPH[task.status];
            return (
              <li key={i} data-status={task.status} className="flex items-start gap-2 px-3 py-1.5">
                <span className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
                  <Icon name={glyph.icon} role="img" aria-label={t(glyph.key)} className={cn("size-3.5", glyph.tone)} />
                </span>
                <span
                  className={cn(
                    "font-content min-w-0 whitespace-pre-wrap break-words text-sm",
                    task.status === "dropped" && "text-muted-foreground line-through",
                  )}
                >
                  {task.title}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/**
 * A question the agent put to the reader: what it asked, the options it offered and, once answered,
 * which of them were chosen. Drawn in the same `Card` frame as an edit or a command.
 *
 * Nothing here is a button. The answer is given in the dock below the stream, where the pane's own
 * dialog is drawn as tappable options (`lib/question-waiting.ts`), so a second set of buttons on the
 * card would be a second way to answer one question, and a stale one the moment the dialog moved.
 *
 * Every state is a repaint of one box (DESIGN.md §2). Each option row reserves the cell the check
 * takes, so a chosen row's text starts where an unchosen row's does. The only height that changes is
 * the one the answer itself adds: a free-text answer is a row, and it did not exist before it was
 * given.
 */
function QuestionTool({
  call,
  status,
  waiting,
  anchor,
  held,
}: {
  call: Extract<ChatToolCall, { kind: "question" }>;
  status: ChatToolStatus;
  waiting?: CardWaiting;
  anchor?: string;
  held: string | false;
}) {
  useLocale();
  const many = call.questions.length > 1;
  // One question names the card with its own header. Several cannot share one, so each names itself
  // above its text and the card keeps the generic word.
  const header = call.questions.length === 1 ? call.questions[0]?.header : undefined;
  const asking = status === "running" && waiting?.body === undefined;
  return (
    <Card data-waiting={anchor} className={cn("gap-0 overflow-hidden py-0", held)}>
      <ToolHead icon="tool-question" label={header || t("chat.tool.question")} status={status} />
      {call.questions.map((q, i) => (
        <QuestionBlock
          key={i}
          question={q}
          chosen={status === "done" ? call.answers?.[i] : undefined}
          title={many ? q.header : undefined}
        />
      ))}
      {/* The body is the host's alone. The line below is the note's own place, so a note arriving
          swaps a sentence for a sentence rather than opening a second line under the first. */}
      <WaitingArea waiting={waiting && { ...waiting, note: undefined }} />
      {(asking || status === "denied") && (
        <p className="border-t border-border px-3 py-2.5 text-xs text-muted-foreground">
          {status === "denied"
            ? t("chat.question.dismissed")
            : (waiting?.note ?? t("chat.question.waiting"))}
        </p>
      )}
    </Card>
  );
}

/** One question: its text, the multi-pick hint, and its options with the chosen ones marked. */
function QuestionBlock({
  question,
  chosen,
  title,
}: {
  question: ToolQuestion;
  chosen?: readonly string[];
  title?: string;
}) {
  const labels = new Set(question.options.map((o) => o.label));
  // A free-text answer names no option, so it is its own marked row, after the options it was not.
  const typed = chosen?.filter((c) => !labels.has(c)) ?? [];
  return (
    <div className="border-t border-border">
      <div className="flex flex-col gap-0.5 px-3 py-2.5">
        {title && <SectionLabel placement="above">{title}</SectionLabel>}
        <p className="font-content whitespace-pre-wrap break-words text-sm">{question.question}</p>
        {question.multiple && <p className="text-xs text-muted-foreground">{t("chat.question.multiple")}</p>}
      </div>
      {(question.options.length > 0 || typed.length > 0) && (
        <ul data-slot="list-group" className="border-t border-border">
          {question.options.map((o, i) => {
            const picked = chosen?.includes(o.label) === true;
            return (
              <QuestionRow
                key={i}
                label={o.label}
                description={o.description}
                picked={picked}
                muted={chosen !== undefined && !picked}
              />
            );
          })}
          {typed.map((text, i) => (
            <QuestionRow key={`typed-${i}`} label={text} picked />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One option: a reserved glyph cell, the label in body ink, the description under it in muted ink. */
function QuestionRow({
  label,
  description,
  picked,
  muted,
}: {
  label: string;
  description?: string;
  picked: boolean;
  muted?: boolean;
}) {
  return (
    <li aria-current={picked || undefined} className="flex items-start gap-2 px-3 py-1.5">
      <span aria-hidden className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
        {picked && <Icon name="selected" className="size-3.5 text-status-done" />}
      </span>
      <span className="flex min-w-0 flex-col">
        <span className={cn("font-content whitespace-pre-wrap break-words text-sm", muted && "text-muted-foreground")}>
          {label}
        </span>
        {description && (
          <span className="font-content whitespace-pre-wrap break-words text-xs text-muted-foreground">
            {description}
          </span>
        )}
      </span>
    </li>
  );
}

/**
 * A one-line tool: glyph, kind, subject. A row with output behind it is a button at the 44px floor;
 * a row with nothing to open is a plain line, so a run of reads stays dense. The edge is reserved
 * transparent in every state and recoloured while something waits on it (DESIGN.md §2).
 */
function LineTool({
  anchor,
  icon,
  label,
  status,
  output,
  truncated,
  body,
  waiting,
  quiet,
  onTap,
  badge,
  note,
  children,
}: {
  anchor?: string;
  icon: IconKey;
  label: string;
  status: ChatToolStatus;
  output?: string;
  /** The bridge kept only the start of the output, so the open row says so under it. */
  truncated?: boolean;
  body?: string | null;
  waiting?: CardWaiting;
  /** Bookkeeping (memory, phase): same row, lower contrast, so a run of them recedes. */
  quiet?: boolean;
  onTap?: () => void;
  /** A small word after the label (the walky talky badge). */
  badge?: ReactNode;
  /** One quiet line under the row (the walky talky receipt). */
  note?: string | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const interactive = onTap !== undefined || output !== undefined;
  const row = (
    <>
      <Icon name={icon} className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={cn("shrink-0 font-medium text-muted-foreground", quiet && "opacity-60")}>{label}</span>
      {badge}
      <span className="flex min-w-0 flex-1 items-center">{children}</span>
      <StatusSlot status={status} />
      {interactive && (
        <Icon
          name="disclosure"
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform",
            onTap === undefined && open && "rotate-90",
          )}
        />
      )}
    </>
  );
  return (
    <div
      data-waiting={anchor}
      data-quiet={quiet || undefined}
      className={cn("rounded-md border border-transparent", waiting?.body !== undefined && "border-status-blocked bg-card")}
    >
      {interactive ? (
        <button
          type="button"
          aria-expanded={onTap === undefined ? open : undefined}
          onClick={() => (onTap !== undefined ? onTap() : setOpen(!open))}
          className={cn("flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-xs transition-colors active:bg-muted", FOCUS_RING, HOVER_FILL)}
        >
          {row}
        </button>
      ) : (
        <div className="flex min-h-7 min-w-0 items-center gap-2 px-2 text-xs">{row}</div>
      )}
      {body && <p className="font-content whitespace-pre-wrap break-words px-2 pb-1.5 text-sm">{body}</p>}
      {note != null && <WalkyReceiptLine text={note} className="px-2 pb-1.5" />}
      {onTap === undefined && open && output !== undefined && (
        <pre className="mx-2 mb-2 max-h-80 overflow-auto rounded-md border border-border bg-background px-2 py-1.5 font-mono text-[11px] leading-snug [font-variant-ligatures:none] whitespace-pre-wrap break-words">
          <PathText text={output} />
          {truncated && <span className="text-muted-foreground">{`\n${t("transcript.outputTruncated")}`}</span>}
        </pre>
      )}
      <WaitingArea waiting={waiting} line />
    </div>
  );
}

/**
 * The command and its output in collie's mirror look: dark under every theme and inverted in light
 * (DESIGN.md §8, ADR 0002, `components/mirror-space.ts`). Inside it every colour is a dark-space
 * literal, never a token and never a `dark:` variant. The fold controls around it are app chrome.
 */
function CommandBlock({ command, output, truncated, preview }: { command: string; output?: string; truncated?: boolean; preview?: boolean }) {
  const [open, setOpen] = useState(Boolean(preview));
  const [all, setAll] = useState(false);
  const lines = output ? output.replace(/\n+$/, "").split("\n") : [];
  const TAIL = 10;
  const shown = all ? lines : lines.slice(-TAIL);
  return (
    <>
      <div className="mx-2 mb-2 rounded-md">
        <CopyableBlock text={command} label={t("copyable.command")}>
          {/* With the output open below, a one-line command is shorter than a copy icon's 44px reach,
              and the output icon's reach would take the bottom of this one; min-h-11 keeps them apart. */}
          <div className={cn("rounded-t-md px-2.5 py-2 font-mono text-[11px] leading-[1.4]", open && lines.length > 0 ? "min-h-11" : "rounded-b-md", MIRROR_SPACE, MIRROR_INVERT)}>
            <div className="line-clamp-6 whitespace-pre-wrap break-words">
              <span className="text-[#23d18b]">$</span> {command}
            </div>
          </div>
        </CopyableBlock>
        {open && lines.length > 0 && (
          <CopyableBlock text={output ?? ""} label={t("copyable.output")}>
            <pre className={cn("content-x-scroll m-0 overflow-x-auto rounded-b-md border-t border-white/10 px-2.5 py-2 font-mono text-[11px] leading-[1.4] whitespace-pre", MIRROR_SPACE, MIRROR_INVERT)}>
              <WalkyIds text={shown.join("\n")} onDark />
              {truncated && <span className="opacity-60">{`\n${t("transcript.outputTruncated")}`}</span>}
            </pre>
          </CopyableBlock>
        )}
      </div>
      {/* Output that arrives after the card is on screen (the run the reader just allowed) slides
          its fold row in through Collapse; a card drawn with its output already has it at once. */}
      <Collapse open={lines.length > 0}>
        <div className="flex border-t border-border">
          {/* `tabular-nums` rides the whole row: the line count is one message now, so there is no
              span to hang it on, and the count steps as output arrives (DESIGN.md §5). */}
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={cn(FOLD_ROW, "flex-1 tabular-nums")}
          >
            <Icon name="disclosure" className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
            {open ? t("chat.card.output.hide") : tn("chat.card.output.show", lines.length)}
          </button>
          {open && lines.length > TAIL && (
            <button
              type="button"
              onClick={() => setAll(!all)}
              className={cn(FOLD_ROW, "flex-1 border-l border-border tabular-nums")}
            >
              {all ? t("chat.card.output.showLast", { count: TAIL }) : tn("chat.card.output.showAll", lines.length)}
            </button>
          )}
        </div>
      </Collapse>
    </>
  );
}

const HUNK_HEADER = /@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@.*$/;

/** The hunks as unified-diff text for collie's DiffView, or null when a hunk has no line numbers. */
function numberedDiff(hunks: Hunk[], limit: number): string | null {
  const out: string[] = [];
  let left = limit;
  for (const h of hunks) {
    const m = HUNK_HEADER.exec(h.header);
    if (!m) return null;
    if (left <= 0) continue;
    // opencode names the file before the `@@` when an edit spans files; it stays in the row.
    const file = h.header.slice(0, m.index).trim();
    out.push(file ? `${m[0]} ${file}` : m[0]);
    const take = h.lines.slice(0, left);
    out.push(...take);
    left -= take.length;
  }
  return out.join("\n");
}

/**
 * A diff. With numbered hunks it is collie's own `DiffView` (changes-view.tsx: two gutters, the
 * +/− tints, syntax colour). Some harnesses send hunks with no line numbers (a before/after pair
 * the adapter diffed itself); DiffView needs numbers for its gutters, so those draw with the same
 * row tints and signs and no gutter, rather than with invented numbers.
 */
function HunkDiff({ hunks, path, limit }: { hunks: Hunk[]; path: string; limit: number }) {
  const [open, setOpen] = useState(false);
  const total = hunks.reduce((n, h) => n + h.lines.length, 0);
  const max = open ? total : limit;
  const text = useMemo(() => numberedDiff(hunks, max), [hunks, max]);
  return (
    <div className="overflow-hidden rounded-b-md border-t border-border">
      {text !== null ? <DiffView diff={text} path={path} /> : <PlainDiff hunks={hunks} path={path} limit={max} />}
      {/* The same sentence a command's output fold says, so one message serves both. */}
      {total > limit && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={cn(FOLD_ROW, "border-t border-border tabular-nums")}
        >
          {open ? t("chat.card.diff.less") : tn("chat.card.output.showAll", total)}
        </button>
      )}
    </div>
  );
}

const ROW_TONE = { "+": "bg-status-done/12", "-": "bg-status-blocked/12", " ": "" } as const;
const SIGN_TONE = { "+": "text-status-done", "-": "text-status-blocked", " ": "" } as const;

/** A `sign` as the row kind collie's highlighter reads. It never looks at a line number. */
const ROW_KIND = { "+": "add", "-": "del", " ": "context" } as const;

type PlainRow = { sep: true } | { sign: "+" | "-" | " "; text: string };

/**
 * A diff with no line numbers, drawn with the same row tints, the same signs and the SAME syntax
 * colour as `DiffView` above it. The gutters are the only thing missing, because they are the only
 * thing the numbers were for.
 *
 * The colour comes from collie's own `useSyntaxTokens` and `TokenLine` (changes-view.tsx), fed rows
 * this builds itself: `highlightRows` reads a row's `kind` and `text` and nothing else, so the
 * absent numbers cost nothing. Importing the hook rather than copying it is what keeps one token
 * kind on one colour wherever Collie draws a diff.
 */
function PlainDiff({ hunks, path, limit }: { hunks: Hunk[]; path: string; limit: number }) {
  const rows = useMemo<PlainRow[]>(() => {
    const out: PlainRow[] = [];
    let left = limit;
    hunks.forEach((h, k) => {
      if (left <= 0) return;
      if (k > 0) out.push({ sep: true });
      for (const l of h.lines.slice(0, left)) {
        const s = l[0];
        out.push({ sign: s === "+" || s === "-" ? s : " ", text: l.slice(1) });
      }
      left -= h.lines.length;
    });
    return out;
  }, [hunks, limit]);
  // A separator stands in for a `hunk` row, which is how the engine knows where one hunk ends: it
  // tokenizes each hunk's two sides on their own, so a gap between them must break the run.
  const diffRows = useMemo<DiffRow[]>(
    () =>
      rows.map((r) =>
        "sep" in r
          ? { kind: "hunk", header: "", oldStart: 0, newStart: 0 }
          : { kind: ROW_KIND[r.sign], oldNo: null, newNo: null, text: r.text },
      ),
    [rows],
  );
  const syntax = useSyntaxTokens(diffRows, path);
  return (
    <div className="font-mono text-xs leading-5 [font-variant-ligatures:none]">
      {rows.map((r, i) =>
        "sep" in r ? (
          <div key={i} className="border-y border-border px-3 py-1 text-muted-foreground">
            ⋯
          </div>
        ) : (
          <div key={i} className={cn("flex pl-1", ROW_TONE[r.sign])}>
            <span aria-hidden className={cn("w-[2ch] shrink-0 select-none text-center", SIGN_TONE[r.sign])}>
              {r.sign === "-" ? "−" : r.sign}
            </span>
            <span className="min-w-0 flex-1 pr-3 wrap-anywhere whitespace-pre-wrap">
              {syntax?.[i] ? <TokenLine tokens={syntax[i]} /> : r.text || " "}
            </span>
          </div>
        ),
      )}
    </div>
  );
}

// ---------- helpers ----------

/** An absolute path under a home directory, shortened to `~`. */
export function shortPath(p: string): string {
  return p.replace(/^\/var\/home\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~");
}
