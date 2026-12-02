import { panePlace } from "./pane-name.ts";
import { pushName, stripControlChars } from "./push-name.ts";
import { pushTitle, type PushTitleCode, type PushTitleDetail } from "./push-titles.ts";
import { assemblePushMessage, type PushRoute, type PushWords } from "./push-parts.ts";
import { paneTopic, type PushMessage } from "./push.ts";
import type { AgentStatus, AgentView, AskPushText } from "./types.ts";

// A notification shouldn't be fire-and-forget. This coordinator gives every blocked/done alert a
// lifecycle and collapses the herd into a single, always-accurate notification:
//
//   • Debounce + cancel — an agent that blocks and unblocks within the window (you handled it at your
//     desk) never reaches your phone. Herdr exposes no "user present" signal (only a `focused` pane,
//     no activity timestamp), so we infer presence: a quickly-resolved transition is an at-desk one.
//   • Coalesce — instead of N stacked notifications, we keep ONE summary of everything currently
//     outstanding: the named agent when exactly one needs you, or "N agents need you" for several.
//     Each change re-renders that single summary; when the last one resolves, we clear it.
//   • Retract — clearing an agent at the PC (or its pane closing) updates or removes the summary, so
//     handled work never lingers on your lock screen.
//   • Individual — with the `individual` preference on, none of the coalescing happens: each alert is
//     its own notification, in a slot of its own, and a resolve closes that one slot. The debounce and
//     the retraction rules stay; only the shape of what is shown changes.
//
// Pure and clock-injected so `bun test` drives it without real timers: the bridge passes
// setTimeout/clearTimeout (see server.ts); tests pass a fake clock they fire on demand.

type NotifiableStatus = "blocked" | "done";

/** The timer primitive the coordinator schedules against — real setTimeout in the bridge, fake in tests. */
export interface NotifyClock<H> {
  schedule(fn: () => void, delayMs: number): H;
  cancel(handle: H): void;
}

/**
 * The current state of the herd's single notification, derived from everything outstanding. Its WORDS
 * (title, code, body) come from `titleOf` and `bodyOf` alone, its route from `routeOf` alone
 * (`push-parts.ts`): the agent's words can reach the first two and never the third.
 */
export interface HerdSummary extends PushWords, Pick<PushRoute, "paneId" | "renotify" | "badge"> {
  /** Headline: "claude needs you" for one, or "3 agents need you" for several. */
  title: string;
  /**
   * The catalogue code `title` was rendered from, so the phone can say it in its own language. Absent
   * when the title carries a program's own words (an ask's push title), which are not Collie's to translate.
   */
  titleCode?: PushTitleCode;
  /** The values `title` was filled with — the agent's name, or the digest's count. */
  titleDetail?: PushTitleDetail;
  /** Sub-line: the pane's PLACE ("collie › UI work") for one outstanding alert, or the panes' names
   *  for a digest — each one `name · place` where two of them read the same. */
  body: string;
  /** Deep-link target when exactly one alert is outstanding; undefined for a multi-agent digest. */
  paneId?: string;
  /** Re-alert (buzz) the device — true when a new alert arrived, false on a silent retraction update. */
  renotify: boolean;
  /** How many alerts are outstanding: this slot's share of the app icon's badge. */
  badge: number;
}

export interface NotifySink {
  /** Render (or replace) the herd's single notification. */
  render(summary: HerdSummary): void;
  /** Close the herd notification — nothing is outstanding any more. */
  clear(): void;
  /** Render (or replace) one pane's own notification: the "one notification per agent" shape. */
  renderPane(paneId: string, summary: HerdSummary): void;
  /** Close one pane's own notification. */
  clearPane(paneId: string): void;
}

/** Just the transport the sink needs — "deliver this message to the devices". */
export interface PushSender {
  send(msg: PushMessage): void;
}
/** Just the quiet-hours check the sink needs — "are we muted right now?". */
export interface MuteGate {
  isMuted(): boolean;
}

/**
 * Who the alerts flowing through a sink belong to — the `(host, session)` half of the address triple
 * (CREW_PROTOCOL.md §4). **Both halves are omitted-not-null**, and for the same reason: a stamped
 * field that is absent for the default case keeps that payload byte-identical to the shape an
 * already-installed service worker was built against.
 */
