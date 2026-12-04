// A PUSH WHEN A PROGRAM IN A PANE ASKS FOR ONE (ADR 0206). A program sends OSC 9 or OSC 777 ("notify me"),
// the multiplexer reports it (bridge/mux/pane-signals.ts), and this file turns it into one push, or none.
//
// The rules, each the lead's (2026-12-04):
//
//   • OFF BY DEFAULT: `NotifyPrefs.program`, the Settings switch "Program notifications". A stored prefs file
//     without the key reads as off (bridge/notify-prefs.ts).
//   • THE WORDS: the push's title is the fixed mark {@link PROGRAM_TITLE_MARK}, then the pane's given name
//     (`pushName`, never the terminal title, which the program chose). The mark comes FIRST because a phone cuts a
//     long title at its end, and the name is cut to fit, so the mark always shows, and the program's own words
//     never reach the title: a body dressed as a permission request still reads as a program's. Its body is the program's title and body through `wordsPart()`: escapes and control
//     characters out, whitespace folded, every secret shape masked, then cut. The push service masks again.
//     The title is plain English with no catalogue code (bridge/push-titles.ts): a code needs its key in the
//     app's message catalogue, which this change does not carry, so every device shows the English.
//   • ITS OWN SLOT PER PANE: a new one replaces the last from the same pane, and never a status alert's.
//   • NOT FROM AN AGENT'S PANE: a pane that holds an agent Collie tracks gets Collie's own push when that agent
//     waits or finishes, and many agents ask the terminal for a notification at the same moment, so a program
//     push from such a pane would only say it twice ({@link ProgramNotifierDeps.isAgentPane}).
//   • A RATE CAP PER PANE: a bucket of {@link PROGRAM_PUSH_BURST}, one more each {@link PROGRAM_PUSH_REFILL_MS}.
//     A program that sends a notification in a loop reaches the phone three times, then once a minute: a token
//     taken from a full bucket starts its minute then, so no window ever sees more than the burst and one. A pane
//     that goes keeps its bucket until it is full again, so a pane that comes back under the same id starts
//     where it left off.
//   • AND A RATE CAP FOR THE WHOLE BRIDGE, the real bound: {@link BRIDGE_PUSH_BURST} at once, then one each
//     {@link PROGRAM_PUSH_REFILL_MS}, over every pane together. New panes cannot widen it.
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
/** One more push per pane, and for the whole bridge, after this long. */
export const PROGRAM_PUSH_REFILL_MS = 60_000;
/** How many program pushes the whole bridge may send at once, over every pane. */
export const BRIDGE_PUSH_BURST = 5;
/** The fixed start of a program push's title, before the pane's name. The program cannot remove it. */
export const PROGRAM_TITLE_MARK = "Program in ";

/** A token bucket: `tokens` left, refilled one per {@link PROGRAM_PUSH_REFILL_MS} from `at`. */
interface Bucket {
  tokens: number;
  at: number;
}

/** The bucket at `now`, refilled up to `burst`. Changes it in place. */
function refill(bucket: Bucket, burst: number, now: number): Bucket {
  const refills = Math.floor((now - bucket.at) / PROGRAM_PUSH_REFILL_MS);
  if (refills <= 0) return bucket;
  bucket.tokens = Math.min(burst, bucket.tokens + refills);
  bucket.at = bucket.tokens === burst ? now : bucket.at + refills * PROGRAM_PUSH_REFILL_MS;
  return bucket;
}

/**
 * One token out of a refilled bucket. A full bucket kept the moment it was last full, maybe long ago; its refill
 * minute starts NOW, or the token would come back at once (six pushes in 61 seconds against a cap of five).
 */
function take(bucket: Bucket, burst: number, now: number): void {
  if (bucket.tokens >= burst) bucket.at = now;
  bucket.tokens -= 1;
}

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
  /** Whether the pane holds an agent Collie tracks (a row in `agents`, not `shellPanes`): then no program push. */
  readonly isAgentPane: (paneId: string) => boolean;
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

/** The push title: {@link PROGRAM_TITLE_MARK}, then the pane's name, cut so the whole fits {@link PUSH_TITLE_MAX}. */
export function programTitle(name: string): string {
  const shown = wordsPart(name, PUSH_TITLE_MAX - PROGRAM_TITLE_MARK.length) || "shell";
  return `${PROGRAM_TITLE_MARK}${shown}`;
}

export class ProgramNotifier {
  private readonly buckets = new Map<string, Bucket>();
  private readonly bridge: Bucket;

  constructor(private readonly deps: ProgramNotifierDeps) {
    this.bridge = { tokens: BRIDGE_PUSH_BURST, at: deps.now() };
  }

  /** One notification from a program in `paneId`. Returns whether a push went out. */
  notify(paneId: string, title: string, body: string): boolean {
    if (!this.deps.enabled() || this.deps.mute.isMuted()) return false;
    const name = this.deps.nameOf(paneId);
    if (name === undefined || this.deps.isAgentPane(paneId)) return false;
    const line = programBody(title, body);
    if (line === "") return false;
    if (!this.spend(paneId)) return false;
    const tag = programTag(this.deps.herdTag, paneId);
    const route: PushRoute = { tag, topic: paneTopic(tag), paneId, renotify: true, badge: 0 };
    if (this.deps.session !== undefined) route.session = this.deps.session;
    const message = assemblePushMessage({ title: programTitle(name), body: line }, route);
    try {
      // The transport answers a promise; a failed send is swallowed here, with no log of the words.
      void Promise.resolve(this.deps.push.send(message)).catch(() => undefined);
    } catch {
      // A send that throws at once is the same failed send.
    }
    return true;
  }

  /**
   * The pane went. Its bucket stays until it is full again, so a pane that comes back under the same id within
   * the window does not start with a fresh burst; a full bucket is the same as none and goes now.
   */
  forget(paneId: string): void {
    const bucket = this.buckets.get(paneId);
    if (bucket !== undefined && refill(bucket, PROGRAM_PUSH_BURST, this.deps.now()).tokens >= PROGRAM_PUSH_BURST) this.buckets.delete(paneId);
  }

  /** Take one token from the pane's bucket and one from the bridge's, or none when either is empty. */
  private spend(paneId: string): boolean {
    const now = this.deps.now();
    this.prune(now);
    const pane = refill(this.buckets.get(paneId) ?? { tokens: PROGRAM_PUSH_BURST, at: now }, PROGRAM_PUSH_BURST, now);
    const bridge = refill(this.bridge, BRIDGE_PUSH_BURST, now);
    if (pane.tokens <= 0 || bridge.tokens <= 0) return false;
    take(pane, PROGRAM_PUSH_BURST, now);
    take(bridge, BRIDGE_PUSH_BURST, now);
    this.buckets.set(paneId, pane);
    return true;
  }

  /** Drop every pane bucket that is full again: it holds nothing a fresh one would not. */
  private prune(now: number): void {
    for (const [paneId, bucket] of this.buckets) {
      if (refill(bucket, PROGRAM_PUSH_BURST, now).tokens >= PROGRAM_PUSH_BURST) this.buckets.delete(paneId);
    }
  }
}
