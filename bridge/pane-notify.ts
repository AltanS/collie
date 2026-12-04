// A PUSH WHEN A PROGRAM IN A PANE ASKS FOR ONE (ADR 0206). A program sends OSC 9 or OSC 777 ("notify me"),
// the multiplexer reports it (bridge/mux/pane-signals.ts), and this file turns it into one push, or none.
//
// The rules, each the lead's (2026-12-04):
//
//   • OFF BY DEFAULT: `NotifyPrefs.program`, the Settings switch "Program notifications". A stored prefs file
//     without the key reads as off (bridge/notify-prefs.ts).
//   • THE WORDS: the push's title is the pane's given name (`pushName`, never the terminal title, which the
//     program chose), and its body is the program's title and body through `wordsPart()`: escapes and control
//     characters out, whitespace folded, every secret shape masked, then cut. The push service masks again.
//   • ITS OWN SLOT PER PANE: a new one replaces the last from the same pane, and never a status alert's.
//   • A RATE CAP PER PANE: a bucket of {@link PROGRAM_PUSH_BURST}, one more each {@link PROGRAM_PUSH_REFILL_MS}.
//     A program that sends a notification in a loop reaches the phone three times, then once a minute.
//   • THE MUTE GATE: quiet hours mute it like every push, and so does peer mode (`herdPushGate`): a crew
//     member's own panes push nothing, and the lead gets no member's notification (not in this version).
//
// NOTHING HERE LOGS. The program's text goes to the push transport and nowhere else: no console line, no
// audit row, no event, no receipt.

import { PUSH_LINE_MAX, PUSH_TITLE_MAX } from "./mux/durable/clean.ts";
import { assemblePushMessage, type PushRoute } from "./push-parts.ts";
import { paneTopic } from "./push.ts";
import { paneTag, type MuteGate, type PushSender } from "./notifications.ts";
import { wordsPart } from "./waiting-words.ts";

/** How many pushes a pane may send at once. */
export const PROGRAM_PUSH_BURST = 3;
/** One more push per pane after this long. */
export const PROGRAM_PUSH_REFILL_MS = 60_000;

export interface ProgramNotifierDeps {
  readonly push: PushSender;
  readonly mute: MuteGate;
  /** The session's notification slot (`herdTagFor`); a program push takes its own slot under it. */
  readonly herdTag: string;
  /** The session's name in a push, absent for the primary (as `makeNotifySink` stamps it). */
  readonly session?: string;
  /** `NotifyPrefs.program`, read live. */
  readonly enabled: () => boolean;
  /** The pane's push name (`pushName`), or undefined when the pane is not in the newest snapshot. */
  readonly nameOf: (paneId: string) => string | undefined;
  readonly now: () => number;
}

/** The slot of one pane's program pushes: apart from the pane's status alert (`paneTag`). */
export function programTag(herdTag: string, paneId: string): string {
  return `${paneTag(herdTag, paneId)}:program`;
}

/** The push body: the program's title and body as one line, made safe ({@link wordsPart}). Empty: no push. */
export function programBody(title: string, body: string): string {
  const joined = title.trim() === "" ? body : body.trim() === "" ? title : `${title}: ${body}`;
  return wordsPart(joined, PUSH_LINE_MAX);
}

export class ProgramNotifier {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(private readonly deps: ProgramNotifierDeps) {}

  /** One notification from a program in `paneId`. Returns whether a push went out. */
  notify(paneId: string, title: string, body: string): boolean {
    if (!this.deps.enabled() || this.deps.mute.isMuted()) return false;
    const name = this.deps.nameOf(paneId);
    if (name === undefined) return false;
    const line = programBody(title, body);
    if (line === "") return false;
    if (!this.spend(paneId)) return false;
    const tag = programTag(this.deps.herdTag, paneId);
    const route: PushRoute = { tag, topic: paneTopic(tag), paneId, renotify: true, badge: 0 };
    if (this.deps.session !== undefined) route.session = this.deps.session;
    void this.deps.push.send(assemblePushMessage({ title: wordsPart(name, PUSH_TITLE_MAX) || "shell", body: line }, route));
    return true;
  }

  /** The pane went: its bucket goes with it. */
  forget(paneId: string): void {
    this.buckets.delete(paneId);
  }

  /** Take one token of the pane's bucket, refilled one per {@link PROGRAM_PUSH_REFILL_MS}. */
  private spend(paneId: string): boolean {
    const now = this.deps.now();
    const bucket = this.buckets.get(paneId) ?? { tokens: PROGRAM_PUSH_BURST, at: now };
    const refills = Math.floor((now - bucket.at) / PROGRAM_PUSH_REFILL_MS);
    if (refills > 0) {
      bucket.tokens = Math.min(PROGRAM_PUSH_BURST, bucket.tokens + refills);
      bucket.at = bucket.tokens === PROGRAM_PUSH_BURST ? now : bucket.at + refills * PROGRAM_PUSH_REFILL_MS;
    }
    this.buckets.set(paneId, bucket);
    if (bucket.tokens <= 0) return false;
    bucket.tokens -= 1;
    return true;
  }
}