export interface NotifyIdentity {
  /** Herdr session (registry name). Absent for the primary — §11's push-payload row. */
  readonly session?: string;
  /** Crew member owning the session. Absent for this collie, so a solo payload gains nothing (§11). */
  readonly host?: string;
}

/**
 * Build the {@link NotifySink} the coordinator drives. One session's whole herd shares one
 * notification slot (`herdTag`), so a render replaces rather than stacks; an active snooze mutes both
 * render and clear (nothing is shown, so there's nothing to close). {@link NotifyIdentity} is stamped
 * into the push payload so the service worker can deep-link to the right `(host, session)` — omit
 * either half for "here"/"primary", keeping that payload byte-identical to the case that predates the
 * dimension. Kept here, decoupled from `Push`/`Snooze`, so the gating + summary→message mapping is
 * unit-testable.
 *
 * A peer's summary also NAMES its host in the body. Per-host slots mean two machines' alerts never
 * overwrite each other, but they also mean the text is the only thing that says *which machine* —
 * and "claude needs you" is identical on every host in the crew.
 */
export function makeNotifySink(
  push: PushSender,
  mute: MuteGate,
  herdTag: string,
  ident: NotifyIdentity = {},
): NotifySink {
  const { session: sessionName, host } = ident;
  // The summary's words, with a member's name in front of the body: the words half (push-parts.ts).
  const wordsOf = (s: HerdSummary): PushWords => {
    const words: PushWords = { title: s.title, body: host === undefined ? s.body : `${host} · ${s.body}` };
    if (s.titleCode !== undefined) words.titleCode = s.titleCode;
    if (s.titleDetail !== undefined) words.titleDetail = s.titleDetail;
    return words;
  };
  // The slot, the machine and the session: the route half, built from no word of the summary.
  const routeFor = (s: HerdSummary, tag: string, topic?: string): PushRoute => {
    const route: PushRoute = { tag, paneId: s.paneId, renotify: s.renotify, badge: s.badge };
    if (sessionName !== undefined) route.session = sessionName;
    if (host !== undefined) route.host = host;
    if (topic !== undefined) route.topic = topic;
    return route;
  };
  const toMessage = (s: HerdSummary, tag: string, topic?: string): PushMessage => assemblePushMessage(wordsOf(s), routeFor(s, tag, topic));
  return {
    render: (s) => {
      if (mute.isMuted()) return;
      void push.send(toMessage(s, herdTag));
    },
    clear: () => {
      if (mute.isMuted()) return;
      void push.send({ type: "clear", tag: herdTag });
    },
    renderPane: (paneId, s) => {
      if (mute.isMuted()) return;
      const tag = paneTag(herdTag, paneId);
      void push.send(toMessage(s, tag, paneTopic(tag)));
    },
    clearPane: (paneId) => {
      if (mute.isMuted()) return;
      void push.send(paneClear(herdTag, paneId));
    },
  };
}

/**
 * The notification tag of one pane's own notification: its session's slot tag and the pane id. Pure +
 * exported so the snooze route can close the same slots the sink opened.
 */
export function paneTag(herdTag: string, paneId: string): string {
  return `${herdTag}:${paneId}`;
}

/** The `clear` for one pane's own notification. It rides the pane's topic, so a queued alert and its
 *  retraction replace each other on an offline phone. */
function paneClear(herdTag: string, paneId: string): PushMessage {
  const tag = paneTag(herdTag, paneId);
  return { type: "clear", tag, topic: paneTopic(tag) };
}

/** One `clear` per pane, for the snooze route: it closes what is on screen without the sink's mute gate. */
export function paneClears(herdTag: string, paneIds: Iterable<string>): PushMessage[] {
  return [...paneIds].map((paneId) => paneClear(herdTag, paneId));
}

