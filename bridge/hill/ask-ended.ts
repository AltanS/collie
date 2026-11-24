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
// - An answer that reaches a conversation other than the one that asked: `live` also needs POSITIVE proof
//   that the stamped conversation's process owns the pane's terminal now. Alive is no proof: a process
//   stopped with Ctrl+Z, or in the background, is alive while another agent (with hooks or without) runs in
//   front. The proof, by host (ask-foreground.ts):
//   - Where the multiplexer reads the pane's foreground (Herdr, the Herdr core): that reading names the
//     process. A reading that names another process is `ended`. No fresh reading is no fact: `unknown`
//     (an answer is refused, no mark moves), so a first read after a restart never shows a false "ended".
//   - Where it does not (tmux, zellij): the pane's hook edges name the stamped conversation and its process
//     is not proven stopped; or a nested run holds the pane's hook source and its parent chain is proven to
//     reach the stamped process (Linux `/proc`). With no holder, or a chain that cannot be read (macOS,
//     Windows), it is `ended` until the conversation's next edge names it again.
//   Muted for a while is acceptable; a wrong recipient is not.
//
// `close` needs proof that the stamped conversation's own process is not the pane's agent any more: the SAME
// process named another conversation (an in-process switch), or that process is dead. A nested or second
// process never closes. Unknown is never proof.

import { sameProcess, type AskProcess } from "./ask-stamps.ts";
import type { AskForeground } from "./ask-foreground.ts";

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
  /** The pane's foreground: the pids a fresh reading names, `none` where the multiplexer has no read, `unknown` otherwise. */
  readonly foreground: AskForeground;
  /** The processes proven stopped, among the stamped one and the pane's hook source (keys `pid:startTime`). */
  readonly stopped: ReadonlySet<string>;
  /** The pane's hook source process is a proven descendant of the stamped process (its parent chain reaches it). */
  readonly holderDescends: boolean;
}

/**
 * - `live`: answerable; a stored ended mark goes (the restore).
 * - `ended`: open and muted; an answer is refused and nothing is typed.
 * - `unknown`: the census could not be read, or the verdict hangs on a foreground reading that is not in
 *   (never read yet, too old, failed): no fact. An answer is refused; no mark is set and none is cleared.
 * - `gone`: the pane is not listed; the sweep closes at two of these in a row.
 * - `close`: a different conversation provably took the pane; close now.
 */
export type AskStanding = "live" | "ended" | "unknown" | "gone" | "close";

/** The key {@link AskStandingFacts.stopped} holds a process under. */
export function processKey(process: AskProcess): string {
  return `${String(process.pid)}:${String(process.startTime)}`;
}

/** Positive proof that `process` owns the pane's terminal, from the foreground reading (Herdr, the core). */
function inForeground(foreground: AskForeground, process: AskProcess | null): boolean {
  return foreground.kind === "pids" && process !== null && foreground.pids.includes(process.pid);
}

/** Decide one stamped ask. Pure. */
export function askStanding(facts: AskStandingFacts): AskStanding {
  if (facts.present === false) return "gone";
  if (facts.present === null) return "unknown";
  const { stamp, pane, foreground } = facts;
  const stopped = (process: AskProcess | null): boolean => process !== null && facts.stopped.has(processKey(process));
  // The pane's edges name the stamped conversation. Its source stays until another process's edges replace
  // it, so it still names it while that process is stopped and a hookless agent runs in front: the process
  // that wrote the edges must own the terminal. With a foreground reading it must be in it; with none (tmux,
  // zellij) it must not be proven stopped.
  if (pane !== null && pane.current === stamp.agentSession) {
    if (!facts.placed || stopped(pane.process)) return "ended";
    if (foreground.kind === "none") return "live";
    if (foreground.kind === "unknown") return "unknown";
    return inForeground(foreground, pane.process) ? "live" : "ended";
  }
  const newConversation = pane !== null && pane.startSource !== null && OTHER_CONVERSATION_SOURCES.has(pane.startSource);
  // The same process now names another conversation: an in-process switch. A fork, a `/clear` (its own
  // rule, applyClears) or an unknown start keeps the asks, muted.
  if (pane !== null && sameProcess(pane.process, stamp.process)) return newConversation ? "close" : "ended";
  // Another process holds the pane's hook source (or none does) while the stamped process still runs. That
  // never closes, and it is `live` only with proof that the stamped conversation still owns the terminal:
  // the foreground reading names its process, or (no reading) the holder is its own nested run.
  if (facts.stampedAlive === true) {
    if (!facts.placed || stopped(stamp.process)) return "ended";
    if (foreground.kind === "unknown") return "unknown";
    if (foreground.kind === "pids") return inForeground(foreground, stamp.process) ? "live" : "ended";
    if (foreground.kind === "none" && pane !== null && facts.holderDescends) return "live";
    return "ended";
  }
  // The stamped process is dead, and a new conversation started in the pane after it.
  if (facts.stampedAlive === false && newConversation) return "close";
  return "ended";
}
