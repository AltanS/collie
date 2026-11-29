import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { InstallKind } from "../cli/install-kind.ts";
import { asJsonNumber, asJsonObject, asJsonString, parseJson, type JsonObject, type JsonValue } from "../web/src/lib/json.ts";
import { TROUBLE_STAGES } from "../web/src/lib/report/trouble.ts";
import { settingByEnv } from "./config-schema.ts";
import { sourceOf, type ConfigFileLayer, type Environment } from "./config-source.ts";
import { AGENT_ALIASES, KNOWN_HARNESS_NAMES } from "./journal/registry.ts";
import { MUX_ADAPTERS } from "./mux/registry.ts";
import { UPDATE_MIRROR_ENV } from "./update.ts";
import { diskWriter, type ReleaseLine, type UpdateLineWriter } from "./update-line.ts";
import type { CrewMode } from "./types.ts";
import { developmentBase } from "./version.ts";
import { isRequestId } from "./worktree-receipts.ts";

// ── THE ANONYMOUS INSTALL PING (M86 spec 01) ────────────────────────────────────────────────────
//
// Once a day, at most, a bridge tells Collie's own endpoint that one install exists: a random ID,
// the UTC day, the version, the OS, the CPU, the install kind, the release line and the crew role
// (alone, leading a crew, or a member), and, from v3, which agent programs ran on which multiplexers.
// Nothing else.
// No pane, no host name, no path. The ID is made on this machine, lives in `telemetry.json` in the
// state folder and is deleted the moment the ping is off for any reason.
//
// THE TROUBLE TALLY (M86 spec 05, shape B, Altan 2026-11-06). When the phone shows one of its two
// trouble cards ("Cannot read a dialog", "Send not landing") it tells this bridge once, and the next
// ping carries how often since the last one: per kind, with the agent program's name and version and
// the multiplexer, and a count. A dialog row may carry a sixth field, `screen` (1.27.4): 8 hex
// characters the phone hashed from the dialog's key-hint row only, never a row with the person's text,
// and absent when that row did not look like key hints. Exactly those fields, never what was said
// or shown. A row without `screen` leaves byte for byte as before. The tally lives in the same file, is
// cleared with the ID when the ping is off, and is cleared when it went out.
//
// OUTLINE AND STAGE (ping v4). A dialog row may also carry `outline`: 8 hex characters the phone hashed
// from a skeleton of the rows the card was drawn from (web/src/lib/report/outline.ts). The skeleton holds one
// class word per row from a closed set (rule, option, checkbox, cursor, keys, text, blank) and, on an
// option, checkbox or key-hint row only, the words of one fixed list of key names and dialog verbs
// (esc, enter, yes, no, allow, cancel, ...). Every other word, number, path and symbol is dropped before
// the hash, so an outline can never hold, or be a hash of, anything a person or an agent wrote; it tells
// a yes/no permission from a pick list or a trust prompt. A send row may carry `stage`: one code from a
// closed list (`TROUBLE_STAGES`, web/src/lib/report/trouble.ts), the Send Protocol's own reason on the
// newest failed send of the streak (`submit_failed`, `mismatch`, `no_evidence`, ...); any other word is
// dropped, never sent as free text. A row without either leaves byte for byte as a v3 row.
//
// THE USAGE TALLY (ping v3). The ping also carries `usage`: which agent programs ran on which
// multiplexers since the last ping, about a day. One row per pair, `{ harness, mux, linked }`, and
// presence only: `linked` is true when at least one session of the pair had the optional data link on (a
// part bound to its pane, `collie harness link`). No count, no name, path, title, id, prompt, model or
// timing. Both words come from closed lists this build already has (the journal registry's agent names
// and the mux registry's ids); any other word is `other`. The bridge samples each session's panes at most
// every 30 seconds and keeps only the set of pairs, never a pane or a session. A trouble row gains the
// same `linked` flag: true when the pane it came from was linked at that moment. Each bridge reports its
// own panes: a crew member pings for itself as role `member`. The same switches turn it off, and the
// tally is cleared with the ID.
//
// FUNCTIONAL CORE, IMPERATIVE SHELL. {@link telemetryState}, {@link buildPing}, {@link shouldSend}
// and {@link resolveTelemetryUrl} are pure and carry the whole contract. {@link createTelemetry} is
// the thin shell: it reads and writes the state file and makes the one request through an injected
// `fetch`, so a test never reaches the real endpoint.
//
// THE SWITCHES, in the order that decides. Any off switch wins; an on word never beats an off:
//   1. DO_NOT_TRACK                      off
//   2. a URL override that is not vetted off
//   3. COLLIE_TELEMETRY / config off     off  (env or config; a value nobody knows reads as off)
//   4. CI set                            off
//   5. a rehearsal mirror                off
//   6. a development build               off  (even with state copied from an install that had it on)
//   7. the phone's switch "off"          off
//   8. COLLIE_TELEMETRY / config on      on   (env or config)
//   9. the phone's switch "on"           on
//  10. default                           on
// Env or config off cannot be undone from the phone, and neither can CI, a mirror or a dev build.
// An explicit COLLIE_TELEMETRY=1 does not beat DO_NOT_TRACK or the phone's "off".
// THE SWITCH FAILS CLOSED. `0 false off no` are off, `1 true on yes` are on, an empty value is no vote,
// and ANY OTHER value (a typo such as `COLLIE_TELEMETRY=ofF1`) is off, with a warning from the boot log
// and `collie doctor`. DO_NOT_TRACK is the one exception, by its own convention: anything but `0` is off.
// A COLLIE_TELEMETRY_URL that is not https (or http to loopback) is its own
// refusal: it turns the ping off, because a ping to an address nobody vetted is not a ping.