// ── A PUSH NAMES A PANE BY ITS GIVEN NAME, NEVER BY THE TERMINAL TITLE ──────────────────────────
// Every other surface leads with `paneName` (pane-name.ts), which falls back to the terminal title.
// A push may not. A program sets that title with an escape sequence, so anything running in the pane
// chooses it, and it can carry a path, a command line or a secret. A push crosses a third-party push
// service and shows on a lock screen, which is the last place for any of those. So the push asks
// {@link pushName}: the given name (`givenName`, pane-name.ts) and no fallback to the terminal title,
// not even a stale one. The given name includes, after every name a person set, the title the agent gave its session in
// its own journal (`agentTitle`, decided 2026-11-13): it is the name the person sees for the session in the
// harness itself, it is cleaned and capped by the one normalizer (session-title.ts) before it reaches
// a view, and control and bidi characters are stripped again here. A pane with no given name gets the
// neutral harness word, and the digest's collision rule adds its place when two read the same. The
// body and title are masked on top (`push.ts` § redactPushMessage). Written down in docs/security.md.

export { pushName, stripControlChars } from "./push-name.ts";

function cleanAskText(askText: AskPushText): AskPushText {
  const title = askText.title === undefined ? undefined : stripControlChars(askText.title);
  const line = askText.line === undefined ? undefined : stripControlChars(askText.line);
  if (title !== undefined && line !== undefined) return { title, line };
  if (title !== undefined) return { title };
  if (line !== undefined) return { line };
  return {};
}

/** A pane's two activity timestamps, as a snapshot carries them. */
export interface SeenStamps {
  paneId: string;
  lastActiveAt?: number;
  lastSeenAt?: number;
}

interface Alert {
  agent: string;
  /** Raised by the ask guard for an ask that travels as data: the title says "Permission needed". */
  ask?: true;
  /** The program's own words for the ask's push (`durable/ask-push.ts`), cleaned. Only with `ask`. */
  askText?: AskPushText;
  /**
   * What a blocked pane waits on, in the agent's own words, read from its journal when the alert fires
   * (`waiting-words.ts`, `push_words`, ADR 0186), cleaned. Never with `ask`, and only for `blocked`.
   */
  said?: AskPushText;
  /** What a push calls this pane — {@link pushName}, the operator's label and never the title. */
  label: string;
  /** Where it sits — `space › tab`, or the space alone. The one place rule, same module. */
  place: string;
  status: NotifiableStatus;
  /**
   * A `blocked` alert for a pane that stopped on an error (AgentView.blockedBy): it asks for a look, not
   * an answer, so seeing the pane retracts it like a finished one ({@link retractSeen}).
   */
  error?: true;
}

/** Whether seeing the pane is the end of this alert: a finished pane, or one that stopped on an error. */
function endsWhenSeen(alert: { readonly status: NotifiableStatus; readonly error?: true }): boolean {
  return alert.status === "done" || alert.error === true;
}

/**
 * The digest body's per-alert labels, with a shared name disambiguated by its place. Applied only to
 * a name that collides with another outstanding alert's — a lone name is never touched — and only
 * once: two panes sharing both a name AND a place stay indistinguishable rather than chase a longer
 * key. That residual collision is rare (both panes would need the same name in the same tab) and the
 * digest still names every pane it can.
 */
function digestLabels(alerts: readonly Alert[]): string[] {
  const counts = new Map<string, number>();
  for (const a of alerts) counts.set(a.label, (counts.get(a.label) ?? 0) + 1);
  return alerts.map((a) => ((counts.get(a.label) ?? 0) > 1 ? `${a.label} · ${a.place}` : a.label));
}

// ── THE BUILDERS OF A HERD PUSH'S PARTS (push-parts.ts) ───────────────────────────────────────────
// `titleOf` and `bodyOf` are the only readers of an alert's `askText` and `said`, the words a program or
// an agent chose. `routeOf` takes no alert at all, so no word can reach the slot, the pane a tap opens
// or the icon count, and through them the pictures the service worker draws.

/**
 * One alert's title.
 *
 * An ask's push is GENERIC by rule: the pane's push name and nothing of the ask, because the ask's
 * title and its tool line are the program's words and can carry a path or a command. The program MAY
 * choose the words (`askText`, already cleaned and cut). Its title goes after the pane's push name, so
 * the push still says where it comes from, and carries no code: those words are not Collie's to
 * translate.
 *
 * With push words on (ADR 0186), a blocked pane that is no ask says what it waits on the same way:
 * the agent's words after the pane's push name.
 */
function titleOf(a: Alert): Pick<PushWords, "title" | "titleCode" | "titleDetail"> {
  if (a.ask === true) {
    return a.askText?.title !== undefined ? { title: `${a.label}: ${a.askText.title}` } : pushTitle("ask.permission", { pane: a.label });
  }
  if (a.said?.title !== undefined) return { title: `${a.label}: ${a.said.title}` };
  return pushTitle(a.status === "blocked" ? "agent.blocked" : "agent.done", { agent: a.agent });
}

