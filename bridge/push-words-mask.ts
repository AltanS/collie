import { MASK, redactText } from "./redact.ts";

// ── A SECRET IN AN AGENT'S WORDS NEVER REACHES A PUSH (ADR 0186) ─────────────────────────────────
//
// With push words on, a push can show the command an agent wants to run, and a command can hold a
// secret: `curl -H "Authorization: Basic …"`, `psql postgres://user:pass@host`, `--token abc`,
// `API_KEY=… make deploy`. A push shows on a lock screen and crosses a third-party push service.
//
// `redact.ts` is the shared masker, and it runs here first. It keeps to shapes that are secrets by
// construction, because it masks the terminal mirror, where a false hit hides the code an agent is
// writing. A push is one line on a lock screen, so a false hit costs a few characters and nothing
// else. This module therefore adds the shapes `redact.ts` leaves alone on purpose, for push words
// only, and ALWAYS (not only under `COLLIE_REDACT`):
//
//   • the value of a flag or a variable whose name says key, token, secret, password, auth or
//     credential, written with `=`, `:` or (for a flag) a space, of any length;
//   • the value of an `Authorization`, `Proxy-Authorization` or `Cookie` header, or of an `X-…` header
//     whose name says key, token or auth, up to its closing quote;
//   • the user and password of a URL (`scheme://user:pass@`), and a `-u`/`--user` value with a colon;
//   • a long run of letters and digits that looks random: 24 characters or more, at least one letter
//     and one digit, and about 3.5 bits of entropy a character. A git sha of lowercase hex is caught
//     too; that is the accepted cost.
//
// Every masked run is shown as four `•`, whatever its length, so the push does not say how long the
// secret was. The input is cut to {@link MASK_INPUT_MAX} characters first, so the work is bounded;
// the caller cuts the result to the push's 60 or 120 characters AFTER this ran, so a secret that
// straddles the cut is masked whole and no half of it is left.

/** How much of a text is masked. A push shows at most 120 characters of it. */
export const MASK_INPUT_MAX = 4096;

/** What a masked run looks like in a push. */
export const PUSH_MASK = MASK.repeat(4);

/** A name that says its value is a secret. Over-matches on purpose (`keyboard`, `author`). */
const SECRET_NAME = "[A-Za-z0-9_.-]*?(?:pass(?:word|wd|phrase)?|pwd|secret|token|key|auth|credential|cookie|session)[A-Za-z0-9_.-]*";

// A value: quoted (to its closing quote) or bare (to the next space or quote).
const VALUE = `(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"'\\\`]+)`;

/** `--api-key value`, `--token=value`, `-password value`. */
const SECRET_FLAG = new RegExp(`(?<![\\w-])(--?${SECRET_NAME})(=|[ \\t]+)(${VALUE})`, "gi");
/** `API_KEY=value`, `"token": "value"`, `password: value`. */
const SECRET_PAIR = new RegExp(`(?<![\\w-])(["']?${SECRET_NAME}["']?)([ \\t]{0,3}[:=][ \\t]{0,3})(${VALUE})`, "gi");
/** `Authorization: Basic abc`, `Cookie: a=b; c=d`, `X-Api-Key: abc`, to the closing quote or the end. */
const SECRET_HEADER = /\b((?:proxy-)?authorization|cookie|x-[a-z0-9-]*(?:key|token|auth)[a-z0-9-]*)([ \t]*:[ \t]*)([^"'\n]+)/gi;
/** `scheme://user:password@`. */
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:"']+:[^\s/@"']+@/gi;
/** `-u user:password`, `--user user:password`. */
const USER_FLAG = /(?<![\w-])(-u|--user)(=|[ \t]+)(["']?)[^\s"':]+:[^\s"']+\3/g;
/** A run that may be a bare token. Judged by {@link looksRandom}. */
const LONG_RUN = /[A-Za-z0-9+_=-]{24,}/g;

/** Shannon entropy of a string, in bits a character. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let bits = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** Whether a long run reads like a key and not like a word, a path or a kebab-case name. */
function looksRandom(run: string): boolean {
  if (!/[0-9]/.test(run) || !/[A-Za-z]/.test(run)) return false;
  return entropy(run) >= 3.5;
}

/** The value of a pair, masked; an empty value or a value that is already masked stays. */
function maskValue(value: string): string {
  const quote = value.startsWith('"') || value.startsWith("'") ? value[0]! : "";
  const inner = quote === "" ? value : value.slice(1, -1);
  if (inner === "" || inner.startsWith("$") || /^•+$/.test(inner)) return value;
  return `${quote}${PUSH_MASK}${quote}`;
}

/**
 * An agent's words with every secret shape masked, for a push. Run it on the whole text, before the
 * text is cut to the push's length. Pure; never throws.
 */
export function maskPushWords(text: string): string {
  let out = redactText(text.slice(0, MASK_INPUT_MAX));
  out = out.replace(URL_USERINFO, (_m, scheme: string) => `${scheme}${PUSH_MASK}@`);
  out = out.replace(USER_FLAG, (_m, flag: string, sep: string) => `${flag}${sep}${PUSH_MASK}`);
  out = out.replace(SECRET_HEADER, (_m, name: string, sep: string) => `${name}${sep}${PUSH_MASK}`);
  out = out.replace(SECRET_FLAG, (_m, flag: string, sep: string, value: string) => `${flag}${sep}${maskValue(value)}`);
  out = out.replace(SECRET_PAIR, (_m, name: string, sep: string, value: string) => `${name}${sep}${maskValue(value)}`);
  out = out.replace(LONG_RUN, (run) => (looksRandom(run) ? PUSH_MASK : run));
  // `redact.ts` keeps a vendor prefix and the length; a push keeps neither.
  return out.replace(/[A-Za-z0-9_-]{0,4}•{2,}/g, PUSH_MASK);
}