/** Where the ping goes unless {@link TELEMETRY_URL_ENV} says otherwise. */
export const TELEMETRY_URL = "https://ping.colliepwa.dev/v1/ping";

/** The test seam that moves the endpoint. Also a settings row. */
export const TELEMETRY_URL_ENV = "COLLIE_TELEMETRY_URL";

/** The state file's name inside the state folder. */
export const TELEMETRY_FILE = "telemetry.json";

/** The ping's schema number, the `v` field. v2 had ten keys, v3 adds `usage`, v4 adds the trouble rows' optional `outline` and `stage`. */
export const PING_SCHEMA = 4;

/** The wait before an install's first ping. A person has a day to read the notice and say no. */
export const FIRST_PING_DELAY_MS = 24 * 60 * 60 * 1000;

/** One request, one try, then it is dropped. */
export const PING_TIMEOUT_MS = 5000;

/** The fixed user agent. It names the feature and nothing about the build. */
export const PING_USER_AGENT = "collie-ping";

/** First check 10 minutes after boot, then hourly. Each tick only asks {@link shouldSend}. */
export const TELEMETRY_FIRST_DELAY_MS = 10 * 60 * 1000;
export const TELEMETRY_INTERVAL_MS = 60 * 60 * 1000;

/** Which switch decided. A closed set, so the phone never parses a string. */
export type TelemetryDecider =
  | "do_not_track"
  | "env"
  | "config"
  | "settings"
  | "ci"
  | "mirror"
  | "dev_build"
  | "url"
  | "default";

/** The phone's two words. */
export type TelemetrySetting = "on" | "off";

/** Where `COLLIE_TELEMETRY` came from: the process environment, or a `config.toml`. */
export type TelemetryOrigin = "env" | "config";

export interface TelemetryState {
  readonly on: boolean;
  readonly decidedBy: TelemetryDecider;
}

export interface TelemetryStateInput {
  /** The effective environment: `process.env` with the config file layer already applied. */
  readonly env: Environment;
  /** Whether a set `COLLIE_TELEMETRY` came from the environment or from the config file. */
  readonly origin: TelemetryOrigin;
  /** The phone's switch from `telemetry.json`, or null when it never made one. */
  readonly setting: TelemetrySetting | null;
  /** This build's version as it reports itself, e.g. `1.26.0-dev+1530ff7cb0`. */
  readonly version: string;
}

const OFF_WORDS: ReadonlySet<string> = new Set(["0", "false", "no", "off"]);
const ON_WORDS: ReadonlySet<string> = new Set(["1", "true", "yes", "on"]);

/** What `COLLIE_TELEMETRY` says: a vote on, a vote off, no vote, or a value nobody knows. */
export type TelemetrySwitch =
  | { readonly kind: "unset" }
  | { readonly kind: "on" }
  | { readonly kind: "off" }
  | { readonly kind: "unknown"; readonly value: string };

/** Read `COLLIE_TELEMETRY` (after the config file's layer): the words, any case, trimmed. Empty is no vote. */
export function readTelemetrySwitch(raw: string | undefined): TelemetrySwitch {
  const value = raw?.trim() ?? "";
  if (value === "") return { kind: "unset" };
  const word = value.toLowerCase();
  if (OFF_WORDS.has(word)) return { kind: "off" };
  if (ON_WORDS.has(word)) return { kind: "on" };
  return { kind: "unknown", value };
}

/** The sentence for a value nobody knows, or null when the switch is fine. For the boot log and `collie doctor`. */
export function telemetrySwitchWarning(env: Environment): string | null {
  const read = readTelemetrySwitch(env.COLLIE_TELEMETRY);
  if (read.kind !== "unknown") return null;
  return `COLLIE_TELEMETRY=${read.value} is not a known value, read as off`;
}

/** A variable that is set to something other than nothing. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== "";
}

/**
 * Where the ping goes: the default, or the override when it is https, or http to 127.0.0.1 or
 * localhost (a test server). Anything else is refused with the value, and the ping is off.
 */
export function resolveTelemetryUrl(
  env: Environment,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly value: string } {
  const raw = env[TELEMETRY_URL_ENV]?.trim() ?? "";
  if (raw === "") return { ok: true, url: TELEMETRY_URL };
  const parsed = URL.parse(raw);
  if (parsed === null || parsed.username !== "" || parsed.password !== "") return { ok: false, value: raw };
  if (parsed.protocol === "https:") return { ok: true, url: raw };
  const isLoopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  if (parsed.protocol === "http:" && isLoopback) return { ok: true, url: raw };
  return { ok: false, value: raw };
}

/** The refusal sentence for a URL override, for the boot log and the doctor line. */
export const telemetryUrlRefusal = (value: string): string =>
  `${TELEMETRY_URL_ENV}='${value}' is not an https URL (or http to 127.0.0.1 or localhost). The install ping is off.`;

/** Whether the ping is on, and which switch decided. The whole off-switch contract, pure. */
export function telemetryState(input: TelemetryStateInput): TelemetryState {
  const { env } = input;
  const doNotTrack = env.DO_NOT_TRACK;
  if (isSet(doNotTrack) && doNotTrack?.trim() !== "0") return { on: false, decidedBy: "do_not_track" };
  if (!resolveTelemetryUrl(env).ok) return { on: false, decidedBy: "url" };
  const vote = readTelemetrySwitch(env.COLLIE_TELEMETRY).kind;
  // An unknown value is off, and decided by the same origin as an off word: the card says the same line.
  if (vote === "off" || vote === "unknown") return { on: false, decidedBy: input.origin };
  if (isSet(env.CI)) return { on: false, decidedBy: "ci" };
  if (isSet(env[UPDATE_MIRROR_ENV])) return { on: false, decidedBy: "mirror" };
  if (developmentBase(input.version) !== null) return { on: false, decidedBy: "dev_build" };
  if (input.setting === "off") return { on: false, decidedBy: "settings" };
  if (vote === "on") return { on: true, decidedBy: input.origin };
  if (input.setting === "on") return { on: true, decidedBy: "settings" };
  return { on: true, decidedBy: "default" };
}