/**
 * One alert's body: the ask's or the agent's line when it has one, else the PLACE, and nothing else.
 * A push says the same two things the screens say — what it is called (the title) and where it sits —
 * so the notification and the dashboard row it deep-links to read alike. The cwd is deliberately
 * gone: a full absolute path on a lock screen is the least readable fact Collie has, and the space
 * and tab are what locate the work.
 */
function bodyOf(a: Alert): string {
  const line = a.ask === true ? a.askText?.line : a.said?.line;
  return line ?? a.place;
}

/** The digest's title: a count, in the catalogue's words. Never an agent's. */
function digestTitleOf(alerts: readonly Alert[]): Pick<PushWords, "title" | "titleCode" | "titleDetail"> {
  const allBlocked = alerts.every((a) => a.status === "blocked");
  const allDone = alerts.every((a) => a.status === "done");
  const code = allBlocked ? "herd.blocked" : allDone ? "herd.done" : "herd.mixed";
  return pushTitle(code, { count: alerts.length });
}

/** The digest's body: the panes' push names. Never an agent's words. */
function digestBodyOf(alerts: readonly Alert[]): string {
  return digestLabels(alerts).join(", ");
}

/** The coordinator's half of a push's route: the pane a tap opens (none for a digest), the buzz, the count. */
function routeOf(paneId: string | undefined, renotify: boolean, badge: number): Pick<PushRoute, "paneId" | "renotify" | "badge"> {
  return paneId === undefined ? { renotify, badge } : { paneId, renotify, badge };
}

export class NotificationCoordinator<H = unknown> {
  /** paneId → debouncing alert (timer + its kind) that hasn't entered the summary yet. */
  private readonly pending = new Map<string, { handle: H; status: NotifiableStatus; error?: true }>();
  /** paneId → alert that has fired and is reflected in the current summary (insertion-ordered). */
  private readonly outstanding = new Map<string, Alert>();
  /** Which shape is on the lock screen right now, so a switch of the preference can move it over. */
  private individualShown: boolean;

  constructor(
    private readonly clock: NotifyClock<H>,
    private readonly sink: NotifySink,
    private readonly delayMs: number,
    // Whether a transition into a status should notify, read live from the prefs store so a runtime
    // change is honoured. A disabled kind behaves exactly like a non-notifiable status (idle/working).
    private readonly isNotifiable: (status: AgentStatus) => boolean,
    // Whether each alert is its own notification, read live like `isNotifiable`. Absent: the summary.
    private readonly individual: () => boolean = () => false,
    // What a blocked pane waits on, in the agent's own words (`waiting-words.ts`), asked when its alert
    // fires. Absent when `push_words` is off in the config, or transcripts are off (ADR 0186): the push
    // stays generic. The caller also answers nothing while the Settings switch is off.
    private readonly wordsFor?: (paneId: string) => AskPushText | undefined,
  ) {
    this.individualShown = individual();
  }

