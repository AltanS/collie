// ── The name of an instance (ADR 0194) ───────────────────────────────────────
// A person types and reads ONE name, the full name: `collie` for the host's first instance,
// `collie-<x>` for another one. It is the name its config folder, its service and its Herdr plugin id
// already carry, so `collie status`, `systemctl --user status` and the folder list say the same word.
//
// WHAT COLLIE STORES AND PASSES BETWEEN ITS OWN PARTS STAYS WHAT 1.31.0 STORED AND PASSED: the short
// word (`next`) in the service definition's `--instance` marker and `COLLIE_INSTANCE`, in the
// environment `_exec-bridge` hands the bridge, in the update runner's values, in the hook-target record
// and in the line `crew add` writes. {@link storedInstanceValue} is that form. An older build can then
// always stop, restart and read an install; nothing on disk is renamed and no file is rewritten.
//
// Reading takes both forms. The config folder in use decides first ({@link folderInstanceName}): a
// folder named `herdr.collie-next` IS the instance `collie-next`, whatever the value says. Without
// such a folder, {@link readInstanceValue} reads the value.
//
// Here in `bridge/` rather than `cli/` because the bridge reads the name too and must name the same
// files the CLI does; `cli/context.ts` re-exports it. The Herdr panel (`herdr-app-mod/collie/model.js`)
// keeps a copy of the pattern, because it cannot import from here.

import { join } from "node:path";

/** The name of the host's first instance. An unset or empty `COLLIE_INSTANCE` means this one. */
export const DEFAULT_INSTANCE = "collie";

/**
 * The shape of an instance name: `collie`, or `collie-` and 1 to 16 characters of `[a-z0-9-]`. The
 * part after `collie-` becomes the suffix of a unit name, a launchd label and file names, and none of
 * those forgive a space, a slash or a dot.
 */
export const INSTANCE_NAME_PATTERN = /^collie(-[a-z0-9-]{1,16})?$/;

/** Whether `value` is an instance name ({@link INSTANCE_NAME_PATTERN}). */
export const isInstanceName = (value: string): boolean => INSTANCE_NAME_PATTERN.test(value);

/** The stored short form (`next`), the shape 1.31.0 accepted for `COLLIE_INSTANCE`. */
const SHORT_PATTERN = /^[a-z0-9-]{1,16}$/;

/** The config folder of an instance: `herdr.collie`, `herdr.collie-next`. */
const FOLDER_PATTERN = /^herdr\.(collie(?:-[a-z0-9-]{1,16})?)$/;

/**
 * The suffix every name on disk carries: `""` for `collie`, `-next` for `collie-next`. THE ONE
 * DERIVATION of the unit (`collie-next.service`), the launchd label, the pidfile, the log, the
 * ownership record, the Windows records and the plugin config folder, so none of them is renamed.
 *
 * Throws on anything that is not a full name: a short form that reached this far would name another
 * instance's files, and a throw is louder than a second service.
 */
export function instanceSuffixOf(name: string): string {
  if (!isInstanceName(name)) throw new Error(`"${name}" is not an instance name (collie or collie-<name>).`);
  return name.slice(DEFAULT_INSTANCE.length);
}

/**
 * The form 1.31.0 stored and passed for `name`: the short word (`next` for `collie-next`), or `null`
 * for `collie`, which carries no name at all. Every value Collie writes for its own parts goes
 * through here, so an older build reads it on a roll back.
 */
export function storedInstanceValue(name: string): string | null {
  const suffix = instanceSuffixOf(name);
  return suffix === "" ? null : suffix.slice(1);
}

/** The instance a config folder belongs to by its name (`herdr.collie-next` → `collie-next`), or null. */
export function folderInstanceName(dir: string): string | null {
  // Either separator, so a Windows path reads the same on every host.
  const last = dir.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const match = FOLDER_PATTERN.exec(last);
  return match?.[1] ?? null;
}

/**
 * Whether a stored `COLLIE_INSTANCE` value names the instance `name`: empty (no name given), the full
 * name, or the short form 1.31.0 stored. Used where the config folder already decided the name.
 */