/** The one info line `collie doctor` prints for the ping. Never a warning: off is a choice. */
export function telemetryDoctorLine(a: { readonly state: TelemetryState; readonly env: Environment }): string {
  const { on, decidedBy } = a.state;
  const word = on ? "on" : "off";
  const reasons = {
    do_not_track: "DO_NOT_TRACK",
    env: "COLLIE_TELEMETRY",
    config: "config.toml, telemetry",
    settings: "set on the phone",
    ci: "CI is set",
    mirror: `${UPDATE_MIRROR_ENV} is set`,
    dev_build: "development build",
    url: `${TELEMETRY_URL_ENV} is not an https URL`,
    default: "default",
  } satisfies Record<TelemetryDecider, string>;
  return `${word} (${reasons[decidedBy]})`;
}

/** Each switch as a noun, for "decided by ...": the boot line and `collie doctor` print these. */
export const TELEMETRY_DECIDERS = {
  do_not_track: "DO_NOT_TRACK",
  env: "COLLIE_TELEMETRY",
  config: "config.toml",
  settings: "the phone's switch",
  ci: "CI",
  mirror: UPDATE_MIRROR_ENV,
  dev_build: "the development build",
  url: TELEMETRY_URL_ENV,
  default: "default",
} as const satisfies Record<TelemetryDecider, string>;

/** A decider off the wire, or undefined when the word is not in the closed set. */
export function parseTelemetryDecider(value: string | undefined): TelemetryDecider | undefined {
  return Object.keys(TELEMETRY_DECIDERS).find((known): known is TelemetryDecider => known === value);
}

/** The docs address the boot line points at, relative to the repository's `docs/` folder. */
export const TELEMETRY_DOCS_REF = "docs/security.md#what-leaves-your-machine";

/** `2026-11-05 14:10 UTC`: an instant to the minute, in the zone the ping itself counts days in. */
export const utcMinute = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * The one line a bridge logs at every start (M86 spec 01). A headless machine has no phone, so this
 * line is its notice: what the count is doing, which switch decided, when the first ping may go, and
 * how to say no. Off keeps it short, because there is nothing to announce. Pure.
 */
export function telemetryBootLine(a: {
  readonly state: TelemetryState;
  readonly record: Pick<TelemetryRecord, "firstSeenAt" | "lastSentDay">;
  readonly now: number;
  readonly env: Environment;
}): string {
  if (!a.state.on) return `install count: ${telemetryDoctorLine({ state: a.state, env: a.env })}`;
  const firstAt = a.record.firstSeenAt === null ? null : a.record.firstSeenAt + FIRST_PING_DELAY_MS;
  const when =
    firstAt !== null && firstAt > a.now
      ? `first ping after ${utcMinute(firstAt)}`
      : a.record.lastSentDay !== null
        ? `last send attempt ${a.record.lastSentDay}`
        : "first ping is due";
  return `install count: on, decided by ${TELEMETRY_DECIDERS[a.state.decidedBy]}; ${when}; off with COLLIE_TELEMETRY=0 in the service .env, ${TELEMETRY_DOCS_REF}`;
}

/** Where `COLLIE_TELEMETRY` came from, given the effective environment and the config layer under it. */
export function telemetryOrigin(env: Environment, layer: ConfigFileLayer): TelemetryOrigin {
  const row = settingByEnv("COLLIE_TELEMETRY");
  if (row === undefined) return "env";
  return sourceOf(row, env, layer) === "env" ? "env" : "config";
}

/** The ping, exactly. A test pins the key set, so a new field breaks a test on purpose. */
export type TelemetryPing = {
  readonly v: typeof PING_SCHEMA;
  readonly id: string;
  readonly day: string;
  readonly version: string;
  readonly os: string;
  readonly arch: string;
  readonly install: InstallKind["kind"];
  readonly line: ReleaseLine;
  readonly role: PingRole;
  /** A fresh array per ping (mutable only so the ping is a `JsonObject`). */
  readonly trouble: TroubleRow[];
  /** The agent and multiplexer pairs that ran since the last ping, with whether the data link was on; `[]` when none. A fresh array per ping. */
  readonly usage: UsageRow[];
};

/** Whether this bridge runs alone, leads a crew or is a member. The count tells setups from machines. */
export type PingRole = "solo" | "lead" | "member";

/** The crew mode as the ping names it: a peer (a member, or a deputy that is not the lead) is a `member`. */
export function pingRole(mode: CrewMode): PingRole {
  if (mode === "solo") return "solo";
  if (mode === "lead") return "lead";
  return "member";
}

export function buildPing(a: {
  readonly id: string;
  readonly day: string;
  readonly version: string;
  readonly os: string;
  readonly arch: string;
  readonly installKind: InstallKind["kind"];
  readonly line: ReleaseLine;
  readonly role: PingRole;
  readonly trouble: readonly TroubleRow[];
  readonly usage: readonly UsageRow[];
}): TelemetryPing {
  return {
    v: PING_SCHEMA,
    id: a.id,
    day: a.day,
    version: a.version,
    os: a.os,
    arch: a.arch,
    install: a.installKind,
    line: a.line,
    role: a.role,
    // Each row rebuilt with its fields, so nothing a record file grew can ride along. `screen`, `outline`
    // and `stage` only when the row has one (v4); `linked` always (v3), before `count`.
    trouble: a.trouble.map((row) => ({
      kind: row.kind,
      harness: row.harness,
      version: row.version,
      mux: row.mux,
      ...troubleExtrasOf(row),
      linked: row.linked === true,
      count: row.count,
    })),
    usage: usageRowsOf(a.usage),
  };
}