  /**
   * Wire to `StateEngine.onTransition`. `cause` is `"ask"` when the ask guard raised the push
   * (`durable/ask-push.ts`): the title then says a permission is needed, in generic words.
   */
  onTransition(agent: AgentView, from: AgentStatus, rawTo: AgentStatus, cause?: "ask", askText?: AskPushText): void {
    const id = agent.paneId;
    // Herdr 0.9 can report a finished turn as `idle` instead of `done`, and tmux and zellij never
    // report `done` (issue #345), so a `working → idle` flip IS the completion and is read as `done` from here on: the Finished pref,
    // the debounce, the verb and the payload all behave as for a real `done`. Only that exact pair
    // counts. `blocked → idle` (the operator answered the prompt) and every other way into `idle`
    // stay a resolve. Known limit: an agent the operator interrupts also goes `working → idle` and
    // will push. Not `isNewWork`: that one includes `blocked → idle`.
    const to: AgentStatus = from === "working" && rawTo === "idle" ? "done" : rawTo;
    // A child the multiplexer recorded reports its finish to its parent (`quietWhenDone`, ADR 0204): its
    // own `done` never pushes, and a blocked alert it still had resolves here. Its `blocked` still pushes,
    // and a tag never sets the flag.
    if ((agent.quietWhenDone === true && to === "done") || !this.isNotifiable(to)) {
      // Resolved to a non-notifiable (or preference-disabled) state: drop a still-pending alert,
      // retract a delivered one.
      this.resolve(id);
      return;
    }
    // (Re)arm the debounce. A blocked→done flip lands here too, so only the latest verb survives.
    this.cancelPending(id);
    const alert: Alert = {
      agent: stripControlChars(agent.agent),
      label: pushName(agent),
      place: stripControlChars(panePlace(agent)),
      // SAFETY: `onTransition` is only reached for a status the prefs call notifiable, and the
      // notifiable set IS `NotifiableStatus` (blocked/done) — `isNotifiable` returns false for
      // every other member of `AgentStatus`, so this branch cannot be entered with one.
      status: to as NotifiableStatus,
    };
    if (cause === "ask" && to === "blocked") {
      alert.ask = true;
      if (askText !== undefined) alert.askText = cleanAskText(askText);
    } else if (to === "blocked" && agent.blockedBy === "error") {
      alert.error = true;
    }
    const handle = this.clock.schedule(() => {
      this.pending.delete(id);
      // Asked at fire time, after the debounce: the poll that reads the journal has run by then.
      const said = alert.status === "blocked" && alert.ask !== true ? this.wordsFor?.(id) : undefined;
      if (said !== undefined) alert.said = cleanAskText(said);
      this.outstanding.set(id, alert);
      this.emitAlert(id, true);
    }, this.delayMs);
    this.pending.set(id, alert.error === true ? { handle, status: alert.status, error: true } : { handle, status: alert.status });
  }

  /** Wire to `StateEngine.onRemove` — a vanished pane is implicitly resolved. */
  onRemove(paneId: string): void {
    this.resolve(paneId);
  }

  /**
   * Re-evaluate every pending + outstanding alert against the current prefs after they change,
   * dropping any whose kind is now disabled: cancel a still-debouncing timer, retract a delivered
   * alert. Retractions re-emit the shrunk summary (or a clear) once, silently. Call after the prefs
   * store is updated (see the /api/notifications/prefs route).
   */
  applyPrefs(): void {
    // First move what is on screen to the shape the preference asks for, so the retractions below
    // close alerts in the shape they are shown in.
    this.followIndividualPref();
    // Drop pending timers for a now-disabled kind — nothing was shown yet, so no re-emit is needed.
    for (const [id, p] of this.pending) {
      if (!this.isNotifiable(p.status)) this.cancelPending(id);
    }
    // Retract delivered alerts of a now-disabled kind; re-emit the shrunk summary once if any went.
    const removed: string[] = [];
    for (const [id, a] of this.outstanding) {
      if (!this.isNotifiable(a.status)) {
        this.outstanding.delete(id);
        removed.push(id);
      }
    }
    this.retract(removed);
  }

  /**
   * Move what is on screen to the shape the preference now asks for, silently: the alerts were
   * already announced, so a change of shape is not a new one. Switching on closes the summary and
   * opens one notification per outstanding pane; switching off closes those and opens the summary.
   */
  private followIndividualPref(): void {
    const now = this.individual();
    if (now === this.individualShown) return;
    this.individualShown = now;
    if (this.outstanding.size === 0) return;
    if (!now) {
      for (const id of this.outstanding.keys()) this.sink.clearPane(id);
      this.emit(false);
      return;
    }
    this.sink.clear();
    for (const id of this.outstanding.keys()) this.emitAlert(id, false);
  }

  /**
   * Retract the finished alerts of panes opened since they finished, from each poll's timestamps
   * (bridge/activity.ts). A finished pane stays `done` or `idle` after you read it, so no transition
   * would ever retract its alert, and it would sit on the lock screen and in the icon's count. A pane
   * that stopped on an error goes the same way, since it waits on no answer. Any other blocked alert
   * stays: only an answer clears it. A pane without both timestamps is left alone.
   */
  retractSeen(panes: Iterable<SeenStamps>): void {
    const removed: string[] = [];
    for (const { paneId, lastActiveAt, lastSeenAt } of panes) {
      if (lastActiveAt === undefined || lastSeenAt === undefined || lastSeenAt < lastActiveAt) continue;
      const pending = this.pending.get(paneId);
      if (pending !== undefined && endsWhenSeen(pending)) this.cancelPending(paneId);
      const outstanding = this.outstanding.get(paneId);
      if (outstanding !== undefined && endsWhenSeen(outstanding)) {
        this.outstanding.delete(paneId);
        removed.push(paneId);
      }
    }
    this.retract(removed);
  }

