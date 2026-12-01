// ── The name of an instance (ADR 0194) ───────────────────────────────────────
// WHICH instance a process is, is decided by the 1.31.0 rule, unchanged: `COLLIE_INSTANCE` (the
// short word `next`, absent for the first instance) from the merged environment, the `.env` over the
// process environment. That variable is the INTERNAL form everywhere: in the process environment, in a
// unit, in a `.env` file, in the update runner's values. It has one reading.
//
// The full name (`collie`, `collie-next`) exists at two edges only: a person's `--instance` going in
// ({@link readTypedInstance}, then {@link storedInstanceValue}), and every text and JSON going out
// ({@link fullNameOf}). It is also the name every on-disk name is built from ({@link instanceSuffixOf}),
// which gives exactly the names 1.31.0 gave.
//
// One guard catches the one unambiguous slip, a full name written into the variable
// ({@link fullNameSlip}); it adds a fix to a stop, and is not a second rule.
//
// Here in `bridge/` rather than `cli/` because the bridge reads the name too and must name the same
// files the CLI does; `cli/context.ts` re-exports it. The Herdr panel (`herdr-app-mod/collie/model.js`)
// keeps a copy of the pattern, because it cannot import from here.

import { join } from "node:path";

/** The full name of the host's first instance. An unset or empty `COLLIE_INSTANCE` means this one. */
export const DEFAULT_INSTANCE = "collie";

/**
 * The shape of a full name: `collie`, or `collie-` and 1 to 16 characters of `[a-z0-9-]`. The part
 * after `collie-` becomes the suffix of a unit name, a launchd label and file names, and none of those
 * forgive a space, a slash or a dot.
 */
export const INSTANCE_NAME_PATTERN = /^collie(-[a-z0-9-]{1,16})?$/;

/** The shape 1.31.0 accepted for `COLLIE_INSTANCE`, the internal short word. */
export const INSTANCE_SHORT_PATTERN = /^[a-z0-9-]{1,16}$/;

/** Whether `value` is a full name ({@link INSTANCE_NAME_PATTERN}). */
export const isInstanceName = (value: string): boolean => INSTANCE_NAME_PATTERN.test(value);

/**
 * The suffix every name on disk carries: `""` for `collie`, `-next` for `collie-next`. THE ONE
 * DERIVATION of the unit, the launchd label, the pidfile, the log, the ownership record, the Windows
 * records and the plugin config folder; with {@link fullNameOf} it is 1.31.0's `-<short>`, byte for byte.
 *
 * Throws on anything that does not start with `collie`: a short form that reached this far would
 * name another instance's files, and a throw is louder than a second service. The part after
 * `collie-` is not re-checked here: the CLI refuses a bad value before it runs, and the bridge names
 * its files as 1.31.0's did, `-<value>`, whatever value its unit gave it.
 */
export function instanceSuffixOf(name: string): string {
  if (name === DEFAULT_INSTANCE) return "";
  if (!name.startsWith(`${DEFAULT_INSTANCE}-`) || name.length === DEFAULT_INSTANCE.length + 1) {
    throw new Error(`"${name}" is not an instance name (collie or collie-<name>).`);
  }
  return name.slice(DEFAULT_INSTANCE.length);
}

/** The full name of the internal value: `collie` for none, `collie-<short>` otherwise (also for `default`). */
export function fullNameOf(short: string | null | undefined): string {
  const raw = (short ?? "").trim();
  return raw === "" ? DEFAULT_INSTANCE : `${DEFAULT_INSTANCE}-${raw}`;
}

/**
 * The internal value for a full name: the short word (`next` for `collie-next`), or `null` for
 * `collie`, which carries no value at all. Every value Collie writes for its own parts goes through here.
 */
export function storedInstanceValue(name: string): string | null {
  const suffix = instanceSuffixOf(name);
  return suffix === "" ? null : suffix.slice(1);
}