/** The version the ping carries: the release version, without the `+sha` build tail. */
export function pingVersion(reported: string): string {
  const plus = reported.indexOf("+");
  return (plus < 0 ? reported : reported.slice(0, plus)).trim();
}

/** The UTC day of an instant, `YYYY-MM-DD`. */
export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** On, a full day since the first start, and not yet sent today (UTC). */
export function shouldSend(a: {
  readonly now: number;
  readonly firstSeenAt: number | null;
  readonly lastSentDay: string | null;
  readonly on: boolean;
}): boolean {
  if (!a.on) return false;
  if (a.firstSeenAt === null) return false;
  if (a.now - a.firstSeenAt < FIRST_PING_DELAY_MS) return false;
  return a.lastSentDay !== utcDay(a.now);
}

// ── THE STATE FILE ──────────────────────────────────────────────────────────────────────────────

/** What `telemetry.json` holds. Every absent fact is null. */
export interface TelemetryRecord {
  readonly id: string | null;
  readonly firstSeenAt: number | null;
  readonly lastSentDay: string | null;
  readonly setting: TelemetrySetting | null;
  readonly changedAt: number | null;
  readonly requestId: string | null;
  /** The trouble tally since the last ping (M86 spec 05). Empty when nothing showed, or the ping is off. */
  readonly trouble: readonly TroubleRow[];
  /** The pairs of agent and multiplexer that ran since the last ping (ping v3). Empty when none ran, or the ping is off. */
  readonly usage: readonly UsageRow[];
}

/** The reading of a machine with no file. */
export const EMPTY_TELEMETRY_RECORD: TelemetryRecord = {
  id: null,
  firstSeenAt: null,
  lastSentDay: null,
  setting: null,
  changedAt: null,
  requestId: null,
  trouble: [],
  usage: [],
};

const INSTALL_ID = /^[0-9a-f]{32}$/;
const UTC_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Parse the file defensively. Anything unreadable reads as a machine with no file. */
export function parseTelemetryRecord(text: string | null): TelemetryRecord {
  const doc = text === null ? undefined : asJsonObject(parseJson(text));
  if (doc === undefined) return EMPTY_TELEMETRY_RECORD;
  const id = asJsonString(doc.id);
  const day = asJsonString(doc.lastSentDay);
  const setting = asJsonString(doc.setting);
  const first = asJsonNumber(doc.firstSeenAt);
  const changed = asJsonNumber(doc.changedAt);
  const requestId = asJsonString(doc.requestId);
  return {
    id: id !== undefined && INSTALL_ID.test(id) ? id : null,
    firstSeenAt: first !== undefined && Number.isFinite(first) ? first : null,
    lastSentDay: day !== undefined && UTC_DAY.test(day) ? day : null,
    setting: setting === "on" || setting === "off" ? setting : null,
    changedAt: changed !== undefined && Number.isFinite(changed) ? changed : null,
    requestId: requestId !== undefined && requestId !== "" ? requestId : null,
    trouble: parseTroubleRows(doc.trouble),
    usage: parseUsageRows(doc.usage),
  };
}

/** The file's path inside a state folder. */
export const telemetryPath = (stateDir: string): string => join(stateDir, TELEMETRY_FILE);

/** Read the record off disk. An absent or unreadable file is the empty record. */
export function readTelemetryRecord(stateDir: string): TelemetryRecord {
  try {
    return parseTelemetryRecord(readFileSync(telemetryPath(stateDir), "utf8"));
  } catch {
    return EMPTY_TELEMETRY_RECORD;
  }
}

/** Write the record atomically (temp file, then rename), owner-only, like the release line store. */
export function writeTelemetryRecord(files: UpdateLineWriter, stateDir: string, record: TelemetryRecord): void {
  const at = telemetryPath(stateDir);
  const scratch = `${at}.tmp`;
  files.mkdirp(stateDir, 0o700);
  files.write(scratch, `${JSON.stringify(record, null, 2)}\n`, 0o600);
  files.rename(scratch, at);
}

/** The ID, 16 random bytes as hex. */
export const newInstallId = (): string => randomBytes(16).toString("hex");

// ── THE TROUBLE TALLY (M86 spec 05) ─────────────────────────────────────────────────────────────

/** The two trouble cards: "Cannot read a dialog" and "Send not landing". */
export const TROUBLE_KINDS = ["dialog", "send"] as const;
export type TroubleKind = (typeof TROUBLE_KINDS)[number];

/** The most distinct rows a tally holds; a signal for a new row past this is dropped. */
export const TROUBLE_ROWS_MAX = 20;

/** The highest count a row reaches. */
export const TROUBLE_COUNT_MAX = 999;

/** The agent program's word: lower case, digits and dashes, at most 24 characters. */
export const TROUBLE_HARNESS = /^[a-z0-9-]{1,24}$/;

/** The multiplexer's own name as the bridge reports it, in the same shape. A shape only: no list, no comparison. */
export const TROUBLE_MUX = /^[a-z0-9-]{1,24}$/;

/** A version that looks like one (`2.1.316`, `0.9.5-beta.1`), at most 40 characters. */
export const TROUBLE_VERSION = /^v?\d+(\.\d+){1,3}([-+][0-9A-Za-z.+-]+)?$/;
export const TROUBLE_VERSION_MAX = 40;

/** A dialog's screen hash: 8 lower-case hex characters (web/src/lib/report/screen.ts). */
export const TROUBLE_SCREEN = /^[0-9a-f]{8}$/;