export function valueAgrees(raw: string, name: string): boolean {
  const value = raw.trim();
  return value === "" || value === name || `${DEFAULT_INSTANCE}-${value}` === name;
}

/** Where a value came from: typed by a person (`--instance`), or stored (`.env`, a service definition, the environment). */
export type InstanceSource = "typed" | "stored";

/** What {@link readInstanceValue} decided. `legacy` is true when a stored short value was mapped to the full name. */
export type InstanceReading =
  | { readonly ok: true; readonly name: string; readonly legacy: boolean }
  | { readonly ok: false; readonly kind: "unusable" | "unknown" | "ambiguous"; readonly message: string };

/** The evidence on disk {@link readInstanceValue} decides by. */
export interface InstanceEvidence {
  /**
   * Whether the config folder of the instance called `name` holds a `.env`: `herdr.collie/.env` (or
   * the legacy `~/.config/collie/.env`) for `collie`, `herdr.<name>/.env` otherwise.
   */
  readonly hasConfig: (name: string) => boolean;
  /** The config folder of `name` (`…/herdr.collie-next`), shown in a refusal. */
  readonly folderOf: (name: string) => string;
  /**
   * A config folder that was REALLY injected (`HERDR_PLUGIN_CONFIG_DIR`, as the unit and a Herdr
   * action set it), else null. A stored short value with no folder of its own is read under it, and
   * only under it: without one, a short word with no folder is refused, a typo included.
   */
  readonly injectedDir?: string | null;
}

/** The naming rule in words, with an example. */
const rule = (example: string): string => `An instance is named collie, or collie- and a word, for example ${example}.`;

/** A good example name for `word`: `collie-<word>` when the word fits, else `collie-work`. */
const exampleFor = (word: string): string => (SHORT_PATTERN.test(word) && word !== DEFAULT_INSTANCE ? `${DEFAULT_INSTANCE}-${word}` : "collie-work");

/**
 * A raw `COLLIE_INSTANCE` or `--instance` value → the full name, or the refusal. Pure: the evidence
 * comes in as functions. A TYPED refusal names no instance list; the caller adds this machine's.
 *
 * - TYPED (`--instance`): only a full name. Empty is refused (it is not the first instance). `default`
 *   is refused with `collie`; a short word is refused with its full name when that instance is here.
 * - STORED (the process environment, the instance `.env`): empty is `collie`. A full name is read as
 *   it is. A short word is LEGACY when the folder `herdr.collie-<word>` holds a `.env`, or when a
 *   config folder was really injected; otherwise it is refused, naming the folder it looked for. A
 *   value with both readings (an old short name that itself started with `collie`, such as `collie-x`
 *   with the folder `herdr.collie-collie-x`) is decided by which folder has the `.env`, and refused
 *   when both do. Where a config folder is in use the caller lets the folder decide before this runs
 *   ({@link folderInstanceName}), so this refusal is only met without one.
 */
export function readInstanceValue(raw: string, source: InstanceSource, evidence: InstanceEvidence): InstanceReading {
  const value = raw.trim();
  const full = isInstanceName(value);
  const legacyName = SHORT_PATTERN.test(value) ? `${DEFAULT_INSTANCE}-${value}` : null;
  if (source === "typed") return readTyped(value, full, legacyName, evidence);
  if (value === "") return { ok: true, name: DEFAULT_INSTANCE, legacy: false };
  if (!full && legacyName === null) {
    return {
      ok: false,
      kind: "unusable",
      message:
        `COLLIE_INSTANCE="${value}" is not an instance name. An instance is named collie, or collie- and a word of ` +
        "up to 16 lowercase letters, digits and dashes, for example collie-work.",
    };
  }
  if (!full && legacyName !== null) {
    if (evidence.hasConfig(legacyName) || isInjected(evidence)) return { ok: true, name: legacyName, legacy: true };
    return {
      ok: false,
      kind: "unknown",
      message: `COLLIE_INSTANCE="${value}" names no instance here: there is no ${join(evidence.folderOf(legacyName), ".env")}. ${rule(legacyName)}`,
    };
  }
  if (legacyName === null) return { ok: true, name: value, legacy: false };
  // Both readings are possible: the evidence decides.
  const fullHas = evidence.hasConfig(value);
  const legacyHas = evidence.hasConfig(legacyName);
  if (fullHas && legacyHas) {
    return {
      ok: false,
      kind: "ambiguous",
      message:
        `COLLIE_INSTANCE="${value}" can name two instances here: both ${join(evidence.folderOf(value), ".env")} and ` +
        `${join(evidence.folderOf(legacyName), ".env")} exist. Write the full name of the one you mean, for example ` +
        `COLLIE_INSTANCE=${legacyName}.`,
    };
  }
  if (legacyHas) return { ok: true, name: legacyName, legacy: true };
  return { ok: true, name: value, legacy: false };
}

