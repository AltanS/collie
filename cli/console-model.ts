// What `collie console` shows, as values (M116 spec 03). Facts in, view models out, and the lines each
// view draws at a given width. No ink, no react, no read of the machine: `cli/ui/console.tsx` draws what
// this module returns, and `cli/console.test.ts` tests it without mounting anything.
//
// ── READ ONLY ────────────────────────────────────────────────────────────────
// Every view shows text and the exact command a person types. Nothing here runs a command, and no key
// the console knows changes state.
//
// ── NEVER ON THE SCREEN ──────────────────────────────────────────────────────
// A secret, a token, a pairing code or address, a key, a line of an `.env` file, a pane's text, a
// session's text, a message, a trick's output. The models take only the fields they show: counts, not
// device labels or member names, and no environment at all. Every string that reaches a line goes
// through {@link screenText} on top of that, which strips control characters and masks secret-shaped
// text with the bridge's own patterns (`bridge/redact.ts`) and four more of Collie's own. The canary
// test (`cli/console-canary.test.ts`) plants secret-shaped values in every input and reads every frame.

import { MASK, redactText } from "../bridge/redact.ts";
import type { AgentStatus, CrewMode } from "../bridge/types.ts";
import type { Census, CensusSessions } from "./census.ts";
import type { DoctorView, StatusView, UiFinding } from "./render.ts";

// ── The screen-safe text ─────────────────────────────────────────────────────

/**
 * The four shapes of Collie's own that the bridge's list does not hold. Each pattern has one capture
 * group, the value, and only the value is masked, not the name in front of it.
 */