/** A dialog's outline hash (ping v4): 8 lower-case hex characters, as `screen` (web/src/lib/report/outline.ts). */
export const TROUBLE_OUTLINE = /^[0-9a-f]{8}$/;

/** The stages a send row may name (ping v4): the shared closed list. Anything else is refused. */
export { TROUBLE_STAGES };

/** One signal from the phone: which card, and the names it showed for. Nothing else. */
export type TroubleSignal = {
  readonly kind: TroubleKind;
  readonly harness: string;
  readonly version: string | null;
  readonly mux: string;
  /** A `dialog` signal's screen hash, in {@link TROUBLE_SCREEN}'s shape. Absent on every other signal. */
  readonly screen?: string;
  /** A `dialog` signal's outline hash, in {@link TROUBLE_OUTLINE}'s shape (ping v4). Absent on every other signal. */
  readonly outline?: string;
  /** A `send` signal's stage, one of {@link TROUBLE_STAGES} (ping v4). Absent on every other signal. */
  readonly stage?: string;
};

/** One row of the tally: a signal's names, whether its pane had the data link on, and how often it came. */
export type TroubleRow = TroubleSignal & {
  /** The pane the signal came from had a part bound (`collie harness link`) at that moment (ping v3). */
  readonly linked: boolean;
  readonly count: number;
};

const SIGNAL_KEYS = ["harness", "kind", "mux", "version"] as const;
/** The keys a signal may add, in the order a row carries them: each read only on its own kind and in its own shape. */
const OPTIONAL_KEYS = ["screen", "outline", "stage"] as const;

/** The optional fields of a signal or a row, each one only when present. */
type TroubleExtras = { -readonly [Key in (typeof OPTIONAL_KEYS)[number]]?: string };

/** The optional fields a signal or row holds, copied in {@link OPTIONAL_KEYS} order; an absent one stays absent. */
function troubleExtrasOf(source: TroubleExtras): TroubleExtras {
  const extras: TroubleExtras = {};
  for (const key of OPTIONAL_KEYS) {
    const value = source[key];
    if (value !== undefined) extras[key] = value;
  }
  return extras;
}

const isTroubleVersion = (value: string): boolean => value.length <= TROUBLE_VERSION_MAX && TROUBLE_VERSION.test(value);

/** Which kind each optional key rides, and the test its value must pass. */
const OPTIONAL_RULES = {
  screen: { kind: "dialog", ok: (value: string) => TROUBLE_SCREEN.test(value) },
  outline: { kind: "dialog", ok: (value: string) => TROUBLE_OUTLINE.test(value) },
  stage: { kind: "send", ok: (value: string) => TROUBLE_STAGES.some((stage) => stage === value) },
} as const satisfies Record<(typeof OPTIONAL_KEYS)[number], { readonly kind: TroubleKind; readonly ok: (value: string) => boolean }>;

/**
 * The names off an object, or null when one is missing or not in its shape. `screen` and `outline` are
 * read only on a `dialog` row and only in their 8 hex shape, `stage` only on a `send` row and only from
 * {@link TROUBLE_STAGES}; any other value of one of them, or one on the wrong kind, is null.
 */
function readSignalFields(rec: JsonObject): TroubleSignal | null {
  const kind = TROUBLE_KINDS.find((word) => word === rec.kind);
  const mux = asJsonString(rec.mux);
  const harness = asJsonString(rec.harness);
  const version = rec.version === null ? null : asJsonString(rec.version);
  if (kind === undefined || mux === undefined || harness === undefined || version === undefined) return null;
  if (!TROUBLE_HARNESS.test(harness) || !TROUBLE_MUX.test(mux)) return null;
  if (version !== null && !isTroubleVersion(version)) return null;
  const extras: TroubleExtras = {};
  for (const key of OPTIONAL_KEYS) {
    if (!(key in rec)) continue;
    const value = asJsonString(rec[key]);
    const rule = OPTIONAL_RULES[key];
    if (kind !== rule.kind || value === undefined || !rule.ok(value)) return null;
    extras[key] = value;
  }
  return { kind, harness, version, mux, ...extras };
}

const sameKeys = (keys: readonly string[], want: readonly string[]): boolean =>
  keys.length === want.length && keys.every((key, at) => key === want[at]);

/**
 * The body `POST /api/telemetry/trouble` accepts: exactly `kind`, `harness`, `version` and `mux`, each
 * in its shape, on a `dialog` signal optionally `screen` and `outline`, and on a `send` signal optionally
 * `stage`. Null for anything else, a stray key, a bad value or a field on the wrong kind included, and
 * the route answers 400.
 */
export function parseTroubleSignal(body: JsonValue | undefined): TroubleSignal | null {
  const rec = body === undefined ? undefined : asJsonObject(body);
  if (rec === undefined) return null;
  const required = Object.keys(rec)
    .filter((key) => !OPTIONAL_KEYS.some((optional) => optional === key))
    .toSorted();
  if (!sameKeys(required, SIGNAL_KEYS)) return null;
  return readSignalFields(rec);
}

/** Where on this machine a trouble signal came from: the pane, and its herd session when the phone named one. */
export type TroubleWhere = { readonly paneId: string; readonly session: string | null };

const WHERE_KEYS = ["pane", "session"] as const;
const WHERE_MAX = 128;

/**
 * The body of `POST /api/telemetry/trouble` as the phone sends it from 1.29: the signal's keys, and
 * optionally `pane` (and `session`), which only say which local pane to ask whether it is linked. They are
 * read here, used once and never stored or sent. Null for anything {@link parseTroubleSignal} refuses, or
 * a `pane` or `session` that is not a short string.
 */
