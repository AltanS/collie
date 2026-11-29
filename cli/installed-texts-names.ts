import { personalNames } from "../web/e2e/rig/replay/cassette.ts";

/**
 * Words the installed texts must hold: the product, its commands and the harnesses and multiplexers it names.
 * A machine whose user name or host name is one of them (the Windows test VM's user is the product name) would
 * make the guard fail on every text, so the guard leaves such a name out. A short name (under four characters:
 * `pi`, `omp`) is already left out by `personalNames`.
 */
const PRODUCT_WORDS: ReadonlySet<string> = new Set([
  "collie", "colliepwa", "walky", "talky", "walkytalky", "crew", "hill", "tricks", "herdr", "tmux", "zellij", "claude",
  "codex", "opencode", "hermes", "gemini", "cursor", "copilot", "kimi", "droid", "devin", "aider", "next", "stable", "edge",
]);

/**
 * The names the installed-texts guard looks for: this machine's user name and host name (`personalNames`, read
 * from the OS at run time), without a name that is a product word. Both are parameters so a test can inject one.
 * A real personal name stays checked.
 */
export function guardedNames(user?: string | null, host?: string): string[] {
  return personalNames(user, host).filter((name) => !PRODUCT_WORDS.has(name));
}
