// THE ONE DECIDER of "Keep, mark ended" (2026-11-24; .adr/0180). When the agent of a pane exits and the
// pane stays, its stamped asks stay open with a mark (`HillAsk.endedAt`); the phone mutes them and the
// bridge refuses an answer. When the same conversation is resumed in that pane they go back to normal.
// When the pane closes, or a different conversation provably took the pane, they close.
//
// This file decides, from facts the service gathers; it reads nothing and writes nothing. The service
// applies the verdict (service.ts `reconcileAsk`), and every list and answer path then reads the stored
// mark through one reader (wire.ts `isAskEnded`).
//
// THE TWO THINGS THAT MUST NEVER HAPPEN, and how each verdict keeps them:
// - An answer typed into a pane whose agent is gone: only `live` lets an answer through, and `live` needs
//   the pane's address to place an agent now.
// - An answer that reaches a conversation other than the one that asked: `live` needs the pane's hook
//   edges to name the stamped conversation now, or the stamped conversation's own process to be proven
//   alive (then the pane's terminal is still that conversation's, also while a nested run's edges hold the
//   pane's hook source).
//
// A NESTED OR SECOND PROCESS NEVER CLOSES. On a multiplexer with no foreground check (tmux, zellij) the
// edges of a nested `claude -p` take the pane's hook source while it runs. So `close` needs proof that the
// stamped conversation's own process is not the pane's agent any more: the SAME process named another
// conversation (an in-process switch), or that process is dead. Unknown is never proof.

import { sameProcess, type AskProcess } from "./ask-stamps.ts";

/** The `SessionStart` sources that start another conversation: the old one is not coming back in that process. */
const OTHER_CONVERSATION_SOURCES: ReadonlySet<string> = new Set(["startup", "resume"]);

/** What the service knows of one stamped ask's pane, read at one moment. */
export interface AskStandingFacts {
  /** The conversation that posted the ask, and the process that last named it in the pane (null: none known). */
  readonly stamp: { readonly agentSession: string; readonly process: AskProcess | null };
  /** The pane is listed (an agent's or a shell's pane): true or false from a census read with success, null when unknown. */
  readonly present: boolean | null;
  /** The pane's current walky address places a live agent session now. */
  readonly placed: boolean;
  /**
   * The pane's hook source now, as the edge router knows it: the conversation its edges name, the process
   * that wrote them, and the `SessionStart` source of the start edge that first named that conversation
   * (null: no start edge seen, or a restart forgot it). Null when the pane has no live hook source.
   */
  readonly pane: { readonly current: string; readonly process: AskProcess | null; readonly startSource: string | null } | null;
  /** Whether the stamped process still runs: true, false, or null when unknown (no process on record, or not read yet). */
  readonly stampedAlive: boolean | null;
}

/**
 * - `live`: answerable; a stored ended mark goes (the restore).
 * - `ended`: open and muted; an answer is refused and nothing is typed.
 * - `unknown`: the census could not be read; treat as `ended` for an answer, move no mark.
 * - `gone`: the pane is not listed; the sweep closes at two of these in a row.
 * - `close`: a different conversation provably took the pane; close now.
 */
export type AskStanding = "live" | "ended" | "unknown" | "gone" | "close";

/** Decide one stamped ask. Pure. */
export function askStanding(facts: AskStandingFacts): AskStanding {
  if (facts.present === false) return "gone";
  if (facts.present === null) return "unknown";
  const { stamp, pane } = facts;
  // The pane's edges name the stamped conversation: it is the pane's agent, wherever its process came from.
  if (pane !== null && pane.current === stamp.agentSession) return facts.placed ? "live" : "ended";
  const newConversation = pane !== null && pane.startSource !== null && OTHER_CONVERSATION_SOURCES.has(pane.startSource);
  // The same process now names another conversation: an in-process switch. A fork, a `/clear` (its own
  // rule, applyClears) or an unknown start keeps the asks, muted.
  if (pane !== null && sameProcess(pane.process, stamp.process)) return newConversation ? "close" : "ended";
  // Another process holds the pane's hook source (or none does) while the stamped process still runs: a
  // nested or second run. Nothing changes for the stamped asks.
  if (facts.stampedAlive === true) return facts.placed ? "live" : "ended";
  // The stamped process is dead, and a new conversation started in the pane after it.
  if (facts.stampedAlive === false && newConversation) return "close";
  return "ended";
}