export function parseTroubleBody(body: JsonValue | undefined): { readonly signal: TroubleSignal; readonly where: TroubleWhere | null } | null {
  const rec = body === undefined ? undefined : asJsonObject(body);
  if (rec === undefined) return null;
  const rest: JsonObject = Object.fromEntries(Object.entries(rec).filter(([key]) => !WHERE_KEYS.some((word) => word === key)));
  const signal = parseTroubleSignal(rest);
  if (signal === null) return null;
  const pane = "pane" in rec ? asJsonString(rec.pane) : null;
  const session = "session" in rec ? asJsonString(rec.session) : null;
  if (pane === undefined || session === undefined) return null;
  if ((pane !== null && (pane === "" || pane.length > WHERE_MAX)) || (session !== null && session.length > WHERE_MAX)) return null;
  return { signal, where: pane === null ? null : { paneId: pane, session } };
}

/** The tally off the record file. A bad row is dropped; the rest are kept up to the cap. */
function parseTroubleRows(value: JsonValue | undefined): TroubleRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((raw): TroubleRow[] => {
      const rec = asJsonObject(raw);
      const signal = rec === undefined ? null : readSignalFields(rec);
      const count = rec === undefined ? undefined : asJsonNumber(rec.count);
      if (signal === null || count === undefined || !Number.isInteger(count) || count < 1) return [];
      return [{ ...signal, linked: rec?.linked === true, count: Math.min(count, TROUBLE_COUNT_MAX) }];
    })
    .slice(0, TROUBLE_ROWS_MAX);
}

/** One row per kind, harness, version, multiplexer, screen, outline, stage and link flag; an absent one is its own key. */
const sameRow = (row: TroubleRow, signal: TroubleSignal, linked: boolean): boolean =>
  row.kind === signal.kind &&
  row.harness === signal.harness &&
  row.version === signal.version &&
  row.mux === signal.mux &&
  row.screen === signal.screen &&
  row.outline === signal.outline &&
  row.stage === signal.stage &&
  row.linked === linked;

/**
 * The record after one trouble signal. Pure. Off for any reason: the signal is dropped, and the tally
 * goes with the ID. On: the same names count one more (up to {@link TROUBLE_COUNT_MAX}), new
 * names make a new row, and a new row past {@link TROUBLE_ROWS_MAX} is dropped.
 */
export function noteTrouble(record: TelemetryRecord, signal: TroubleSignal, state: TelemetryState, linked = false): TelemetryRecord {
  if (!state.on) return { ...record, id: null, lastSentDay: null, trouble: [] };
  const { kind, harness, version, mux } = signal;
  const known = record.trouble.some((row) => sameRow(row, signal, linked));
  if (known) {
    const trouble = record.trouble.map((row) => (sameRow(row, signal, linked) ? { ...row, count: Math.min(row.count + 1, TROUBLE_COUNT_MAX) } : row));
    return { ...record, trouble };
  }
  if (record.trouble.length >= TROUBLE_ROWS_MAX) return record;
  const row: TroubleRow = { kind, harness, version, mux, ...troubleExtrasOf(signal), linked, count: 1 };
  return { ...record, trouble: [...record.trouble, row] };
}

// ── THE USAGE TALLY (ping v3) ───────────────────────────────────────────────────────────────────

/**
 * One row of the ping's `usage`: this agent program ran on this multiplexer since the last ping, and
 * `linked` says whether at least one session of the pair had the optional data link on (a part bound to
 * its pane, `collie harness link`). Presence only: no count, here or anywhere.
 */
export type UsageRow = {
  readonly harness: string;
  readonly mux: string;
  readonly linked: boolean;
};

/** The word for anything not on a closed list. */
export const USAGE_OTHER = "other";

/** The most rows a ping carries; a pair of words past this is dropped. */
export const USAGE_ROWS_MAX = 24;

/** The most panes one sample reads. */
export const USAGE_PANES_MAX = 2000;

/** One session's panes are sampled at most this often. A pair that only ran between two samples may pass unseen. */
export const USAGE_SAMPLE_MS = 30 * 1000;

/** The agent programs a row may name: every journal adapter and every alias (`omp`). Anything else is `other`. */
export const USAGE_HARNESSES: readonly string[] = [...KNOWN_HARNESS_NAMES, ...Object.keys(AGENT_ALIASES)].toSorted();

/** The multiplexers a row may name: every id in the mux registry. Anything else is `other`. */
export const USAGE_MUXES: readonly string[] = MUX_ADAPTERS.map((factory) => factory.mux).toSorted();

/** The word if the closed list holds it, else `other`. */
export const usageWord = (word: string, list: readonly string[]): string => (list.includes(word) ? word : USAGE_OTHER);

const sameUsageWords = (row: UsageRow, other: Pick<UsageRow, "harness" | "mux">): boolean =>
  row.harness === other.harness && row.mux === other.mux;

/** The rows as the ping sends them: one per pair, `linked` if any copy was, three fields, name order, capped. */
function usageRowsOf(rows: readonly UsageRow[]): UsageRow[] {
  const merged = new Map<string, UsageRow>();
  for (const { harness, mux, linked } of rows) {
    const key = `${harness}\0${mux}`;
    const known = merged.get(key);
    merged.set(key, { harness, mux, linked: linked === true || known?.linked === true });
  }
  return [...merged.values()]
    .toSorted((a, b) => a.harness.localeCompare(b.harness, "en") || a.mux.localeCompare(b.mux, "en"))
    .slice(0, USAGE_ROWS_MAX);
}

function readUsageRow(raw: JsonValue): UsageRow | null {
  const rec = asJsonObject(raw);
  const harness = rec === undefined ? undefined : asJsonString(rec.harness);
  const mux = rec === undefined ? undefined : asJsonString(rec.mux);
  if (rec === undefined || harness === undefined || mux === undefined) return null;
  if (!USAGE_HARNESSES.includes(harness) && harness !== USAGE_OTHER) return null;
  if (!USAGE_MUXES.includes(mux) && mux !== USAGE_OTHER) return null;
  return { harness, mux, linked: rec.linked === true };
}

