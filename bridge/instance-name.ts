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
// One guard catches the one unambiguous slip, a full name written into the variable where 1.31.0
// never ran under its reading ({@link fullNameSlip}); it adds a fix to a stop, and is not a second rule.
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
  if (value === "default") {
    const named = hasConfig(fullNameOf(value)) ? ` An instance named ${fullNameOf(value)} is here too: use --instance ${fullNameOf(value)} for it.` : "";
    return { ok: false, message: `no instance "default" here. The first instance is named collie: use --instance collie.${named}` };
  }
  const full = fullNameOf(value);
  if (INSTANCE_SHORT_PATTERN.test(value) && hasConfig(full)) {
    return { ok: false, message: `no instance "${value}" here. Its name is ${full}: use --instance ${full}.` };
  }
  return { ok: false, message: `no instance "${value}" here. ${rule(INSTANCE_SHORT_PATTERN.test(value) ? full : "collie-work")}` };
}

/** What the guard looks at: where configs live, the folder in use, the home, and a file probe. */
export interface SlipEvidence {
  readonly configRoot: string;
  readonly injectedDir: string | null;
  readonly home: string;
  readonly fileExists: (path: string) => boolean;
}

/**
 * The files 1.31.0 left behind when it ran as the instance `name` with the config folder
 * `configDir`: the systemd unit, the launchd agent, the pidfile and log of a bridge with no
 * supervisor, the Windows launcher's record, the `tailscale serve` record and the Windows task file. Each is named by the
 * instance (as `cli/unit.ts`, `cli/lifecycle.ts`, `cli/task-scheduler.ts` and `managedHandlerPath`
 * name them; `cli/instance-traces.test.ts` pins the two lists equal). The state folder is not one of
 * them: it is `COLLIE_STATE_DIR` or `~/.local/state/collie`, whatever the instance is called.
 */
export function instanceTraces(home: string, configDir: string, name: string): string[] {
  const suffix = instanceSuffixOf(name);
  return [
    join(home, ".config", "systemd", "user", `collie${suffix}.service`),
    join(home, "Library", "LaunchAgents", `herdr.collie${suffix}.plist`),
    join(configDir, `collie${suffix}.pid`),
    join(configDir, `collie${suffix}.log`),
    join(configDir, `collie${suffix}-processes`),
    join(configDir, `tailscale-managed-handler${suffix}`),
    join(configDir, `herdr.collie${suffix}.task.xml`),
  ];
}

/** The two ways the guard can read a full-name-shaped value. */
type SlipReading = { readonly kind: "none" } | { readonly kind: "slip"; readonly name: string } | { readonly kind: "ran"; readonly name: string };

/**
 * THE ONE GUARD: a full name written into `COLLIE_INSTANCE` where the 1.31.0 reading cannot be meant.
 * All four must hold for a slip: the value has the full-name shape; no config exists for the 1.31.0
 * reading (`herdr.collie-<value>`); a config exists for the value's own reading (the config folder in
 * use is `herdr.<value>`, or, with no folder in use yet, `herdr.<value>` exists); and 1.31.0 shows no
 * sign of ever having run under its reading ({@link instanceTraces}). With such a sign the install is
 * one 1.31.0 really ran: `ran`, and this build runs it as 1.31.0 did.
 */
function readSlip(raw: string | undefined, evidence: SlipEvidence): SlipReading {
  const value = (raw ?? "").trim();
  if (!isInstanceName(value)) return { kind: "none" };
  const folder = (name: string): string => join(evidence.configRoot, `herdr.${name}`);
  const doubled = fullNameOf(value);
  if (evidence.fileExists(join(folder(doubled), ".env"))) return { kind: "none" };
  // A config folder in use (injected, or resolved) must itself be `herdr.<value>`: then the folder and
  // the value name the same instance. With none, `herdr.<value>` must exist.
  const inUse = evidence.injectedDir === null ? null : (evidence.injectedDir.trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "");
  const own = inUse === null ? evidence.fileExists(join(folder(value), ".env")) : inUse === `herdr.${value}`;
  if (!own) return { kind: "none" };
  const configDir = evidence.injectedDir ?? folder(value);
  if (instanceTraces(evidence.home, configDir, doubled).some((path) => evidence.fileExists(path))) return { kind: "ran", name: doubled };
  return { kind: "slip", name: value };
}

/** The full name the person meant in the guard's case, or null (1.31.0's reading stands). */
export function fullNameSlip(raw: string | undefined, evidence: SlipEvidence): string | null {
  const reading = readSlip(raw, evidence);
  return reading.kind === "slip" ? reading.name : null;
}

/**
 * `doctor`'s note for an install 1.31.0 ran under a doubled name (`COLLIE_INSTANCE=collie-x` read as
 * `collie-collie-x`), or null. A note, not a fix: editing the line would leave that instance's unit
 * and records behind.
 */
export function doubledNameNote(raw: string | undefined, evidence: SlipEvidence): string | null {
  const reading = readSlip(raw, evidence);
  if (reading.kind !== "ran") return null;
  const value = (raw ?? "").trim();
  return (
    `note: this instance is named ${reading.name}, because COLLIE_INSTANCE=${value} takes the short word and Collie adds collie- in front. ` +
    `It has run under that name before, so it keeps that name and keeps working. A command reaches it with --instance ${reading.name}.`
  );
}

/**
 * The sentence for {@link fullNameSlip}, by where the wrong value sits. In a `.env` file (`from`), only
 * the file fix helps: `--instance` would read the same line again. In the process environment only,
 * both ways work: set the short word, or use `--instance` with the full name.
 */
export function slipSentence(value: string, from: string | null): string {
  const short = storedInstanceValue(value);
  if (from !== null) {
    const fix = short === null ? `remove that line from ${from}` : `write COLLIE_INSTANCE=${short} in ${from}`;
    return `COLLIE_INSTANCE=${value} (in ${from}) names no instance here. COLLIE_INSTANCE takes the short word: ${fix}.`;
  }
  const fix = short === null ? "unset it, or use --instance collie" : `set COLLIE_INSTANCE=${short}, or use --instance ${value}`;
  return `COLLIE_INSTANCE=${value} names no instance here. COLLIE_INSTANCE takes the short word: ${fix}.`;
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
  readonly home: string;
  readonly fileExists: (path: string) => boolean;
}): BridgeInstance {
  const slip = fullNameSlip(input.raw, { configRoot: join(input.configDir, ".."), injectedDir: input.configDir, home: input.home, fileExists: input.fileExists });
  if (slip !== null) return { name: slip, warning: slipSentence(slip, null) };
  return { name: fullNameOf(input.raw), warning: null };
}
