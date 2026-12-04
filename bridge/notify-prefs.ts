import type { JsonObject, JsonValue } from "./json.ts";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { AgentStatus } from "./types.ts";

// Which agent lifecycle events are worth a push. A companion to Snooze (the do-not-disturb deadline):
// where Snooze mutes everything for a while, this decides which *kinds* of alert ever fire. By default
// only "agent needs your input" (blocked) pushes; a "done" push is off — most people don't want a buzz
// for every completed task. Bridge-wide (not per-device), like Snooze, because a push fans out to
// every subscribed device. Persisted to the state dir so a preference survives the `systemctl restart`
// that backend changes require. Missing file / missing keys fall back to defaults.

/** Notification type preferences: which notifiable statuses actually push. */
export interface NotifyPrefs {
  /** Push when an agent becomes blocked (waiting on your input). Default on. */
  blocked: boolean;
  /** Push when an agent finishes its task. Default off. */
  done: boolean;
  /** Send each alert as its own notification, one per agent, instead of one summary per machine.
   *  Default ON (from 1.27.0); a stored `false` stays `false`. A delivery shape, not an
   *  agent status, so it never flows through {@link isNotifiable}; the coordinator reads it live. */
  individual: boolean;
  /** Push when a newer Collie release is available. Default on — the off-switch for update alerts,
   *  which otherwise bypass snooze (an update isn't quiet-hours material). Not an agent status, so it
   *  never flows through {@link isNotifiable}; the update monitor reads it directly. */
  updates: boolean;
  /** Push about five minutes before an agent pane's prompt cache expires. Default OFF, and the global
   *  half of a two-state rule: a pane is warned when this is true OR its session is on the watch list
   *  (`bridge/cache/watch.ts`, ADR 0042). There is no per-pane off that overrides it. Not an agent
   *  status either, so it never flows through {@link isNotifiable}; the cache warden reads it directly. */
  cache: boolean;
  /** Push when a machine's load stays above the alert rule set on its Machines page (ADR 0084). Default
   *  ON, unlike `cache`: a rule is the opt-in, set per machine, so this switch only silences rules the
   *  operator already asked for. Not an agent status; the machine watch reads it directly. */
  machines: boolean;
  /** No longer read for any decision: no ask and no card sends a notification (ADR 0179 addendum). The field stays,
   *  still parsed and written back, so a notify-prefs file round-trips between this build and an older one. */
  decisions: boolean;
  /** Let a needs-you push say what the agent waits on, in its own words: its question, or the command
   *  it wants to run, masked and cut (`waiting-words.ts`, ADR 0186). Default ON. Not an agent status;
   *  the coordinator reads it live when an alert fires. `[bridge] push_words = false` in the config
   *  turns the words off for the whole bridge whatever this says: an off anywhere is off. */
  words: boolean;
  /**
   * A push when a program in a pane asks for one (OSC 9 or OSC 777, ADR 0206, bridge/pane-notify.ts). Default
   * OFF, and a stored file without the key reads as off: a program chooses these words, so a person turns
   * them on. Only a multiplexer that declares `notification` (`MuxConfig.paneSignals`) can send one.
   */
  program: boolean;
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  blocked: true,
  done: false,
  individual: true,
  updates: true,
  cache: false,
  machines: true,
  decisions: true,
  words: true,
  program: false,
};

/**
 * Coerce an untrusted parsed value into a {@link NotifyPrefs}, filling any missing or non-boolean key
 * from the defaults. Pure + exported so the file-shape handling is unit-testable.
 */
export function coerceNotifyPrefs(raw: JsonValue | undefined): NotifyPrefs {
  const o: JsonObject =
    typeof raw === "object" && raw !== null && raw !== undefined && !Array.isArray(raw) ? raw : {};
  return {
    blocked: typeof o.blocked === "boolean" ? o.blocked : DEFAULT_NOTIFY_PREFS.blocked,
    done: typeof o.done === "boolean" ? o.done : DEFAULT_NOTIFY_PREFS.done,
    individual: typeof o.individual === "boolean" ? o.individual : DEFAULT_NOTIFY_PREFS.individual,
    updates: typeof o.updates === "boolean" ? o.updates : DEFAULT_NOTIFY_PREFS.updates,
    cache: typeof o.cache === "boolean" ? o.cache : DEFAULT_NOTIFY_PREFS.cache,
    machines: typeof o.machines === "boolean" ? o.machines : DEFAULT_NOTIFY_PREFS.machines,
    decisions: typeof o.decisions === "boolean" ? o.decisions : DEFAULT_NOTIFY_PREFS.decisions,
    words: typeof o.words === "boolean" ? o.words : DEFAULT_NOTIFY_PREFS.words,
    program: typeof o.program === "boolean" ? o.program : DEFAULT_NOTIFY_PREFS.program,
  };
}

export class NotifyPrefsStore {
  private prefs: NotifyPrefs = { ...DEFAULT_NOTIFY_PREFS };
  private readonly file: string;

  constructor(private readonly cfg: Config) {
    this.file = join(cfg.stateDir, "notify-prefs.json");
  }

  async load(): Promise<void> {
    try {
      this.prefs = coerceNotifyPrefs(await Bun.file(this.file).json());
    } catch {
      /* none saved yet — keep defaults */
    }
  }

  /** A copy of the current prefs (never the internal object, so callers can't mutate our state). */
  current(): NotifyPrefs {
    return { ...this.prefs };
  }

  /**
   * Whether a transition into `status` should notify, per the current prefs. Any status that isn't a
   * notifiable kind (idle/working/unknown) is always false — mirrors the coordinator's old static set.
   */
  isNotifiable(status: AgentStatus): boolean {
    if (status === "blocked") return this.prefs.blocked;
    if (status === "done") return this.prefs.done;
    return false;
  }

  /** Merge a partial patch (only booleans are applied), persist, and return the updated prefs. */
  async set(patch: Partial<NotifyPrefs>): Promise<NotifyPrefs> {
    // `Partial<NotifyPrefs>` already types each key `boolean | undefined`, so presence IS the test.
    if (patch.blocked !== undefined) this.prefs.blocked = patch.blocked;
    if (patch.done !== undefined) this.prefs.done = patch.done;
    if (patch.individual !== undefined) this.prefs.individual = patch.individual;
    if (patch.updates !== undefined) this.prefs.updates = patch.updates;
    if (patch.cache !== undefined) this.prefs.cache = patch.cache;
    if (patch.machines !== undefined) this.prefs.machines = patch.machines;
    if (patch.decisions !== undefined) this.prefs.decisions = patch.decisions;
    if (patch.words !== undefined) this.prefs.words = patch.words;
    if (patch.program !== undefined) this.prefs.program = patch.program;
    await this.save();
    return this.current();
  }

  /** Atomic, owner-only write: fresh temp file (mode 0600) then rename over the target. */
  private async save(): Promise<void> {
    await mkdir(this.cfg.stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.prefs, null, 2), { mode: 0o600 });
    await rename(tmp, this.file);
  }
}