/** The tally off the record file. A bad row is dropped, a repeated pair is read once, the cap holds. */
function parseUsageRows(value: JsonValue | undefined): UsageRow[] {
  if (!Array.isArray(value)) return [];
  const rows: UsageRow[] = [];
  for (const raw of value) {
    const row = readUsageRow(raw);
    if (row === null || rows.some((known) => sameUsageWords(known, row))) continue;
    rows.push(row);
  }
  return rows.slice(0, USAGE_ROWS_MAX);
}

/** The part of a pane the tally reads. An `AgentView` satisfies it. Trick sessions are filtered out before. */
export type UsagePane = {
  readonly paneId: string;
  readonly agent: string;
  readonly kind?: string;
};

/**
 * A pane that holds an agent: not a bare shell. A trick's own session is no agent either; the caller reads
 * its panes through `realAgentPanes` (bridge/tricks/panes.ts, the one filter) before they get here.
 */
const holdsAgent = (pane: UsagePane): boolean => pane.kind !== "shell" && pane.agent !== "" && pane.agent !== "shell";

/**
 * The record after one sample of a session's panes. Pure. Off for any reason: nothing is kept, and the
 * tally goes with the ID. On: each pane that holds an agent puts its pair of words in the tally, once, and
 * a pair turns `linked` the first time one of its panes is linked. New pairs past {@link USAGE_ROWS_MAX}
 * are dropped. Nothing else is kept: no pane, no session, no count.
 */
export function noteSessions(
  record: TelemetryRecord,
  a: { readonly mux: string; readonly panes: readonly UsagePane[]; readonly linked: (paneId: string) => boolean },
  state: TelemetryState,
): TelemetryRecord {
  if (!state.on) return { ...record, id: null, lastSentDay: null, trouble: [], usage: [] };
  if (record.id === null) return record;
  const mux = usageWord(a.mux, USAGE_MUXES);
  const rows = new Map(record.usage.map((row) => [`${row.harness}\0${row.mux}`, row]));
  let changed = false;
  for (const pane of a.panes.slice(0, USAGE_PANES_MAX)) {
    if (!holdsAgent(pane)) continue;
    const harness = usageWord(pane.agent, USAGE_HARNESSES);
    const pair = `${harness}\0${mux}`;
    const known = rows.get(pair);
    if (known === undefined && rows.size >= USAGE_ROWS_MAX) continue;
    const linked = known?.linked === true || a.linked(pane.paneId);
    if (known !== undefined && known.linked === linked) continue;
    rows.set(pair, { harness, mux, linked });
    changed = true;
  }
  if (!changed) return record;
  return { ...record, usage: [...rows.values()] };
}

// ── THE ROUTE'S BODY ────────────────────────────────────────────────────────────────────────────

/** The body `POST /api/telemetry` accepts, after parsing. */
export interface TelemetryRequest {
  readonly setting: TelemetrySetting | null;
  readonly requestId: string | null;
}

/** Parse an untrusted body. Null when it is not an object, and the caller answers 400. */
export function parseTelemetryRequest(body: JsonValue): TelemetryRequest | null {
  const rec: JsonObject | undefined = asJsonObject(body);
  if (rec === undefined) return null;
  return {
    setting: rec.setting === "on" || rec.setting === "off" ? rec.setting : null,
    requestId: isRequestId(rec.requestId) ? rec.requestId : null,
  };
}

/** What `GET /api/telemetry` answers. `next` is the exact JSON the next ping would send. */
export type TelemetryView = {
  readonly on: boolean;
  readonly decidedBy: TelemetryDecider;
  readonly setting: TelemetrySetting | null;
  readonly next: TelemetryPing | null;
};

// ── THE SHELL ───────────────────────────────────────────────────────────────────────────────────

/** The one request a ping makes. Global `fetch` satisfies it; a test passes a fake. */
export type PingFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface TelemetryDeps {
  readonly stateDir: string;
  /** The effective environment, read once at boot. */
  readonly env: Environment;
  readonly origin: TelemetryOrigin;
  /** This build's version as it reports itself, with the `+sha` tail. */
  readonly version: string;
  readonly installKind: InstallKind["kind"];
  /** The release line now, read at the moment of use. */
  readonly line: () => ReleaseLine;
  /** The crew mode now, read at the moment of a ping (never cached at boot). */
  readonly crewMode: () => CrewMode;
  readonly now: () => number;
  readonly fetch: PingFetch;
  readonly os: string;
  readonly arch: string;
  readonly newId?: () => string;
  readonly files?: UpdateLineWriter;
  /** Whether the pane has a part bound (`collie harness link`) now; absent where the data road does not exist. */
  readonly linked?: (where: TroubleWhere) => boolean;
  readonly warn?: (line: string) => void;
  /** The bridge's normal log, for the one line {@link telemetryBootLine} makes at every start. */
  readonly log?: (line: string) => void;
}

export interface Telemetry {
  /** The state now, with the ID made on first need. Writes the file when the ID or the clock moved. */
  view(): TelemetryView;
  /** Apply the phone's switch. A repeat of the last request id answers unchanged. */
  choose(a: { readonly setting: TelemetrySetting; readonly requestId: string }): { readonly replay: boolean; readonly view: TelemetryView };
  /**
   * Boot: settle the state file, log the one `install count:` line (every start), and say why a refused
   * URL or an unknown `COLLIE_TELEMETRY` value turned the ping off.
   */
  observe(): void;
  /** One timer tick. Sends at most once a UTC day and never throws. */
  tick(): Promise<void>;
  /** One trouble signal from the phone (M86 spec 05). Stored only while the ping is on. `where` names the local pane it came from. */
  trouble(signal: TroubleSignal, where?: TroubleWhere | null): void;
  /**
   * One session's panes, as its state engine just read them (ping v3). Their pairs are kept only while the ping is on,
   * sampled at most every {@link USAGE_SAMPLE_MS} per `scope`, and never throws.
   */
  sessions(a: { readonly scope: string; readonly mux: string; readonly panes: readonly UsagePane[]; readonly linked: (paneId: string) => boolean }): void;
}