/** The naming rule in words, with an example. */
const rule = (example: string): string => `An instance is named collie, or collie- and a word, for example ${example}.`;

/** A typed `--instance` value, read: the full name, or the refusal (no instance list; the caller adds it). */
export type TypedInstance = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string };

/**
 * `--instance <value>` → the full name, or the refusal. A person types the full name only: an empty
 * value, `default` and a short word are refused, and a short word names its full name when
 * `hasConfig` says that instance is here.
 */
export function readTypedInstance(raw: string, hasConfig: (name: string) => boolean): TypedInstance {
  const value = raw.trim();
  if (isInstanceName(value)) return { ok: true, name: value };
  if (value === "") return { ok: false, message: `--instance needs a name. ${rule("collie-work")}` };
  if (value === "default") return { ok: false, message: `no instance "default" here. The first instance is named collie: use --instance collie.` };
  const full = fullNameOf(value);
  if (INSTANCE_SHORT_PATTERN.test(value) && hasConfig(full)) {
    return { ok: false, message: `no instance "${value}" here. Its name is ${full}: use --instance ${full}.` };
  }
  return { ok: false, message: `no instance "${value}" here. ${rule(INSTANCE_SHORT_PATTERN.test(value) ? full : "collie-work")}` };
}

/**
 * THE ONE GUARD: a full name written into `COLLIE_INSTANCE` where the 1.31.0 reading cannot be meant.
 * Returns the full name the person meant, or null. All three must hold: the value has the full-name
 * shape; no config exists for the 1.31.0 reading (`herdr.collie-<value>`); a config exists for the
 * value's own reading: the config folder in use is `herdr.<value>`, or, with no folder in use yet,
 * `herdr.<value>` exists.
 */
export function fullNameSlip(
  raw: string | undefined,
  evidence: { readonly configRoot: string; readonly injectedDir: string | null; readonly fileExists: (path: string) => boolean },
): string | null {
  const value = (raw ?? "").trim();
  if (!isInstanceName(value)) return null;
  const folder = (name: string): string => join(evidence.configRoot, `herdr.${name}`);
  if (evidence.fileExists(join(folder(fullNameOf(value)), ".env"))) return null;
  // A config folder in use (injected, or resolved) must itself be `herdr.<value>`: then the folder and
  // the value name the same instance. With none, `herdr.<value>` must exist.
  if (evidence.injectedDir === null) return evidence.fileExists(join(folder(value), ".env")) ? value : null;
  const inUse = evidence.injectedDir.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  return inUse === `herdr.${value}` ? value : null;
}

/** The sentence for {@link fullNameSlip}: the fix, and where the value came from. */
export function slipSentence(value: string, from: string | null): string {
  const where = from === null ? "" : ` (in ${from})`;
  const fix =
    value === DEFAULT_INSTANCE
      ? "unset it, or use --instance collie"
      : `write COLLIE_INSTANCE=${storedInstanceValue(value)}, or use --instance ${value}`;
  return `COLLIE_INSTANCE=${value}${where} names no instance here. COLLIE_INSTANCE takes the short word: ${fix}.`;
}

/** The bridge's name for itself, and the one line to log about it. */
export interface BridgeInstance {
  readonly name: string;
  readonly warning: string | null;
}

/**
 * The bridge's own full name: 1.31.0's reading of `COLLIE_INSTANCE` (which `_exec-bridge` already
 * resolved), except in the one guard's case, where it runs as the instance its folder names and says
 * so once. Never throws for the guard's case.
 */
export function bridgeInstanceName(input: {
  readonly raw: string | undefined;
  readonly configDir: string;
  readonly fileExists: (path: string) => boolean;
}): BridgeInstance {
  const slip = fullNameSlip(input.raw, { configRoot: join(input.configDir, ".."), injectedDir: input.configDir, fileExists: input.fileExists });
  if (slip !== null) return { name: slip, warning: slipSentence(slip, null) };
  return { name: fullNameOf(input.raw), warning: null };
}