function readTyped(value: string, full: boolean, legacyName: string | null, evidence: InstanceEvidence): InstanceReading {
  if (full) return { ok: true, name: value, legacy: false };
  if (value === "") return { ok: false, kind: "unknown", message: `--instance needs a name. ${rule("collie-work")}` };
  if (value === "default") {
    return { ok: false, kind: "unknown", message: `no instance "default" here. The first instance is named collie: use --instance collie.` };
  }
  if (legacyName !== null && evidence.hasConfig(legacyName)) {
    return { ok: false, kind: "unknown", message: `no instance "${value}" here. Its name is ${legacyName}: use --instance ${legacyName}.` };
  }
  return { ok: false, kind: "unknown", message: `no instance "${value}" here. ${rule(exampleFor(value))}` };
}

const isInjected = (evidence: InstanceEvidence): boolean => (evidence.injectedDir ?? "").trim() !== "";

/** The bridge's name for itself, the line to log about it, and whether it may act on its front door. */
export interface BridgeInstance {
  readonly name: string;
  readonly warning: string | null;
  /**
   * False when the name is a guess (no config folder named for an instance, and a value that could
   * not be read): the bridge still starts, but it creates, adopts and removes no front-door ownership
   * record and leaves `tailscale serve` alone, because the record it would touch may be another
   * instance's.
   */
  readonly trusted: boolean;
}

/**
 * The bridge's own name. The config folder in use decides when it is named for an instance
 * (`herdr.collie-next`); a `COLLIE_INSTANCE` that disagrees loses to it, with one log line. Without
 * such a folder the value is read as stored config, with the folder as evidence only when it was
 * really injected. Never throws: the bridge must come up, so a value it cannot read is `collie`,
 * untrusted, with the reason.
 */
export function bridgeInstanceName(input: {
  readonly raw: string | undefined;
  readonly configDir: string;
  readonly injected: boolean;
  readonly fileExists: (path: string) => boolean;
}): BridgeInstance {
  const raw = input.raw ?? "";
  const fromFolder = folderInstanceName(input.configDir);
  if (fromFolder !== null) {
    // `default` beside the first instance's folder is the instance 1.31.0 ran as `default` (the CLI's
    // `loadContext` reads it the same way), so the bridge keeps that name.
    if (fromFolder === DEFAULT_INSTANCE && raw.trim() === "default") return { name: `${DEFAULT_INSTANCE}-default`, warning: null, trusted: true };
    if (valueAgrees(raw, fromFolder)) return { name: fromFolder, warning: null, trusted: true };
    return {
      name: fromFolder,
      warning: `COLLIE_INSTANCE="${raw.trim()}" does not match the config folder ${input.configDir}; this bridge is the instance ${fromFolder}, as its folder says.`,
      trusted: true,
    };
  }
  const root = join(input.configDir, "..");
  const reading = readInstanceValue(raw, "stored", {
    folderOf: (name) => join(root, `herdr.${name}`),
    hasConfig: (name) => input.fileExists(join(root, `herdr.${name}`, ".env")),
    injectedDir: input.injected ? input.configDir : null,
  });
  if (reading.ok) return { name: reading.name, warning: null, trusted: true };
  return {
    name: DEFAULT_INSTANCE,
    warning: `${reading.message} The bridge runs as ${DEFAULT_INSTANCE}, and leaves the front-door record and tailscale serve alone until its name is fixed.`,
    trusted: false,
  };
}