/** The record after it was made to agree with the state, and that state. */
interface Settled {
  readonly record: TelemetryRecord;
  readonly state: TelemetryState;
}

export function createTelemetry(deps: TelemetryDeps): Telemetry {
  const files = deps.files ?? diskWriter;
  const newId = deps.newId ?? newInstallId;
  const warn = deps.warn ?? (() => {});
  const log = deps.log ?? (() => {});
  /** When each scope's panes were last sampled, so a poll every 1.5 seconds is not a file read every 1.5 seconds. */
  const sampledAt = new Map<string, number>();

  /** Whether the pane a signal came from has a part bound now. Any doubt reads as not linked. */
  const isLinked = (where: TroubleWhere | null): boolean => {
    if (where === null || deps.linked === undefined) return false;
    try {
      return deps.linked(where);
    } catch {
      return false;
    }
  };

  const stateOf = (record: TelemetryRecord): TelemetryState =>
    telemetryState({ env: deps.env, origin: deps.origin, setting: record.setting, version: deps.version });

  const save = (record: TelemetryRecord): TelemetryRecord => {
    writeTelemetryRecord(files, deps.stateDir, record);
    return record;
  };

  /** Make the file say what the state says: off keeps no ID, on has one, and the clock has started. */
  const settle = (): Settled => {
    const before = readTelemetryRecord(deps.stateDir);
    const state = stateOf(before);
    const started = before.firstSeenAt ?? deps.now();
    const wanted: TelemetryRecord = state.on
      ? { ...before, id: before.id ?? newId(), firstSeenAt: started }
      : { ...before, id: null, lastSentDay: null, firstSeenAt: started, trouble: [], usage: [] };
    const changed =
      wanted.id !== before.id ||
      wanted.lastSentDay !== before.lastSentDay ||
      wanted.firstSeenAt !== before.firstSeenAt ||
      wanted.trouble.length !== before.trouble.length ||
      wanted.usage.length !== before.usage.length;
    return { record: changed ? save(wanted) : before, state };
  };

  const pingOf = (record: TelemetryRecord): TelemetryPing | null => {
    if (record.id === null) return null;
    return buildPing({
      id: record.id,
      day: utcDay(deps.now()),
      version: pingVersion(deps.version),
      os: deps.os,
      arch: deps.arch,
      installKind: deps.installKind,
      line: deps.line(),
      role: pingRole(deps.crewMode()),
      trouble: record.trouble,
      usage: record.usage,
    });
  };

  const view = (): TelemetryView => {
    const { record, state } = settle();
    return { on: state.on, decidedBy: state.decidedBy, setting: record.setting, next: state.on ? pingOf(record) : null };
  };

  return {
    view,
    choose(a) {
      const before = readTelemetryRecord(deps.stateDir);
      const replay = before.requestId === a.requestId && before.setting === a.setting;
      if (!replay) save({ ...before, setting: a.setting, changedAt: deps.now(), requestId: a.requestId });
      return { replay, view: view() };
    },
    observe() {
      const { record, state } = settle();
      log(telemetryBootLine({ state, record, now: deps.now(), env: deps.env }));
      const url = resolveTelemetryUrl(deps.env);
      if (!url.ok) warn(telemetryUrlRefusal(url.value));
      const unknown = telemetrySwitchWarning(deps.env);
      if (unknown !== null) warn(unknown);
    },
    async tick() {
      try {
        const { record, state } = settle();
        const now = deps.now();
        if (!shouldSend({ now, firstSeenAt: record.firstSeenAt, lastSentDay: record.lastSentDay, on: state.on })) return;
        const url = resolveTelemetryUrl(deps.env);
        const ping = pingOf(record);
        if (!url.ok || ping === null) return;
        // Written BEFORE the request: a crash or a failure never sends twice in one day. The tally that
        // rides this ping is cleared in the same write, so it is never counted twice either; a failed
        // send loses at most one day's tally, as it loses the day's ping. The usage tally goes the same way.
        save({ ...record, lastSentDay: utcDay(now), trouble: [], usage: [] });
        await deps.fetch(url.url, {
          method: "POST",
          headers: { "content-type": "application/json", "user-agent": PING_USER_AGENT },
          body: JSON.stringify(ping),
          signal: AbortSignal.timeout(PING_TIMEOUT_MS),
          redirect: "error",
        });
      } catch {
        // A failed send is dropped: no retry, no queue. The day is already spent.
        return;
      }
    },
    trouble(signal, where = null) {
      const { record, state } = settle();
      // Off: `settle` already cleared the tally with the ID, and the signal is not stored.
      if (!state.on) return;
      const next = noteTrouble(record, signal, state, isLinked(where));
      if (next !== record) save(next);
    },
    sessions(a) {
      try {
        const now = deps.now();
        const last = sampledAt.get(a.scope);
        if (last !== undefined && now - last < USAGE_SAMPLE_MS) return;
        sampledAt.set(a.scope, now);
        if (!a.panes.some(holdsAgent)) return;
        const { record, state } = settle();
        // Off: `settle` already cleared the tally with the ID, and nothing is counted.
        if (!state.on) return;
        const next = noteSessions(record, a, state);
        if (next !== record) save(next);
      } catch {
        // A poll never waits on, or fails for, the ping.
        return;
      }
    },
  };
}
