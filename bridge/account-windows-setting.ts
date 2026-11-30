// ── COLLIE_ACCOUNT_WINDOWS, READ ONCE ────────────────────────────────────────────────────────────
//
// `COLLIE_ACCOUNT_WINDOWS` / `[bridge] account_windows` names which account-window sources Collie
// reads (.adr/0191). Only `codex` has one: the windows Codex writes into its own session files.
// `claude` is accepted and has no effect: Claude's windows come from the wrapped statusLine and show
// whatever this setting says. Nothing here reads a login. A leaf
// module on purpose: the bridge config, the config file reader and the doctor all read the setting,
// and none of them should pull the service in.

/** Every id the setting knows, in table order. `claude` is accepted and governs nothing (see the header). */
export const ACCOUNT_WINDOW_HARNESSES = ["claude", "codex"] as const;

/** The ids on when the setting is unset, or says `on`. */
export const ACCOUNT_WINDOWS_DEFAULT: readonly string[] = ["claude", "codex"];

/**
 * Ids that named a source which read another program's login (`opencode`, `grok`). They were removed
 * (.adr/0191): in a list they are ignored like an unknown id, with their own warning.
 */
export const ACCOUNT_WINDOWS_REMOVED: readonly string[] = ["opencode", "opencode-go", "grok"];

const OFF_WORDS: ReadonlySet<string> = new Set(["0", "off", "false", "no"]);
const ON_WORDS: ReadonlySet<string> = new Set(["1", "on", "true", "yes"]);

/** How the operator wrote the setting. */
export type AccountWindowsForm = "unset" | "off" | "on" | "all" | "list";

export interface AccountWindowsSetting {
  readonly form: AccountWindowsForm;
  /** The harness ids that are on, in {@link ACCOUNT_WINDOW_HARNESSES} order. Empty means all off. */
  readonly harnesses: readonly string[];
  /** Set when the value held ids this build does not know: they are dropped, and only the known ids are on. */
  readonly unknown: readonly string[];
  /** Set when the value held ids of a removed source ({@link ACCOUNT_WINDOWS_REMOVED}): they are dropped too. */
  readonly removed: readonly string[];
}

/** The words `all`, `on`, `off` and the ids, for one sentence of help. */
export const ACCOUNT_WINDOWS_FORMS = `0/off/false/no, 1/on/true/yes, all, or a list of ${ACCOUNT_WINDOW_HARNESSES.join(", ")}`;

function ordered(ids: ReadonlySet<string>): string[] {
  return ACCOUNT_WINDOW_HARNESSES.filter((id) => ids.has(id));
}

/**
 * Read the setting's text. Case and spaces do not matter. Unset or blank is the default set. A list
 * keeps the ids this build knows and drops the rest, named in `unknown` (or `removed`) for a warning:
 * a typo never turns on a source the operator did not name, and a list with no known id shows no
 * windows at all. A list may not hold `off`, `on` or `all`; those stand alone, and inside a list they
 * are unknown ids.
 */
export function parseAccountWindowsSetting(raw: string | undefined): AccountWindowsSetting {
  const text = (raw ?? "").trim().toLowerCase();
  if (text === "") return { form: "unset", harnesses: ACCOUNT_WINDOWS_DEFAULT, unknown: [], removed: [] };
  if (OFF_WORDS.has(text)) return { form: "off", harnesses: [], unknown: [], removed: [] };
  if (ON_WORDS.has(text)) return { form: "on", harnesses: ACCOUNT_WINDOWS_DEFAULT, unknown: [], removed: [] };
  if (text === "all") return { form: "all", harnesses: ACCOUNT_WINDOW_HARNESSES, unknown: [], removed: [] };
  const ids = text
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  const known = (id: string): boolean => ACCOUNT_WINDOW_HARNESSES.some((name) => name === id);
  const removed = [...new Set(ids.filter((id) => ACCOUNT_WINDOWS_REMOVED.includes(id)))];
  const unknown = ids.filter((id) => !known(id) && !ACCOUNT_WINDOWS_REMOVED.includes(id));
  return { form: "list", harnesses: ordered(new Set(ids)), unknown: ids.length === 0 ? [text] : unknown, removed };
}

/** The warning for a value with unknown or removed ids, or null. Names the ids, never anything else. */
export function accountWindowsProblem(setting: AccountWindowsSetting): string | null {
  const parts: string[] = [];
  if (setting.removed.length > 0) {
    const shown = setting.removed.map((id) => JSON.stringify(id)).join(", ");
    parts.push(`${shown} ignored: removed, because Collie no longer reads another program's login`);
  }
  if (setting.unknown.length > 0) {
    const shown = setting.unknown.map((id) => JSON.stringify(id.slice(0, 32))).join(", ");
    parts.push(`unknown ${setting.unknown.length === 1 ? "id" : "ids"} ${shown} ignored; use ${ACCOUNT_WINDOWS_FORMS}`);
  }
  return parts.length === 0 ? null : parts.join("; ");
}