  /**
   * Tear down this session's notifications: cancel every pending timer and retract everything
   * outstanding, closing the herd slot. Called when a session is disposed (its socket vanished) so
   * its alerts never linger on the lock screen with no live session behind them.
   */
  clearAll(): void {
    for (const id of this.pending.keys()) this.cancelPending(id);
    const gone = [...this.outstanding.keys()];
    this.outstanding.clear();
    if (gone.length === 0) return;
    if (this.individual()) {
      for (const id of gone) this.sink.clearPane(id);
      return;
    }
    this.sink.clear();
  }

  /**
   * The operator cleared their notifications (`POST /api/notifications/clear`), which stamps every
   * pane seen: drop every finished alert, still debouncing or shown, as {@link retractSeen} does on
   * the next poll after a pane is opened, only now. A blocked alert stays, because a question still
   * waiting is state, not news, and only an answer clears it. The retraction goes out the way any
   * other does: a shrunk summary, or each pane's own clear.
   */
  retractFinished(): void {
    // A pane's LATEST status decides, so it is read before any timer is cancelled: a pane whose
    // alert went out as blocked and which has since finished (its done alert still debouncing) is
    // finished now, and its blocked alert goes with the pending one. One still debouncing as blocked
    // keeps its timer, whatever was shown before.
    const finished = new Set<string>();
    for (const [id, a] of this.outstanding) if (a.status === "done") finished.add(id);
    for (const [id, p] of this.pending) {
      if (p.status === "done") finished.add(id);
      else finished.delete(id);
    }
    const removed: string[] = [];
    for (const id of finished) {
      if (this.pending.get(id)?.status === "done") this.cancelPending(id);
      if (this.outstanding.delete(id)) removed.push(id);
    }
    this.retract(removed);
  }

  /** The panes with an alert on screen, for the snooze route's clear of what is shown. */
  outstandingPaneIds(): string[] {
    return [...this.outstanding.keys()];
  }

  private resolve(id: string): void {
    this.cancelPending(id);
    if (this.outstanding.delete(id)) this.retract([id]);
  }

  /** Take already-removed alerts off the screen: each one's own notification, or the shrunk summary. */
  private retract(removed: readonly string[]): void {
    if (removed.length === 0) return;
    if (!this.individual()) {
      this.emit(false);
      return;
    }
    for (const id of removed) this.sink.clearPane(id);
  }

  /** Show one alert: its own notification when the preference is on, else the summary it joined. */
  private emitAlert(id: string, renotify: boolean): void {
    const alert = this.outstanding.get(id);
    if (alert === undefined || !this.individual()) {
      this.emit(renotify);
      return;
    }
    this.sink.renderPane(id, this.single(id, alert, renotify));
  }

  /** Re-render the single herd summary from whatever's outstanding (or clear it when empty). */
  private emit(renotify: boolean): void {
    if (this.outstanding.size === 0) {
      this.sink.clear();
      return;
    }
    this.sink.render(this.summarize(renotify));
  }

  private summarize(renotify: boolean): HerdSummary {
    const entries = [...this.outstanding.entries()];
    if (entries.length === 1) {
      const [paneId, a] = entries[0]!;
      return this.single(paneId, a, renotify);
    }
    const alerts = entries.map(([, a]) => a);
    return { ...digestTitleOf(alerts), body: digestBodyOf(alerts), ...routeOf(undefined, renotify, alerts.length) };
  }

  /** What one agent's alert says on its own: the summary of one, and the whole of an individual one. */
  private single(paneId: string, a: Alert, renotify: boolean): HerdSummary {
    // One agent → deep-link straight to its pane on tap.
    return { ...titleOf(a), body: bodyOf(a), ...routeOf(paneId, renotify, 1) };
  }

  private cancelPending(id: string): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.clock.cancel(p.handle);
    this.pending.delete(id);
  }
}