const OWN_SECRETS: readonly RegExp[] = [
  // A client token (`bridge/client-tokens.ts`), whole.
  /\b(ct_[A-Za-z0-9_-]{8,})/gu,
  // A pairing address: the code after `pair=` (`cli/pairing.ts` `pairUrl`).
  /[?&#]pair=([^\s&#]+)/gu,
  // A line of an `.env` file: an upper-case name, `=`, a value of 12 characters or more. A shorter value is a
  // mode (`COLLIE_SERVE_MODE=http`), and a placeholder or a shell expansion (`<name>`, `$VAR`, `"$HOME/…"`) is
  // no value: the doctor's fixes print both, and a masked fix is no fix.
  /\b[A-Z][A-Z0-9_]{2,}=(?!["']?[<$])([^\s]{12,})/gu,
  // A 256-bit bearer secret in base64url (`bridge/pairing.ts` `generateToken`, the local secret): 43 or more.
  /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{43,})(?![A-Za-z0-9_-])/gu,
];

/** One character per masked character, as `bridge/redact.ts` does, so a column keeps its width. */
function maskOwn(text: string): string {
  let out = text;
  for (const re of OWN_SECRETS) {
    out = out.replace(re, (whole: string, value: string) => {
      const at = whole.lastIndexOf(value);
      return `${whole.slice(0, at)}${MASK.repeat(value.length)}${whole.slice(at + value.length)}`;
    });
  }
  return out;
}

/**
 * A string as the console may draw it: one line, every control character and bidirectional override as
 * `?` (as `shown` in `cli/walky.ts` does), and every secret-shaped run masked. With `home`, a path under
 * it reads `~/…`: shorter, and the account name stays off a screen a person may show.
 */
export function screenText(value: string, home?: string): string {
  // The bridge's patterns first, while a PEM block still has its line breaks to be found by.
  let out = "";
  for (const ch of redactText(value)) {
    const code = ch.codePointAt(0) ?? 0;
    const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    const bidi = (code >= 0x200e && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    out += control || bidi ? "?" : ch;
  }
  const masked = maskOwn(out);
  return home === undefined || home.length < 2 ? masked : masked.replaceAll(home.replace(/\/+$/u, ""), "~");
}

// ── Lines ────────────────────────────────────────────────────────────────────

/** How a line reads. `cli/ui/console.tsx` picks the colour. */
export type ConsoleTone = "plain" | "dim" | "good" | "warn" | "bad" | "accent" | "title";

export interface ConsoleLine {
  readonly text: string;
  readonly tone: ConsoleTone;
  /** Set on the lines of a row the arrows can select: its index among the selectable rows. */
  readonly item?: number;
}

const line = (text: string, tone: ConsoleTone = "plain", item?: number): ConsoleLine => (item === undefined ? { text, tone } : { text, tone, item });

/**
 * Word wrap to `width` columns, every line after the first indented by `indent` spaces. A word longer
 * than a line is cut, so no line is ever wider than `width`. One character is one column here: every
 * string the console draws is ASCII or a one-column mark.
 */
export function wrap(text: string, width: number, indent = 0): string[] {
  const room = Math.max(1, width);
  const pad = " ".repeat(Math.min(indent, Math.max(0, room - 1)));
  const lines: string[] = [];
  let current = "";
  const push = (): void => {
    lines.push(current);
    current = pad;
  };
  for (const word of text.split(/\s+/u).filter((w) => w !== "")) {
    let rest = word;
    for (;;) {
      const sep = current.trim() === "" ? "" : " ";
      if (current.length + sep.length + rest.length <= room) {
        current += sep + rest;
        break;
      }
      if (current.trim() !== "") {
        push();
        continue;
      }
      const fits = Math.max(1, room - current.length);
      current += rest.slice(0, fits);
      rest = rest.slice(fits);
      push();
      if (rest === "") break;
    }
  }
  if (current.trim() !== "" || lines.length === 0) lines.push(current);
  return lines.map((l) => l.trimEnd());
}

/** Cut a line to `width` columns, with `…` where it was cut. */
export function fit(text: string, width: number): string {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return width === 1 ? "…" : `${text.slice(0, width - 1)}…`;
}

/** A label and a value, the value wrapped under itself. */
function labelled(label: string, value: string, labelWidth: number, width: number, tone: ConsoleTone): ConsoleLine[] {
  const head = `  ${label.padEnd(labelWidth)}`;
  if (head.length >= width - 8) {
    // Too narrow for two columns: the label on its own line, the value under it.
    return [line(fit(`  ${label}`, width), "dim"), ...wrap(value, width - 4).map((l) => line(`    ${l}`, tone))];
  }
  const [first = "", ...rest] = wrap(value, width - head.length);
  return [line(`${head}${first}`, tone), ...rest.map((l) => line(`${" ".repeat(head.length)}${l}`, tone))];
}

// ── The header and the footer ────────────────────────────────────────────────

/** The word the header shows. Null: no word, before an instance is picked or when a read failed. */
export type ServiceState = "RUNNING" | "STOPPED" | "READING" | null;

export interface ConsoleHeader {
  /** The instance's full name, or null before the first read names it. */
  readonly instance: string | null;
  readonly state: ServiceState;
  readonly version: string | null;
  /** The time of the last read, `HH:MM:SS`, or null before the first. */
  readonly readAt: string | null;
}

/** `HH:MM:SS` in local time: when the last read happened, for the header. */
export function clockText(ms: number): string {
  const d = new Date(ms);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

export const VIEWS = ["overview", "doctor", "commands"] as const;
export type ConsoleViewId = (typeof VIEWS)[number];

const VIEW_TITLE = { overview: "Overview", doctor: "Doctor", commands: "Commands" } as const satisfies Record<ConsoleViewId, string>;

/** The two header lines: what is shown, and the three views with the current one marked. */
export function headerLines(header: ConsoleHeader, view: ConsoleViewId | null, width: number): ConsoleLine[] {
  const parts = [
    header.instance === null ? "collie console" : screenText(header.instance),
    header.state,
    header.version === null ? null : `v${screenText(header.version)}`,
    header.readAt === null ? null : `read ${header.readAt}`,
  ].filter((p) => p !== null);
  const tone: ConsoleTone = header.state === "RUNNING" ? "good" : header.state === "STOPPED" ? "warn" : "dim";
  const tabs =
    view === null
      ? "pick an instance"
      : VIEWS.map((id, i) => (id === view ? `[${String(i + 1)} ${VIEW_TITLE[id]}]` : ` ${String(i + 1)} ${VIEW_TITLE[id]} `)).join(" ");
  return [line(fit(parts.join(" · "), width), tone), line(fit(tabs, width), "title")];
}

/** The keys, always on screen. A narrow terminal gets the short form. */
export function footerText(width: number, picking: boolean): string {
  if (picking) {
    const long = "up/down or j/k move · Enter open · q quit · read only";
    return fit(long.length <= width ? long : "jk move · Enter · q", width);
  }
  const long = "1 2 3 or Tab view · up/down or j/k move · Enter usage · Esc back · r read again · q quit";
  if (long.length <= width) return long;
  const mid = "1 2 3 Tab · j k move · Enter · Esc · r read · q quit";
  return fit(mid.length <= width ? mid : "123 Tab jk Enter Esc r q", width);
}

// ── Overview ─────────────────────────────────────────────────────────────────

/** The few status facts the overview reads beside the banner. `StatusFacts` (cli/lifecycle.ts) has them. */
export interface OverviewFacts {
  readonly running: boolean;
  readonly version: string;
  readonly instance: string;
  readonly port: number;
  readonly crew: CrewMode;
  readonly pairedDevices: number;
}

/** One read of the overview: the banner `collie status` builds, its facts and its census. */
export interface OverviewInput {
  readonly readAt: number;
  readonly facts: OverviewFacts | null;
  readonly status: StatusView | null;
  readonly census: Census | null;
  /** Why the read failed, when it did (a config that does not load, say). */
  readonly error: string | null;
  /** The home folder, so a path under it reads `~/…` ({@link screenText}). */
  readonly home?: string;
}

export interface OverviewRow {
  readonly label: string;
  readonly value: string;
  readonly tone: ConsoleTone;
}

export interface OverviewModel {
  readonly header: ConsoleHeader;
  readonly rows: readonly OverviewRow[];
  /** The commands the overview names for the next step. Text only: the console runs none. */
  readonly next: readonly string[];
  readonly error: string | null;
}

/** The banner rows the overview takes from `statusView`, by label, in this order, and what it calls them. */
const STATUS_ROWS: readonly { readonly from: string; readonly label: string }[] = [
  { from: "local", label: "local" },
  { from: "tailnet", label: "phone" },
  { from: "proxy", label: "phone" },
  { from: "crew", label: "door" },
  { from: "service", label: "service" },
  { from: "mux", label: "mux" },
];

const STATES: readonly AgentStatus[] = ["working", "blocked", "idle", "done", "unknown"];

/** One overview cell: its text and how it is coloured. */
interface Cell {
  readonly value: string;
  readonly tone: ConsoleTone;
}

function sessionsValue(sessions: CensusSessions): Cell {
  switch (sessions.read) {
    case "ok": {
      const by = sessions.byState;
      if (by === null || sessions.total === null) return { value: "the service gave no readable answer", tone: "warn" };
      const states = STATES.filter((s) => by[s] > 0).map((s) => `${String(by[s])} ${s}`);
      return { value: `${String(sessions.total)} agent sessions${states.length === 0 ? "" : `: ${states.join(", ")}`}`, tone: "plain" };
    }
    case "bridge-not-running":
      return { value: "not read, the service is stopped", tone: "dim" };
    case "member":
      return { value: "not read here, this machine is a crew member and its lead shows them", tone: "dim" };
    case "refused":
      return { value: `the service refused the local read${sessions.refusedWith === null ? "" : ` (${String(sessions.refusedWith)})`}, see Doctor`, tone: "warn" };
    case "unreadable":
      return { value: "the service gave no readable answer", tone: "warn" };
  }
}

/** Build the overview from one read. Counts only: no device label, no member name, no session text. */
export function overviewModel(input: OverviewInput | null): OverviewModel {
  if (input === null) {
    return { header: { instance: null, state: "READING", version: null, readAt: null }, rows: [], next: [], error: null };
  }
  const readAt = clockText(input.readAt);
  const { facts, status, census } = input;
  if (input.error !== null || facts === null) {
    return {
      header: { instance: facts?.instance ?? null, state: null, version: facts?.version ?? null, readAt },
      rows: [],
      next: ["collie doctor"],
      error: screenText(input.error ?? "the read gave no answer", input.home),
    };
  }
  const rows: OverviewRow[] = [];
  rows.push({ label: "state", value: facts.running ? "running" : "stopped, start it with: collie start", tone: facts.running ? "good" : "warn" });
  rows.push({ label: "version", value: `v${facts.version}`, tone: "plain" });
  rows.push({ label: "port", value: String(facts.port), tone: "plain" });
  const banner = new Map((status?.rows ?? []).map((r) => [r.label, r.value]));
  for (const { from, label } of STATUS_ROWS) {
    const value = banner.get(from);
    if (value !== undefined && value !== "") rows.push({ label, value, tone: "plain" });
  }
  // The update that waits, where status gives one: the bridge runs another build than the files.
  const behind = banner.get("bridge");
  if (behind !== undefined) rows.push({ label: "waiting", value: behind, tone: "warn" });
  if (census !== null) rows.push({ label: "sessions", ...sessionsValue(census.sessions) });
  const devices = facts.crew === "peer" ? "none here, the lead's door serves the crew" : `${String(census?.devices.count ?? facts.pairedDevices)} paired`;
  rows.push({ label: "devices", value: devices, tone: "plain" });
  const pairing = banner.get("pairing");
  if (pairing !== undefined) rows.push({ label: "pairing", value: pairing, tone: "warn" });
  if (facts.crew === "solo") {
    rows.push({ label: "crew", value: "none, this install is solo", tone: "dim" });
  } else if (census !== null) {
    const reachable = census.members.filter((m) => m.link === "reachable").length;
    rows.push({ label: "crew", value: `${facts.crew}, ${String(census.members.length)} members, ${String(reachable)} reachable`, tone: "plain" });
  } else {
    rows.push({ label: "crew", value: facts.crew, tone: "plain" });
  }
  return {
    header: { instance: facts.instance, state: facts.running ? "RUNNING" : "STOPPED", version: facts.version, readAt },
    rows: rows.map((r) => ({ label: r.label, value: screenText(r.value, input.home), tone: r.tone })),
    next: facts.running ? ["collie status", "collie doctor"] : ["collie start", "collie doctor"],
    error: null,
  };
}

export function overviewLines(model: OverviewModel, width: number, reading: boolean): ConsoleLine[] {
  const out: ConsoleLine[] = [];
  if (reading) out.push(line("reading…", "dim"));
  if (model.error !== null) {
    out.push(...wrap(`The read failed: ${model.error}`, width - 2).map((l) => line(`  ${l}`, "bad")));
  }
  const labelWidth = Math.max(0, ...model.rows.map((r) => r.label.length)) + 2;
  for (const row of model.rows) out.push(...labelled(row.label, row.value, labelWidth, width, row.tone));
  if (model.next.length > 0) {
    out.push(line(""));
    out.push(line(fit("  To type in a shell (the console runs nothing):", width), "dim"));
    for (const command of model.next) out.push(line(fit(`    ${command}`, width), "accent"));
  }
  return out;
}

// ── Doctor ───────────────────────────────────────────────────────────────────

export type DoctorPhase = "not-run" | "running" | "done" | "failed";

export interface DoctorInput {
  readonly phase: DoctorPhase;
  /** The table `collie doctor` hands its terminal view: the same findings, the same order. */
  readonly view: DoctorView | null;
  readonly error: string | null;
  /** The home folder, so a path under it reads `~/…` ({@link screenText}). */
  readonly home?: string;
}

export interface DoctorItem {
  readonly section: "local" | "crew";
  readonly status: UiFinding["status"];
  readonly check: string;
  readonly detail: string;
  /** The remedy sentence, or null for a check that passed. */
  readonly remedy: string | null;
  /** The exact command the remedy names, when it names one, for a person to type. Never run. */
  readonly command: string | null;
}

export interface DoctorModel {
  readonly phase: DoctorPhase;
  readonly summary: string;
  readonly items: readonly DoctorItem[];
  readonly notes: readonly string[];
  readonly error: string | null;
}

/**
 * The command a remedy names: the first backticked `collie …` span, else the first backticked span, else
 * what follows `run:`. Null when it names none; the sentence alone is then the remedy.
 */
export function remedyCommand(remedy: string | null): string | null {
  if (remedy === null) return null;
  const spans = [...remedy.matchAll(/`([^`]+)`/gu)].map((m) => m[1] ?? "").filter((s) => s.trim() !== "");
  const collie = spans.find((s) => /^collie\b/u.test(s.trim()));
  if (collie !== undefined) return collie.trim();
  if (spans[0] !== undefined) return spans[0].trim();
  const run = /\brun:\s*(\S.*)$/iu.exec(remedy);
  return run?.[1] === undefined ? null : run[1].trim().replace(/[.;]$/u, "");
}

/** Problems first, then what could not run, then what passed; doctor's own order inside each. */
const STATUS_ORDER = { error: 0, warn: 1, skipped: 2, ok: 3 } as const satisfies Record<UiFinding["status"], number>;

export function doctorModel(input: DoctorInput): DoctorModel {
  const view = input.view;
  const findings: DoctorItem[] =
    view === null
      ? []
      : [...view.local.map((f) => ({ f, section: "local" as const })), ...view.crew.map((f) => ({ f, section: "crew" as const }))].map(({ f, section }) => ({
          section,
          status: f.status,
          check: screenText(f.check, input.home),
          detail: screenText(f.detail, input.home),
          remedy: f.remedy === null ? null : screenText(f.remedy, input.home),
          command: remedyCommand(f.remedy === null ? null : screenText(f.remedy, input.home)),
        }));
  const items = findings
    .map((item, i) => ({ item, i }))
    .toSorted((a, b) => STATUS_ORDER[a.item.status] - STATUS_ORDER[b.item.status] || a.i - b.i)
    .map(({ item }) => item);
  const count = (s: UiFinding["status"]): number => items.filter((i) => i.status === s).length;
  const summary =
    input.phase === "running"
      ? "The doctor runs. It reads only; the keys keep working."
      : input.phase === "not-run"
        ? "The doctor has not run yet."
        : input.phase === "failed"
          ? "The doctor did not finish."
          : `${String(count("error"))} errors, ${String(count("warn"))} warnings, ${String(count("skipped"))} skipped, ${String(count("ok"))} ok`;
  return {
    phase: input.phase,
    summary,
    items,
    notes: view === null || view.crew.length > 0 ? [] : view.crewNote.map((n) => screenText(n, input.home)),
    error: input.error === null ? null : screenText(input.error, input.home),
  };
}

const MARK = { ok: "ok   ", warn: "warn ", error: "error", skipped: "skip " } as const satisfies Record<UiFinding["status"], string>;
const MARK_TONE = { ok: "good", warn: "warn", error: "bad", skipped: "dim" } as const satisfies Record<UiFinding["status"], ConsoleTone>;

export function doctorLines(model: DoctorModel, width: number): ConsoleLine[] {
  const out: ConsoleLine[] = [line(fit(model.summary, width), model.phase === "done" ? "title" : "dim")];
  if (model.error !== null) out.push(...wrap(model.error, width - 2).map((l) => line(`  ${l}`, "bad")));
  if (model.items.length > 0) out.push(line(fit("Nothing here runs a fix. Type the command in a shell.", width), "dim"));
  for (const item of model.items) {
    out.push(line(""));
    out.push(...wrap(`${MARK[item.status]} ${item.check}${item.section === "crew" ? " (crew)" : ""}`, width, 6).map((l) => line(l, MARK_TONE[item.status])));
    out.push(...wrap(item.detail, width - 6).map((l) => line(`      ${l}`)));
    if (item.remedy !== null) out.push(...wrap(item.remedy, width - 8).map((l, i) => line(`${i === 0 ? "      > " : "        "}${l}`, "plain")));
    if (item.command !== null) out.push(...wrap(item.command, width - 12).map((l, i) => line(`${i === 0 ? "      type: " : "            "}${l}`, "accent")));
  }
  for (const note of model.notes) {
    out.push(line(""));
    out.push(...wrap(note, width).map((l) => line(l, "dim")));
  }
  return out;
}

// ── Commands ─────────────────────────────────────────────────────────────────

/** What the commands view reads of one row of the command table. `COMMANDS` (cli/program.ts) fits it. */
export interface CommandRowInput {
  readonly name: string;
  readonly summary: string;
  readonly internal?: boolean;
  readonly usage?: () => readonly string[];
  readonly subcommands?: readonly { readonly name: string; readonly summary: string; readonly usage?: () => readonly string[] }[];
}

export interface CommandEntry {
  /** The exact spelling a person types, `collie crew invite`. */
  readonly spelling: string;
  readonly summary: string;
  /** What `<spelling> --help` prints: the verb's own usage, or the table's form. */
  readonly usage: readonly string[];
}

export interface CommandGroup {
  readonly title: string;
  readonly entries: readonly CommandEntry[];
}

/** The usage text of one row, as the table's help guard prints it (`verbUsage` in cli/program.ts). */
export type UsageOf = (spelling: string, summary: string, usage?: () => readonly string[]) => readonly string[];

/**
 * The groups of what exists, from the command table and nothing else: the verbs with no sub-verb first,
 * in the table's order, then one group per verb with sub-verbs, the bare verb first. Internal verbs and
 * the old `pack` spelling are not shown, as the usage line does not show them.
 */
export function commandsModel(rows: readonly CommandRowInput[], usageOf: UsageOf): CommandGroup[] {
  const entry = (spelling: string, summary: string, usage?: () => readonly string[]): CommandEntry => ({
    spelling: `collie ${spelling}`,
    summary: screenText(summary),
    usage: usageOf(spelling, summary, usage).map((u) => screenText(u)),
  });
  const visible = rows.filter((r) => r.internal !== true);
  const single = visible.filter((r) => (r.subcommands ?? []).length === 0);
  const groups: CommandGroup[] = [{ title: "Verbs", entries: single.map((r) => entry(r.name, r.summary, r.usage)) }];
  for (const r of visible.filter((one) => (one.subcommands ?? []).length > 0)) {
    groups.push({
      title: `collie ${r.name}`,
      entries: [entry(r.name, r.summary, r.usage), ...(r.subcommands ?? []).map((s) => entry(`${r.name} ${s.name}`, s.summary, s.usage))],
    });
  }
  return groups;
}

/** Every entry, in drawing order: what the selection index counts. */
export function commandEntries(groups: readonly CommandGroup[]): CommandEntry[] {
  return groups.flatMap((g) => g.entries);
}

export function commandsLines(groups: readonly CommandGroup[], width: number, selected: number): ConsoleLine[] {
  const out: ConsoleLine[] = [line(fit("Enter shows a verb's usage. Nothing here runs; type the command in a shell.", width), "dim")];
  const spellWidth = Math.min(Math.max(0, ...commandEntries(groups).map((e) => e.spelling.length)) + 2, Math.max(12, Math.floor(width / 2)));
  let index = 0;
  for (const group of groups) {
    out.push(line(""));
    out.push(line(fit(group.title, width), "title"));
    for (const e of group.entries) {
      const mark = index === selected ? "> " : "  ";
      const spelling = fit(e.spelling, spellWidth - 1).padEnd(spellWidth);
      const text = width - mark.length - spellWidth >= 10 ? `${mark}${spelling}${e.summary}` : `${mark}${e.spelling}`;
      out.push(line(fit(text, width), index === selected ? "accent" : "plain", index));
      index += 1;
    }
  }
  return out;
}

export function usageLines(entry: CommandEntry, width: number): ConsoleLine[] {
  return [
    line(fit(entry.spelling, width), "title"),
    line(fit("Esc goes back. Nothing here runs; type the command in a shell.", width), "dim"),
    line(""),
    ...entry.usage.flatMap((u) => (u === "" ? [line("")] : wrap(u, width, 2).map((l) => line(l)))),
  ];
}

// ── The instance picker ──────────────────────────────────────────────────────

/**
 * Whether the console opens on a list of instances to pick from. Only when the run names none (no
 * `--instance`, no `COLLIE_INSTANCE`) and this machine has more than one. Otherwise the run's own lane
 * is the instance, as for every other verb.
 */
export function pickList(input: { readonly named: boolean; readonly onDisk: readonly string[] }): readonly string[] | null {
  if (input.named || input.onDisk.length < 2) return null;
  return input.onDisk;
}

export function pickerLines(names: readonly string[], width: number, selected: number): ConsoleLine[] {
  return [
    line(fit("This machine runs more than one Collie instance. Pick the one to look at.", width), "dim"),
    line(""),
    ...names.map((name, i) => line(fit(`${i === selected ? "> " : "  "}${screenText(name)}`, width), i === selected ? "accent" : "plain", i)),
  ];
}

// ── The viewport ─────────────────────────────────────────────────────────────

/**
 * The first line to draw so the selected row is on screen, starting from `offset`. With no selection,
 * `offset` clamped to the lines there are.
 */
export function scrollTo(lines: readonly ConsoleLine[], height: number, offset: number, selected: number | null): number {
  const max = Math.max(0, lines.length - height);
  let top = Math.min(Math.max(0, offset), max);
  if (selected === null) return top;
  const first = lines.findIndex((l) => l.item === selected);
  if (first < 0) return top;
  let last = first;
  while (last + 1 < lines.length && lines[last + 1]?.item === selected) last += 1;
  if (first < top) top = Math.max(0, first - 1);
  if (last >= top + height) top = Math.min(max, last - height + 1);
  return top;
}
