import { closeSync, existsSync, openSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";

import type { JsonObject, JsonValue } from "./json.ts";
import type { UpdateStatus } from "./types.ts";
import type { PeerHealth } from "./crew/registry.ts";
import { apiError, type ApiErrorBody, type ApiErrorDetail, type ErrorCode } from "./error-codes.ts";
import { compareSemver, parsePrereleaseTag, runnerSetenvArgs } from "./update.ts";
import { inFlight, type UpdateRun, type UpdateRunState } from "./update-run.ts";
import { developmentBase } from "./version.ts";
import { isRequestId } from "./worktree-receipts.ts";

// `POST /api/update` — the phone's one-tap-plus-one-confirm start, and the preflight it is gated on
// (M15/05).
//
// ── WHY THE BRIDGE RE-DERIVES THE PREFLIGHT SHAPE ────────────────────────────
// The report is produced by `collie update --check --json` (cli/update-check.ts, schema 1). `cli/`
// may import from `bridge/`; nothing in `bridge/` may import from `cli/` — the direction rule stated
// in `bridge/update-run.ts`'s header. So the bridge does what it does with every other foreign
// document: it declares the shape it will believe and parses defensively. This is the same
// arrangement `bridge/json.ts` and `web/src/lib/json.ts` already live with, one boundary further
// out: the producer is a SUBPROCESS, so the two sides could not share a type even if the import
// direction allowed it. {@link PREFLIGHT_SCHEMA} is the version that keeps them honest — a report
// from a schema this build does not know is declined rather than half-read.
//
// ── WHY THE VERDICT IS A PURE FUNCTION ───────────────────────────────────────
// The handler lives inside `Bun.serve`, which `bun test` cannot stand up (CLAUDE.md). Every refusal
// this route can make is therefore decided by {@link updateStartVerdict}, which takes plain values
// and answers a plain value; `bridge/server.ts` renders it. The gate is the one thing NOT decided
// here — it is the pane path's own `guard(req, cfg, "write", pairing)` closure, handed in, so the
// two can never drift into two different answers to the same question (spec 05).

/** The preflight report's schema, as `cli/update-check.ts` stamps it. A report carrying any other
 *  number is declined: a reader that guessed at a document it does not know would gate an update on
 *  fields that had moved. */
export const PREFLIGHT_SCHEMA = 1;

/** One check's answer, as the preflight prints it. `id` is stable; the prose is not. */
export interface PreflightCheck {
  readonly id: string;
  readonly verdict: "green" | "amber" | "red";
  readonly reason: string;
  /** The one command that clears it, where one exists. */
  readonly remedy?: string;
}

/** The whole report: the worst verdict, and every check that produced it. */
export interface PreflightReport {
  readonly schema: number;
  readonly verdict: "green" | "amber" | "red";
  /**
   * How the machine that produced this report is installed, when it named a kind this build knows.
   *
   * **A FIELD, never a check id** — an id labels a sentence and a sentence gets reworded; the kind
   * is the fact. Absent means unknown, and unknown counts as not packaged, which is exactly how a
   * report older than the field behaved before it existed.
   */
  readonly installKind?: UpdateStatus["installKind"];
  readonly checks: readonly PreflightCheck[];
  /**
   * The build `collie update --rollback` would go back to (M60 spec 01): the version running now and
   * the older one kept on disk. Absent when this install keeps none, which is what the phone's Roll
   * back row and {@link rollbackVerdict} both read. A report older than the field has none.
   */
  readonly rollback?: { readonly from: string; readonly to: string };
}

/** The install kinds this build knows. A report naming anything else reads as unknown, never a kind. */
const KNOWN_INSTALL_KINDS: ReadonlySet<string> = new Set<UpdateStatus["installKind"]>([
  "linked-clone",
  "detached-checkout",
  "binary",
  "packaged",
  "unknown",
]);

/** The kind off a foreign document, or `undefined` for absent and for anything this build cannot read. */
function readInstallKind(value: JsonValue | undefined): UpdateStatus["installKind"] | undefined {
  if (typeof value !== "string" || !KNOWN_INSTALL_KINDS.has(value)) return undefined;
  // SAFETY: `KNOWN_INSTALL_KINDS` holds exactly the five members of the union, and the guard above
  // returned for every string that is not one of them.
  return value as UpdateStatus["installKind"];
}

const VERDICTS: ReadonlySet<string> = new Set(["green", "amber", "red"]);

const RANK = { green: 0, amber: 1, red: 2 } satisfies Record<"green" | "amber" | "red", number>;

/** The worst of a set of verdicts. The CLI's own summary rule, restated (nothing here may import it). */
export function worstVerdict(verdicts: readonly ("green" | "amber" | "red")[]): "green" | "amber" | "red" {
  let seen: "green" | "amber" | "red" = "green";
  for (const v of verdicts) if (RANK[v] > RANK[seen]) seen = v;
  return seen;
}

/**
 * The argv of the preflight the PHONE runs.
 *
 * `--local` is the load-bearing word: this is the LEAD's own machine's answer. The crew's half of
 * the preflight comes from the peers themselves over the crew link (§19, M16/03) and is merged
 * below, never walked from here — the CLI's member walk runs over the operator's SSH, which a
 * bridge running as a service does not have.
 */
/**
 * The id of the one check a preflight reports when the CLI could not load this instance's config at
 * all: the one guard's stop on a full name in `COLLIE_INSTANCE` (ADR 0194), or any other refusal of
 * the config. Its reason is the CLI's own sentence, so the phone's existing `update.preflight_red`
 * line shows the fix, with the file's path, to the paired device only.
 */
export const CONFIG_CHECK_ID = "config";

/** The report `collie update --check --json` prints when the config does not load: one red {@link CONFIG_CHECK_ID} check. */
export function unloadedConfigReport(reason: string): PreflightReport {
  return { schema: PREFLIGHT_SCHEMA, verdict: "red", checks: [{ id: CONFIG_CHECK_ID, verdict: "red", reason }] };
}

export function preflightCommand(binary: string): string[] {
  return [binary, "update", "--check", "--local", "--json"];
}

/**
 * {@link PreflightCheck} while it is being BUILT field by field — the one place a check is not
 * readonly. A named contract rather than an inline type, so the optional `remedy` is declared where
 * the parser assigns it (the same arrangement `bridge/update-run.ts`'s `DraftRun` uses).
 */
interface DraftCheck {
  id: string;
  verdict: "green" | "amber" | "red";
  reason: string;
  remedy?: string;
}

const asRecord = (value: JsonValue): JsonObject | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;

/**
 * The report inside `stdout`, or null when there is none this build can read as one.
 *
 * The CLI prints JSON and nothing else under `--json`, but a subprocess is still a subprocess: a
 * warning on stdout from something further down would otherwise make the whole document unreadable,
 * so the widest JSON object in the output is taken. A malformed report reads the same as no report,
 * which the caller treats as "the preflight could not run" — never as "nothing is red".
 */
export function parsePreflightReport(stdout: string): PreflightReport | null {
  const text = stdout.trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let doc: JsonValue;
  try {
    // SAFETY: `JSON.parse` answers a JSON value, and every field read off it below is validated —
    // the verdicts against a closed set, the checks against their required string fields. Nothing
    // here becomes a path, a command or a credential; it is printed and compared.
    doc = JSON.parse(text.slice(start, end + 1)) as JsonValue;
  } catch {
    return null;
  }
  const rec = asRecord(doc);
  if (rec === null) return null;
  if (rec.schema !== PREFLIGHT_SCHEMA) return null;
  const verdict = rec.verdict;
  if (typeof verdict !== "string" || !VERDICTS.has(verdict)) return null;
  const rawChecks = rec.checks;
  if (!Array.isArray(rawChecks)) return null;
  const checks: PreflightCheck[] = [];
  for (const raw of rawChecks) {
    const c = asRecord(raw);
    if (c === null) return null;
    const { id, reason, remedy } = c;
    const cv = c.verdict;
    if (typeof id !== "string" || typeof reason !== "string") return null;
    if (typeof cv !== "string" || !VERDICTS.has(cv)) return null;
    // Assigned, never conditionally spread: a check with no remedy carries NO such key.
    const parsed: DraftCheck = {
      id,
      // SAFETY: `VERDICTS` holds exactly the three members of the verdict union, and the guard above
      // returned for every string that is not one of them.
      verdict: cv as "green" | "amber" | "red",
      reason,
    };
    if (typeof remedy === "string") parsed.remedy = remedy;
    checks.push(parsed);
  }
  // The phone's payload carries no `crew` — the card is the LEAD's own answer. A report that still
  // has one (an older CLI, or a terminal run read here) folded its members into the top verdict, so
  // dropping the members while keeping that verdict would show a red card with no red row. The
  // verdict is re-derived from the checks that remain. `--local` makes this a belt-and-braces path.
  // SAFETY: `verdict` was checked against `VERDICTS` above, which holds exactly the three members of
  // the union, and the guard there returned for every string that is not one of them.
  const printed = verdict as "green" | "amber" | "red";
  const members = rec.crew;
  const topLevel = members === undefined ? printed : worstVerdict(checks.map((c) => c.verdict));
  const kind = readInstallKind(rec.installKind);
  // Assigned, never conditionally spread: a report that named no kind must carry NO such key.
  const base: PreflightReport = { schema: PREFLIGHT_SCHEMA, verdict: topLevel, checks };
  const withKind = kind === undefined ? base : { ...base, installKind: kind };
  const back = readRollback(rec.rollback);
  return back === null ? withKind : { ...withKind, rollback: back };
}

/** `{ from, to }`, both non-empty strings, or null. Anything else reads as no rollback offered. */
function readRollback(value: JsonValue | undefined): { readonly from: string; readonly to: string } | null {
  const rec = value === undefined ? null : asRecord(value);
  if (rec === null) return null;
  const { from, to } = rec;
  if (typeof from !== "string" || typeof to !== "string" || from === "" || to === "") return null;
  return { from, to };
}

/** The first red check in `report`, or null. What the refusal NAMES — "unavailable" is not a reason. */
export function firstRed(report: PreflightReport): PreflightCheck | null {
  return report.checks.find((c) => c.verdict === "red") ?? null;
}

/** How long a cached preflight stays fresh. The card polls; the CLI shells out to git and doctor. */
export const PREFLIGHT_TTL_MS = 60_000;

// ── The crew's half of the preflight (M16/03) ────────────────────────────────
//
// Every collie builds a `PreflightCache`, lead or peer, so a peer can answer for ITSELF without an
// SSH session anybody has to hold. It publishes that answer as one additive-optional object beside
// `GET /crew/v1/snapshot`'s body (CREW_PROTOCOL.md §19), the lead's sweep banks it, and the card
// reads the bank. Nothing here dials, spawns or walks members: `--local` is untouched, and the lead
// never asks a peer to check a third machine.

/**
 * The most checks the wire carries for one member, and the id of the check that says so when the
 * rest were dropped.
 *
 * The poll's budget is §10.1's and this must not grow it, so the list is bounded rather than
 * trusted. The report's own `verdict` is carried whole and is never re-derived from the checks that
 * survived — a truncated list can therefore never turn a red member green — and the list is ordered
 * worst-first BEFORE it is cut, so a red member always keeps the reason that made it red.
 */
export const CREW_PREFLIGHT_MAX_CHECKS = 16;
/** The synthetic trailing check. GREEN on purpose: stating a truncation must not invent a finding. */
export const CREW_PREFLIGHT_TRUNCATED_ID = "checks-truncated";

/** One member's own preflight, as it crosses the link and as the lead banks it. */
export interface PeerPreflight {
  /** That member's own top verdict, carried whole — never re-derived from `checks`. */
  readonly verdict: "green" | "amber" | "red";
  /** When that member produced the report, on **its own** clock, epoch ms. Passed through untouched. */
  readonly asOf: number;
  /**
   * How that member is installed, when it named a kind (CREW_PROTOCOL.md §19, added 2026-09-06).
   *
   * Additive-optional with the closed reading §7.1 requires: **absent means unknown, and unknown is
   * not packaged**, so a member older than this field is driven exactly as it was before it existed.
   */
  readonly installKind?: UpdateStatus["installKind"];
  readonly checks: readonly PreflightCheck[];
}

/** Worst first, stably — the order the reasons are read in, and the order truncation keeps. */
export function worstFirst(checks: readonly PreflightCheck[]): readonly PreflightCheck[] {
  return checks.toSorted((a, b) => RANK[b.verdict] - RANK[a.verdict]);
}

/**
 * The check list one member publishes: worst first, capped at {@link CREW_PREFLIGHT_MAX_CHECKS},
 * and **truncation stated rather than silent**.
 *
 * Applied on both ends — the peer caps what it emits, the lead caps what it reads — because a bound
 * that only one side enforces is a bound the other side can be talked out of.
 */
export function crewPreflightChecks(checks: readonly PreflightCheck[]): readonly PreflightCheck[] {
  const ordered = worstFirst(checks);
  if (ordered.length <= CREW_PREFLIGHT_MAX_CHECKS) return ordered;
  const kept = ordered.slice(0, CREW_PREFLIGHT_MAX_CHECKS - 1);
  const dropped = ordered.length - kept.length;
  return [
    ...kept,
    {
      id: CREW_PREFLIGHT_TRUNCATED_ID,
      verdict: "green",
      reason: `${dropped} further check${dropped === 1 ? "" : "s"} were not carried over the crew link`,
    },
  ];
}

/** The wire name of the field, and of the header that asks for a fresh one (CREW_PROTOCOL.md §19). */
export const CREW_PREFLIGHT_FIELD = "updatePreflight";

/** What one member publishes beside its snapshot body. `null` ⇒ it has nothing to say, which is unknown. */
export function peerPreflightWire(report: PreflightReport | null, asOf: number | null): PeerPreflight | null {
  if (report === null || asOf === null) return null;
  const wire: PeerPreflight = {
    verdict: report.verdict,
    asOf,
    // The remedy is deliberately dropped: it is a command for the operator of THAT machine, and the
    // lead's card names a member and a reason, never a shell line to run somewhere else.
    checks: crewPreflightChecks(report.checks).map((c) => ({ id: c.id, verdict: c.verdict, reason: c.reason })),
  };
  // Assigned, never conditionally spread: a member that knows no kind sends NO key rather than one
  // whose value is `undefined`, which is what "absent" has to look like on the wire.
  return report.installKind === undefined ? wire : { ...wire, installKind: report.installKind };
}

/**
 * Read a member's `updatePreflight` off the answer its snapshot rode on.
 *
 * `null` for every shape this build cannot read as a report — absent, half-formed, a verdict outside
 * the closed set — and `null` means **unknown**, never green (§7.1). A peer that has not run its
 * check yet, or whose check could not run, lands here, and the card blocks on it by name.
 */
export function parsePeerPreflight(value: JsonValue): PeerPreflight | null {
  const rec = asRecord(value);
  if (rec === null) return null;
  const field = asRecord(rec[CREW_PREFLIGHT_FIELD] ?? null);
  if (field === null) return null;
  const verdict = field.verdict;
  const asOf = field.asOf;
  if (typeof verdict !== "string" || !VERDICTS.has(verdict)) return null;
  if (typeof asOf !== "number" || !Number.isSafeInteger(asOf) || asOf <= 0) return null;
  const rawChecks = field.checks;
  if (!Array.isArray(rawChecks)) return null;
  const checks: PreflightCheck[] = [];
  for (const raw of rawChecks) {
    const c = asRecord(raw);
    if (c === null) return null;
    const { id, reason } = c;
    const cv = c.verdict;
    if (typeof id !== "string" || typeof reason !== "string") return null;
    if (typeof cv !== "string" || !VERDICTS.has(cv)) return null;
    // SAFETY: `VERDICTS` holds exactly the three members of the verdict union, and the guard above
    // returned for every string that is not one of them.
    checks.push({ id, verdict: cv as "green" | "amber" | "red", reason });
  }
  const parsed: PeerPreflight = {
    // SAFETY: checked against `VERDICTS` above, which holds exactly the three members of the union.
    verdict: verdict as "green" | "amber" | "red",
    asOf,
    checks: crewPreflightChecks(checks),
  };
  const kind = readInstallKind(field.installKind);
  return kind === undefined ? parsed : { ...parsed, installKind: kind };
}

// ── The crew's half of the RUN (M16/04) ──────────────────────────────────────

/**
 * The trimmed run record a member publishes beside its snapshot body (CREW_PROTOCOL.md §20).
 *
 * The lead cannot otherwise know a peer is moving or has fallen back: the version alone says only
 * "still behind", and a peer that tried and rolled back looks exactly like a peer that has not
 * started. It rides ALONGSIDE the body for the reason `updatePreflight` does — `body` is the object
 * that machine serves its own browser, and a crew-only fact has no business in the browser's
 * snapshot type — and it carries no pid, no log tail and no recovery command: those are for the
 * operator of THAT machine, and the lead's page names a member, a state and a reason.
 */
export interface PeerRunReport {
  readonly state: UpdateRunState;
  /** The version that run was moving to, as that machine spells it. Never re-derived here. */
  readonly to: string | null;
  /** The run it belongs to, or null. A leg is only matched against the run the lead is driving. */
  readonly runId: string | null;
  readonly reason: string | null;
  /** That machine's own stamp, passed through untouched — nothing here can make an old fact new. */
  readonly updatedAt: number | null;
}

/** The wire name of {@link PeerRunReport}'s field, beside {@link CREW_PREFLIGHT_FIELD} (§20). */
export const CREW_RUN_FIELD = "updateRun";

/**
 * The wire name of the member's own running version on `snapshot`'s answer, in the same seat as
 * {@link CREW_PREFLIGHT_FIELD} and {@link CREW_RUN_FIELD} (§5, §19 — the 2026-09-04 amendment).
 *
 * Spelled exactly as `hello` spells it, because it is the same fact: `hello` and `snapshot` are two
 * places one version crosses one link, and a second spelling would invite a second reading.
 */
export const CREW_VERSION_FIELD = "version";

/** How much of a reason crosses the link. A log tail is that machine's own business, not the crew's. */
export const CREW_RUN_REASON_MAX = 240;

/** What one member publishes. `null` ⇒ it has never run an update, which is nothing to report. */
export function peerRunWire(run: UpdateRun | null): PeerRunReport | null {
  if (run === null) return null;
  return {
    state: run.state,
    to: run.to,
    runId: run.runId ?? null,
    reason: run.reason === undefined ? null : run.reason.slice(0, CREW_RUN_REASON_MAX),
    updatedAt: run.updatedAt,
  };
}

/**
 * Read a member's `updateRun` off the answer its snapshot rode on.
 *
 * `null` for every shape this build cannot read as one, which is the closed reading: a member that
 * reported nothing is a member the lead has learned nothing new about, never a member that
 * succeeded.
 */
export function parsePeerRun(value: JsonValue): PeerRunReport | null {
  const rec = asRecord(value);
  if (rec === null) return null;
  const field = asRecord(rec[CREW_RUN_FIELD] ?? null);
  if (field === null) return null;
  const state = field.state;
  if (typeof state !== "string" || !RUN_STATES.has(state)) return null;
  const { to, runId, reason, updatedAt } = field;
  return {
    // SAFETY: `RUN_STATES` holds exactly the members of `UpdateRunState`, and the guard above
    // returned for every string that is not one of them.
    state: state as UpdateRunState,
    to: typeof to === "string" && to !== "" ? to : null,
    runId: typeof runId === "string" && runId !== "" ? runId : null,
    reason: typeof reason === "string" && reason !== "" ? reason.slice(0, CREW_RUN_REASON_MAX) : null,
    updatedAt: typeof updatedAt === "number" && Number.isSafeInteger(updatedAt) ? updatedAt : null,
  };
}

/** Every member of `UpdateRunState`. Anything else is a member reporting nothing. */
const RUN_STATES: ReadonlySet<string> = new Set<UpdateRunState>([
  "idle",
  "preflight",
  "staging",
  "restarting",
  "verifying",
  "done",
  "rolled-back",
  "stuck",
  "interrupted",
]);

/**
 * A member's verdict as the card reads it. `unknown` is the fourth, and it is not a shade of green:
 * it is "we could not check this machine", which blocks the confirm exactly as a red does.
 */
export type CrewVerdict = "green" | "amber" | "red" | "unknown";

/** One row of `GET /api/update/check`'s `crew` array. */
export interface CrewUpdateRow {
  readonly name: string;
  /** What that member last reported over the link, or `null` when it has reported none. */
  readonly version: string | null;
  readonly verdict: CrewVerdict;
  /** The reason strings of its non-green checks, worst first. A red row always has at least one. */
  readonly reasons: readonly string[];
  /** That member's own stamp for the report, or `null` when there is no report to date. */
  readonly asOf: number | null;
  /**
   * How that member is installed, when its own report named a kind (§19). Absent means unknown, and
   * unknown counts as not packaged.
   *
   * The page reads it for one thing only: a `packaged` member waits for its package manager, so it
   * is shown as such and left out of the peers-behind count. A count the operator cannot clear from
   * the phone is a nag, and the tap it would send them to refuses on that machine (ADR 0035).
   */
  readonly installKind?: UpdateStatus["installKind"];
  /**
   * The lead's own health for this member, when it has one (`bridge/crew/registry.ts`). Absent on a
   * row built by anything that does not track health, and absent counts as "no idea why".
   *
   * It exists so that {@link mergedUpdateVerdict} can tell an `unknown` member that is ABSENT from
   * one that is merely uninspected. ADR 0050's rule is that absence does not block, and without this
   * field every `unknown` reads the same and the rule cannot be applied.
   */
  readonly health?: PeerHealth;
}

/** What the lead knows about one member when it composes a row. All of it banked by the sweep. */
export interface CrewMemberFacts {
  readonly name: string;
  readonly version: string | null;
  readonly preflight: PeerPreflight | null;
  /** The lead's own health for this member, when it has one. See {@link CrewUpdateRow.health}. */
  readonly health?: PeerHealth;
}

/** The reason strings a report contributes: its non-green checks, worst first. */
function reasonsOf(checks: readonly PreflightCheck[]): string[] {
  return worstFirst(checks)
    .filter((c) => c.verdict !== "green")
    .map((c) => c.reason);
}

/** What the card shows for a member nobody could check. Names the member, because "red" alone is not a reason. */
export function unknownReason(name: string): string {
  return `we could not check ${name}`;
}

/**
 * One row per member, from what the sweep banked and from nothing else.
 *
 * A member with no banked report is `unknown` with the reason that says so — never omitted, and
 * never green. `asOf` is that member's own stamp, passed through untouched: a green from six hours
 * ago and a green from four seconds ago are different claims.
 */
export function crewUpdateRows(members: readonly CrewMemberFacts[]): CrewUpdateRow[] {
  return members.map((m) => {
    if (m.preflight === null) {
      const row: CrewUpdateRow = {
        name: m.name,
        version: m.version,
        verdict: "unknown",
        reasons: [unknownReason(m.name)],
        asOf: null,
      };
      return m.health === undefined ? row : { ...row, health: m.health };
    }
    const reasons = reasonsOf(m.preflight.checks);
    const row: CrewUpdateRow = {
      name: m.name,
      version: m.version,
      verdict: m.preflight.verdict,
      // A red row with no reason is a defect (M15/03's rule), and truncation cannot cause one — the
      // list is cut worst-first, so a red check is the last thing to go.
      reasons: m.preflight.verdict === "red" && reasons.length === 0 ? [unknownReason(m.name)] : reasons,
      asOf: m.preflight.asOf,
    };
    // Assigned, never conditionally spread: a member that named no kind carries NO such key.
    const kind = m.preflight.installKind;
    return kind === undefined ? row : { ...row, installKind: kind };
  });
}

const CREW_VERDICTS: ReadonlySet<string> = new Set(["green", "amber", "red", "unknown"]);

/**
 * The `crew` rows inside a `GET /api/update/check` answer, read defensively.
 *
 * The reader is `collie crew update`, over loopback against this collie's own bridge — a different
 * process, possibly a different build, so the body is parsed like any other foreign document. A row
 * this build cannot read whole is DROPPED rather than half-believed; the transcript is then quieter
 * and nothing else changes, because that transcript is a nicety and never a gate.
 */
export function parseCrewRows(doc: JsonValue): CrewUpdateRow[] {
  const rec = asRecord(doc);
  if (rec === null) return [];
  const rows = rec.crew;
  if (!Array.isArray(rows)) return [];
  const out: CrewUpdateRow[] = [];
  for (const raw of rows) {
    const row = asRecord(raw);
    if (row === null) continue;
    const { name, verdict, version, reasons, asOf } = row;
    if (typeof name !== "string" || typeof verdict !== "string" || !CREW_VERDICTS.has(verdict)) continue;
    const parsed: CrewUpdateRow = {
      name,
      version: typeof version === "string" ? version : null,
      // SAFETY: checked against `CREW_VERDICTS` on the line above, which holds exactly the four
      // members of the union, and the guard there skipped every string that is not one of them.
      verdict: verdict as CrewVerdict,
      reasons: Array.isArray(reasons) ? reasons.filter((r): r is string => typeof r === "string") : [],
      asOf: typeof asOf === "number" && Number.isSafeInteger(asOf) ? asOf : null,
    };
    const kind = readInstallKind(row.installKind);
    out.push(kind === undefined ? parsed : { ...parsed, installKind: kind });
  }
  return out;
}

/** The merged answer: the worst verdict in the crew, and the machine that produced it. */
export interface MergedUpdateVerdict {
  readonly verdict: CrewVerdict;
  /** The member the verdict came from, or `null` when everything is green. */
  readonly member: string | null;
  /** That member's own sentence for it, or `null`. */
  readonly reason: string | null;
  /** Whether the confirm is refused. Red and unknown both refuse; amber never does. */
  readonly blocks: boolean;
}

/**
 * The ONE function the card, the ribbon and `POST /api/update`'s refusal all read (M16/03).
 *
 * The lead's own `preflight.verdict` stays what it is — its own machine's answer, from `--local`.
 * This is the crew-wide gate on top of it, computed with {@link worstVerdict} so a second summary
 * rule cannot come to disagree with the first, and it always names the machine: "red" rendered
 * without a member beside it is a dead end for the operator holding the phone.
 *
 * `unknown` is decided AFTER red and BEFORE amber. A member nobody could check is not a reason to
 * hide a member that is actually red, and it is not a shade of amber either.
 *
 * WHETHER AN UNKNOWN MEMBER BLOCKS DEPENDS ON WHAT IS BEING ASKED (ADR 0050). `tolerateAbsent` is
 * set by the LEAD'S OWN START, and it says: a member whose health is `unreachable` is ABSENT, not
 * uninspected, and absence does not block this machine's own move. It is left false for a
 * PEERS-ONLY run, where the members are the whole point of the request.
 *
 * Without it the ADR's rule holds only until the lead's next restart, WHICH THE UPDATE ITSELF
 * PERFORMS: the banked peer reports live in memory (`bridge/crew/registry.ts`), so a restart leaves
 * every enrolled member `unknown`, and the card's button, which reads only the lead's own red, goes
 * live over a tap that then returns 412. A live button that refuses is worse than a disabled one.
 */
export function mergedUpdateVerdict(
  lead: PreflightReport | null,
  crew: readonly CrewUpdateRow[],
  selfName = "this collie",
  opts: { readonly tolerateAbsent?: boolean } = {},
): MergedUpdateVerdict {
  const leadRow: CrewUpdateRow =
    lead === null
      ? { name: selfName, version: null, verdict: "unknown", reasons: [unknownReason(selfName)], asOf: null }
      : { name: selfName, version: null, verdict: lead.verdict, reasons: reasonsOf(lead.checks), asOf: null };
  const rows = [leadRow, ...crew];
  const red = rows.find((r) => r.verdict === "red");
  if (red !== undefined) return { verdict: "red", member: red.name, reason: red.reasons[0] ?? null, blocks: true };
  const unknown = rows.find((r) => r.verdict === "unknown");
  if (unknown !== undefined) {
    // EXACT EQUALITY AGAINST ONE STATE, deliberately, never `!== "reachable"`. `incompatible`,
    // `refused` and `conflicted` all mean the member ANSWERED and said something, which is not
    // absence and must keep blocking. The lead's own row carries no health at all, so a lead with no
    // report of its own blocks too.
    //
    // One thing this cannot see: `unreachable` also covers a bare 401, a rotated secret or a dropped
    // pin (`peer-client.ts`'s `authRefused`), which is a present refusal rather than a machine that
    // is away. §10.2 keeps calling it `unreachable` on the wire and the row carries only that word,
    // so it is tolerated here as well. That is the same answer `secret-generation` already gets: the
    // member is stranded already, and this lead taking a release neither causes nor deepens it.
    const absent = (r: CrewUpdateRow): boolean => opts.tolerateAbsent === true && r.health === "unreachable";
    const blocking = rows.find((r) => r.verdict === "unknown" && !absent(r));
    if (blocking !== undefined) {
      return { verdict: "unknown", member: blocking.name, reason: blocking.reasons[0] ?? null, blocks: true };
    }
    // Every unknown left is a member the lead knows it cannot reach. The verdict still SAYS unknown,
    // so the card can name the machine and say it will be skipped; it just stops refusing the tap.
    return { verdict: "unknown", member: unknown.name, reason: unknown.reasons[0] ?? null, blocks: false };
  }
  // Everything left is green or amber, which is exactly `worstVerdict`'s domain.
  const verdict = worstVerdict(rows.map((r) => (r.verdict === "amber" ? "amber" : "green")));
  if (verdict === "green") return { verdict: "green", member: null, reason: null, blocks: false };
  const amber = rows.find((r) => r.verdict === "amber");
  return { verdict: "amber", member: amber?.name ?? null, reason: amber?.reasons[0] ?? null, blocks: false };
}

/**
 * The peer's allowance for `X-Crew-Preflight: fresh` (CREW_PROTOCOL.md §19).
 *
 * The header is a **request** for a re-read, not an order, and it is honoured at most once per
 * {@link PREFLIGHT_TTL_MS} — so a phone sitting on the update page cannot make a peer shell out to
 * git and `doctor` on every poll. That is `PreflightCache`'s own TTL doing its job across the link,
 * spelled once here rather than inferred at the call site.
 *
 * One gate per process, which IS "per member": the member is the machine holding the gate.
 */
export class FreshPreflightGate {
  private spentAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: { readonly now: () => number; readonly ttlMs?: number }) {}

  /** Whether a `fresh` request is honoured now. Spends the allowance when it answers `true`. */
  admit(): boolean {
    const now = this.deps.now();
    if (now - this.spentAt < (this.deps.ttlMs ?? PREFLIGHT_TTL_MS)) return false;
    this.spentAt = now;
    return true;
  }
}

/**
 * One tick of the update cadence — the monitor's release check, plus a **peer's** own preflight
 * refresh (M16/03).
 *
 * It rides the two timers `bridge/index.ts` already arms (`UPDATE_FIRST_DELAY_MS`,
 * `UPDATE_INTERVAL_MS` — 6 h) rather than becoming a third timer with a third opinion about how
 * often to shell out. A lead and a solo instance refresh nothing here: the card's own read is what
 * runs their preflight, and it always has been.
 */
export function updateCadenceTick(a: {
  readonly isPeer: boolean;
  readonly checkRelease: () => void;
  readonly refreshPreflight?: () => void;
}): void {
  a.checkRelease();
  if (a.isPeer) a.refreshPreflight?.();
}

/** Running `collie update --check --json` once. `ok` is the exit code being 0 or {@link EXIT.FAIL} —
 *  a red preflight EXITS NON-ZERO and still prints a perfectly good report, so the caller reads the
 *  document either way and only a missing document means "could not run". */
export type PreflightRunner = () => Promise<{ readonly stdout: string }>;

/**
 * The bridge's cached view of `collie update --check --json`.
 *
 * Cached because the card polls it and the check itself is not cheap — it asks git for the remote's
 * tags and runs `doctor`. One run per {@link PREFLIGHT_TTL_MS} at most, plus whatever the update
 * route forces before it starts anything: the client's disabled button is a courtesy, the server's
 * own fresh run is the gate.
 *
 * Concurrent callers await the SAME run, exactly as {@link import("./update.ts").UpdateMonitor}
 * de-dupes its release check — two phones polling must not become two subprocesses.
 */
export class PreflightCache {
  private value: PreflightReport | null = null;
  private at = Number.NEGATIVE_INFINITY;
  private running: Promise<PreflightReport | null> | null = null;

  constructor(
    private readonly deps: {
      readonly run: PreflightRunner;
      readonly now: () => number;
      readonly ttlMs?: number;
    },
  ) {}

  /**
   * What the cache holds **right now**, without running anything. `null` until a run has landed.
   *
   * The crew's read (`GET /crew/v1/snapshot`) takes this path and not {@link PreflightCache.get}:
   * the lead's sweep runs on a strict per-poll budget (CREW_PROTOCOL.md §10.1), and a stale entry
   * that shelled out to git mid-sweep would turn a healthy member unreachable. The peer's own 6 h
   * refresh is what keeps this warm; `asOf` is what says how warm.
   */
  peek(): { readonly report: PreflightReport | null; readonly at: number } | null {
    return this.at === Number.NEGATIVE_INFINITY ? null : { report: this.value, at: this.at };
  }

  /** The report, fresh within the TTL. `force` re-runs it now — what the update route does. */
  get(force = false): Promise<PreflightReport | null> {
    const ttl = this.deps.ttlMs ?? PREFLIGHT_TTL_MS;
    if (!force && this.deps.now() - this.at < ttl) return Promise.resolve(this.value);
    if (this.running) return this.running;
    this.running = this.runOnce().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runOnce(): Promise<PreflightReport | null> {
    let report: PreflightReport | null;
    try {
      report = parsePreflightReport((await this.deps.run()).stdout);
    } catch (error) {
      // The subprocess could not be started at all. That is "no report", which refuses the update —
      // never "nothing is red". Logged, because the card then says only "could not be run".
      console.warn(`[update] preflight could not start: ${error instanceof Error ? error.message : String(error)}`);
      report = null;
    }
    this.value = report;
    this.at = this.deps.now();
    return report;
  }
}

// ── The start verdict ────────────────────────────────────────────────────────

/** What `POST /api/update` decided. `start` carries what the server is about to install. */
export type UpdateStartVerdict =
  | { readonly kind: "start"; readonly to: string; readonly major: boolean }
  /**
   * The **peers-only** run (M16/04): this lead is already current, and one or more members are
   * behind or have rolled back. `to` is the version the lead is itself running, which is what the
   * members level to; nothing on this machine moves.
   */
  | { readonly kind: "peers"; readonly to: string }
  | { readonly kind: "refuse"; readonly status: number; readonly body: ApiErrorBody };

const refuse = (status: number, code: ErrorCode, detail?: ApiErrorDetail): UpdateStartVerdict => ({
  kind: "refuse",
  status,
  body: apiError(code, detail),
});

/** The request body this route accepts, after parsing. Everything else is a 400. */
export interface UpdateStartRequest {
  readonly confirm: boolean;
  /** The version the operator READ about on the card, when the client sent one. */
  readonly target: string | null;
  /** The second consent, and only a major crossing needs it (ADR 0020). */
  readonly major: boolean;
  /**
   * "Retry crew update" (M16/04): start a run whose only legs are the PEERS.
   *
   * The page offers it as its single action exactly when this lead is current and a member is
   * behind or has rolled back — there is nothing to move the lead to, and a per-peer button would be
   * a second way to say the same thing. It mints a NEW run id, and that id is what permits a member
   * that rolled back one further attempt at the same tag.
   */
  readonly peersOnly: boolean;
}

// A retry sends the run record's target, which a staged checkout writes as its folder name
// (`v1.31.1`); the verdict compares bare versions, so a leading `v` on a release tag would
// fail the target check with 409 target_mismatch.
const normalizeTarget = (raw: JsonValue | undefined): string | null => {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  return parsePrereleaseTag(trimmed) !== null ? trimmed.slice(1) : trimmed;
};

/** Parse an untrusted body. `null` when it is not an object — the caller answers 400. */
export function parseUpdateStartRequest(body: JsonValue): UpdateStartRequest | null {
  const rec = asRecord(body);
  if (rec === null) return null;
  return {
    confirm: rec.confirm === true,
    target: normalizeTarget(rec.target),
    major: rec.major === true,
    peersOnly: rec.peersOnly === true,
  };
}

/** Everything the verdict is decided from — all of it read before the request arrived. */
export interface UpdateStartState {
  /** The running version. */
  readonly current: string;
  /** What a ROUTINE update would install (never crosses a major), or null. */
  readonly latest: string | null;
  /** The newest release above the running major, or null (ADR 0020). */
  readonly majorAvailable: string | null;
  /** The run record on disk, resolved. */
  readonly run: UpdateRun | null;
  /** Whether the updater's lock is held by a live process. */
  readonly lockHeld: boolean;
  /**
   * The sentence that names another instance of this install holding the per-install lock ("the
   * instance next of this install is updating"), or absent. It holds the start as `lockHeld` does and
   * rides the 409's `state`, so the phone says who holds it.
   */
  readonly lockHolder?: string | null;
  /** The freshly-run preflight, or null when it could not be run at all. */
  readonly preflight: PreflightReport | null;
  /**
   * How this Collie is installed. Read for exactly one refusal: a `packaged` root is one Collie
   * does not replace files in, and its preflight is green, so no other gate here would catch it.
   */
  readonly installKind?: UpdateStatus["installKind"];
  /**
   * The BUILD this process answers with (`collieVersionBare`, `<semver>` or `<semver>+<sha>`), the
   * string the crew reads. NOT {@link current}, which is `package.json`'s plain version and carries no
   * `-dev`. Read for exactly one refusal: a development build states no release
   * (`leadReleaseHeader` in `crew/follow.ts`), so no member would ever be handed a turn by it.
   * Absent ⇒ not known, and nothing is refused on it.
   */
  readonly build?: string;
  /**
   * Every member's row, as the sweep banked it (M16/03). Absent ⇒ solo, which is `[]` and green.
   *
   * One confirm covers the crew, so the gate covers the crew: a member that is red — or that nobody
   * could check — refuses the run here, with its own name and its own sentence, exactly as the card
   * showed before the operator tapped.
   */
  readonly crew?: readonly CrewUpdateRow[];
  /**
   * Every peer's leg of the run this lead last drove (M16/04). Absent ⇒ no run, which is `[]`.
   *
   * Read only by the peers-only branch, and only to answer "is there anything for a retry to do":
   * a member behind the lead's own version, or one that rolled back.
   */
  readonly peers?: readonly { readonly name: string; readonly state: string }[];
  /**
   * Whether this lead's crew run is still open (`UpdateTurns.open`). Absent ⇒ no run. A second
   * confirm while one is open is refused: it would replace the run's legs while a member may still
   * be building under the first run's id (A5).
   */
  readonly crewRunOpen?: boolean;
}

/** The other instance holding the per-install lock, as its sentence, or null. */
const heldBy = (state: { readonly lockHolder?: string | null }): string | null => {
  const holder = (state.lockHolder ?? "").trim();
  return holder === "" ? null : holder;
};

/**
 * Whether this request starts an update, and if not, exactly why not.
 *
 * The order is the order the refusals matter in, and it is not arbitrary:
 *
 *  1. **No confirm, no update.** One tap plus one confirm is the whole contract; a body without the
 *     confirm is a client bug or a forged request, and either way nothing should move.
 *  2. **A run is already going.** This is what makes a double tap idempotent (spec 04's lock): the
 *     second POST is a refusal that NAMES the run, never a second updater.
 *  3. **The preflight.** Re-run by the server on every start, whatever the client believed — the
 *     disabled button is a courtesy and this is the gate. A report that could not be produced is a
 *     refusal too: "we could not check" is not "nothing is red".
 *  4. **The major crossing.** Asked for by name and consented to by name, or refused with the words
 *     that say so. It must not be possible to cross a major by tapping the button you tapped last
 *     week.
 *  5. **The target the operator read.** A stale card must not consent to a version nobody read
 *     about, so a target that no longer matches what this collie would install is refused.
 */
export function updateStartVerdict(req: UpdateStartRequest, state: UpdateStartState): UpdateStartVerdict {
  if (!req.confirm) return refuse(400, "update.confirm_required");

  const running = state.run !== null && inFlight(state.run.state);
  if (running || state.lockHeld || heldBy(state) !== null) {
    return refuse(409, "update.in_progress", { state: running ? (state.run?.state ?? "staging") : (heldBy(state) ?? state.run?.state ?? "staging") });
  }
  // One confirm at a time for the CREW too (A5). The same code and sentence an older phone already
  // renders: "An update is already running (levelling the crew). Nothing was started." The run is
  // bounded (`CREW_RUN_TTL_MS`), so this refusal is too.
  if (state.crewRunOpen === true) return refuse(409, "update.in_progress", { state: "levelling the crew" });

  // ── A DEVELOPMENT BUILD CANNOT LEAD THE CREW (2026-11-09) ───────────────────
  // A `-dev` build states no release, so a member never takes a turn from it and every leg waits for
  // the twenty minute wall clock. Refused here, before any leg is queued, peers-only or not. A solo
  // development build queues no leg, so its own start is left to the gates below.
  if (leadsNoUpdate(req, state)) return refuse(409, "update.dev_lead");

  // ── THE PEERS-ONLY RUN (M16/04) ─────────────────────────────────────────────
  // Decided here, above the preflight, because the gates below are about THIS machine's own move and
  // this request asks for none: the lead is current, so there is no target for it and its own
  // `latest` says nothing about whether a member is behind. What is NOT skipped is the crew's half
  // of the gate — one confirm still covers the crew, so a member that is red or that nobody could
  // check refuses this exactly as it refuses an ordinary start.
  if (req.peersOnly) {
    const blocked = mergedUpdateVerdict(state.preflight, state.crew ?? []);
    if (blocked.blocks) {
      return refuse(412, "update.preflight_red", {
        check: blocked.member ?? "the crew",
        reason: blocked.reason ?? "the crew preflight could not be read",
      });
    }
    if (peersNeedLevelling(state)) return { kind: "peers", to: state.current };
    // "Nothing to do" and "nothing THIS route may do" are different answers, and only one of them is
    // true when the member behind is packaged: `memberBehind` leaves it out (ADR 0035), so without
    // this line the operator is told there is no release to take while one is sitting there.
    const held = (state.crew ?? []).find((m) => packagedAndBehind(m, state.current));
    if (held !== undefined) return refuse(409, "update.peers_packaged", { name: held.name });
    return refuse(409, "update.none_available");
  }

  // ── A PACKAGED INSTALL MOVES NOTHING OF ITS OWN (ADR 0035) ─────────────────
  // BELOW the peers-only branch on purpose. This install cannot move ITSELF, and that is the whole
  // claim; levelling the peers is a different act that works perfectly well from a lead that cannot
  // update itself, and refusing it here would take away the phone's only route to them.
  //
  // ABOVE the preflight checks, because there is nothing for them to catch: a packaged install's
  // preflight is deliberately green — nothing is wrong with it — so `firstRed` finds nothing and the
  // start would proceed. The client's disabled button is a courtesy, as the route that calls this
  // says outright; a cached bundle from before that button shipped, a second tab, or a plain POST
  // all arrive here with a green report. Without this line they mint a run id and spawn a
  // `collie update` whose only possible outcome is the refusal, recorded as a failed update on a
  // perfectly healthy machine.
  if (state.installKind === "packaged") return refuse(409, "update.packaged");

  if (state.preflight === null) return refuse(503, "update.preflight_unavailable");
  const red = firstRed(state.preflight);
  if (red !== null) {
    // The check's own id and its own sentence, both — the phone shows the reason in place of a
    // generic "unavailable", and a red preflight has to be legible without leaving the phone.
    return refuse(412, "update.preflight_red", { check: red.id, reason: red.reason });
  }

  // The crew's half of the same gate, decided by the ONE merge function the card and the ribbon
  // read (M16/03). The lead's own red is refused above and names its CHECK; a member's is named by
  // MACHINE, because that is the only handle the operator holding a phone has on it. An unknown
  // member blocks here too — "we could not check attic" is not "attic is fine".
  // `tolerateAbsent` here and NOT at the peers-only gate above: this request is this machine's own
  // move, and a member the lead cannot reach levels itself when it comes back (ADR 0016/0050).
  const merged = mergedUpdateVerdict(state.preflight, state.crew ?? [], undefined, { tolerateAbsent: true });
  if (merged.blocks) {
    return refuse(412, "update.preflight_red", {
      check: merged.member ?? "the crew",
      reason: merged.reason ?? "the crew preflight could not be read",
    });
  }

  const { majorAvailable } = state;
  if (!req.major && req.target !== null && majorAvailable !== null && req.target === majorAvailable) {
    return refuse(412, "update.major_confirm_required", { version: majorAvailable });
  }

  const would = req.major ? majorAvailable : state.latest;
  if (would === null || compareSemver(would, state.current) <= 0) {
    return refuse(409, "update.none_available");
  }
  if (req.target !== null && req.target !== would) {
    return refuse(409, "update.target_mismatch", { asked: req.target, would });
  }
  return { kind: "start", to: would, major: req.major };
}

/** Would this start queue crew legs on a lead whose build can never hand a member the turn? */
function leadsNoUpdate(req: UpdateStartRequest, state: UpdateStartState): boolean {
  if (leadLevelsCrew(state.build)) return false;
  return req.peersOnly || (state.crew ?? []).length > 0;
}

// ── The rollback verdict (M60 spec 01) ───────────────────────────────────────
// `POST /api/update/rollback` — the phone's "Roll back", which is `collie update --rollback` behind
// a confirm sheet, run by the same detached runner an update takes so its result reads the same.
//
// IT IS NOT AN UPDATE, AND IT IS GATED DIFFERENTLY. It installs nothing: the older build is already
// on disk, complete, and was healthy when it was current. So the preflight's REDS do not gate it (a
// red disk or an upstream that does not answer is exactly when going back must still work); only
// the preflight's `rollback` field does, because that is the one answer to "is there a previous
// build". What still gates it: the confirm, a run already going, a packaged install, and a stale
// sheet that read about another build than the one on disk now.
//
// THE REQUEST ID IS THE RUN ID. The phone mints a UUID per confirm and sends it; the run record
// carries it. A second POST with the same id (a retry after a dropped answer) is answered with the
// same receipt and starts nothing, whatever the run's state is by then. A new id while that run is
// still going is the ordinary double-tap refusal.

const refused = (status: number, code: ErrorCode, detail?: ApiErrorDetail): RollbackVerdict => ({
  kind: "refuse",
  status,
  body: apiError(code, detail),
});

/** What `POST /api/update/rollback` decided. */
export type RollbackVerdict =
  | { readonly kind: "start"; readonly from: string; readonly to: string; readonly runId: string }
  /** The same request id again: answer the receipt the first POST got, and start nothing. */
  | { readonly kind: "replay"; readonly from: string | null; readonly to: string | null; readonly runId: string }
  | { readonly kind: "refuse"; readonly status: number; readonly body: ApiErrorBody };

/** The body this route accepts, after parsing. */
export interface RollbackRequest {
  readonly confirm: boolean;
  /** The phone's UUID for this confirm, or null when the body carried none that is a UUID. */
  readonly requestId: string | null;
  /** The version the confirm sheet named, when the client sent one. */
  readonly target: string | null;
}

/** Parse an untrusted body. `null` when it is not an object — the caller answers 400. */
export function parseRollbackRequest(body: JsonValue): RollbackRequest | null {
  const rec = asRecord(body);
  if (rec === null) return null;
  const { requestId, target } = rec;
  return {
    confirm: rec.confirm === true,
    requestId: isRequestId(requestId) ? requestId : null,
    target: typeof target === "string" && target.trim() !== "" ? target.trim() : null,
  };
}

/** What the rollback verdict is decided from — read before the request arrived, or by the handler. */
export interface RollbackState {
  readonly run: UpdateRun | null;
  readonly lockHeld: boolean;
  /** As {@link UpdateStartState.lockHolder}. */
  readonly lockHolder?: string | null;
  readonly preflight: PreflightReport | null;
  readonly installKind?: UpdateStatus["installKind"];
  /** Whether this lead's crew run is still open. A rollback while members level to this build waits. */
  readonly crewRunOpen?: boolean;
}

/**
 * Whether this request starts a rollback, and if not, exactly why not. The order:
 *
 *  1. **No confirm, no rollback**, and **no request id, no rollback**: the id is the receipt.
 *  2. **The same id again** answers its receipt, before any refusal a finished run would now make.
 *  3. **A run is going** (an update, a rollback, or this lead's crew run): the double-tap refusal.
 *  4. **A packaged install** keeps no previous build of Collie's own; its package manager does.
 *  5. **The preflight could not run**: "we could not check" is not "there is a build to go back to".
 *  6. **No previous build** in the report.
 *  7. **A stale sheet**: the version it named is not the one on disk now.
 */
export function rollbackVerdict(req: RollbackRequest, state: RollbackState): RollbackVerdict {
  if (!req.confirm) return refused(400, "update.confirm_required");
  if (req.requestId === null) return refused(400, "update.request_id_required");
  const { run } = state;
  if (run !== null && run.runId === req.requestId) {
    return { kind: "replay", from: run.from, to: run.to, runId: req.requestId };
  }
  if ((run !== null && inFlight(run.state)) || state.lockHeld || heldBy(state) !== null) {
    return refused(409, "update.in_progress", { state: run !== null && inFlight(run.state) ? run.state : (heldBy(state) ?? run?.state ?? "staging") });
  }
  if (state.crewRunOpen === true) return refused(409, "update.in_progress", { state: "levelling the crew" });
  if (state.installKind === "packaged") return refused(409, "update.packaged");
  if (state.preflight === null) return refused(503, "update.preflight_unavailable");
  // A rollback is the way out of a broken update, so a red report does not stop it; a config that does
  // not load does, because the runner would stop on the same sentence (ADR 0194).
  const unloaded = state.preflight.checks.find((check) => check.id === CONFIG_CHECK_ID && check.verdict === "red");
  if (unloaded !== undefined) return refused(409, "update.preflight_red", { check: unloaded.id, reason: unloaded.reason });
  const back = state.preflight.rollback;
  if (back === undefined) return refused(409, "update.rollback_unavailable");
  if (req.target !== null && req.target !== back.to) {
    return refused(409, "update.target_mismatch", { asked: req.target, would: back.to });
  }
  return { kind: "start", from: back.from, to: back.to, runId: req.requestId };
}

// ── GO BACK NOW: THE SWITCH BACK TO STABLE (M60 spec 01) ─────────────────────

/** What the back verdict is decided from. `back` is the monitor's case-2 target, or null. */
export interface BackState extends RollbackState {
  /** The version this machine runs, which the run leaves. */
  readonly current: string;
  readonly line: "stable" | "edge" | null;
  readonly back: string | null;
}

/**
 * Whether `POST /api/update/back` starts "Go back now", and if not, exactly why not. It takes the
 * rollback route's body and the rollback route's order, with the one question that differs:
 *
 *  1. **No confirm**, **no request id**: refused, as for a rollback.
 *  2. **The same id again** answers its receipt.
 *  3. **A run is going**, or this lead's crew run is open: the double-tap refusal.
 *  4. **A packaged install** takes its versions from its package manager.
 *  5. **No way back to offer**: the line is not Stable, or no Stable release is below an Edge build
 *     that is ahead of every Stable one. The monitor's `back` is the only target this route takes.
 *  6. **A stale sheet**: the version it named is not the target now.
 *  7. **A red preflight**: the machine cannot download or build the target right now.
 */
export function backVerdict(req: RollbackRequest, state: BackState): RollbackVerdict {
  if (!req.confirm) return refused(400, "update.confirm_required");
  if (req.requestId === null) return refused(400, "update.request_id_required");
  const { run } = state;
  if (run !== null && run.runId === req.requestId) {
    return { kind: "replay", from: run.from, to: run.to, runId: req.requestId };
  }
  if ((run !== null && inFlight(run.state)) || state.lockHeld || heldBy(state) !== null) {
    return refused(409, "update.in_progress", { state: run !== null && inFlight(run.state) ? run.state : (heldBy(state) ?? run?.state ?? "staging") });
  }
  if (state.crewRunOpen === true) return refused(409, "update.in_progress", { state: "levelling the crew" });
  if (state.installKind === "packaged") return refused(409, "update.packaged");
  if (state.line !== "stable" || state.back === null) return refused(409, "update.back_unavailable");
  if (req.target !== null && req.target !== state.back) {
    return refused(409, "update.target_mismatch", { asked: req.target, would: state.back });
  }
  if (state.preflight === null) return refused(503, "update.preflight_unavailable");
  const red = firstRed(state.preflight);
  if (red !== null) return refused(409, "update.preflight_red", { check: red.id, reason: red.reason });
  return { kind: "start", from: state.current, to: state.back, runId: req.requestId };
}

// ── THE RELEASE LINE SWITCH (M60 spec 01) ────────────────────────────────────

/** The body `POST /api/update/line` accepts, after parsing. */
export interface LineRequest {
  readonly line: "stable" | "edge" | null;
  readonly requestId: string | null;
}

/** Parse an untrusted body. `null` when it is not an object — the caller answers 400. */
export function parseLineRequest(body: JsonValue): LineRequest | null {
  const rec = asRecord(body);
  if (rec === null) return null;
  return {
    line: rec.line === "stable" || rec.line === "edge" ? rec.line : null,
    requestId: isRequestId(rec.requestId) ? rec.requestId : null,
  };
}

// ── IS THERE ANYTHING FOR A CREW RUN TO DO? THE ONE RULE ─────────────────────
// The phone decides whether to OFFER "Update crew" / "Retry crew update" and this bridge decides
// whether to ACCEPT the peers-only start that button sends. Two answers to one question is how the
// button stayed up over a crew that was already level, so both sides read ONE rule, written twice
// because the two trees cannot import one another. The twin of each function below is the function
// of the same name in `web/src/lib/crew-level.ts`, and `crew-level-contract.test.ts` runs one list of
// cases through both, so a change to one side alone fails there.

/** The leg states that are a leg having gone wrong. This bridge's own legs only reach the first two;
 *  the other two are what a bridge from before the leg states split sent. Same set as the phone's. */
export const LEG_FAILED: ReadonlySet<string> = new Set(["rolled-back", "unreachable", "stuck", "interrupted"]);

type LevelMember = Pick<CrewUpdateRow, "name" | "version" | "installKind">;
type LevelLeg = { readonly name: string; readonly state: string };

/**
 * Is this member a version BEHIND the lead? Known, strictly lower by semver, and not packaged.
 *
 * Unknown is not behind: "we could not learn its version" is reported on its own row, and a run over
 * it would send the operator to an action that cannot help. Ahead is not behind either: no run can
 * move a member past its lead downwards (`legOf` in `crew/follow.ts` answers `done` for it). A
 * packaged member waits for its package manager, and a turn it receives is refused there (ADR 0035).
 */
export function memberBehind(member: LevelMember, current: string): boolean {
  if (current === "" || member.version === null) return false;
  if (member.installKind === "packaged") return false;
  return compareSemver(levelVersion(member.version), current) < 0;
}

/**
 * The version a member's report is LEVELLED by: a development build by the version it is built on
 * (`1.28.0-dev+b178eb6` → `1.28.0`), anything else as it is. A `-dev` build is that release's code
 * plus later commits, and no run can move it (it never self-levels, `crew/follow.ts`), so it is not
 * behind its own base. A development build of an OLDER base is still behind. Twin of the phone's.
 */
function levelVersion(version: string): string {
  return developmentBase(version) ?? version;
}

/** Can this lead's build hand a member the turn? A development build states no release, so never. */
export function leadLevelsCrew(build: string | undefined): boolean {
  return build === undefined || developmentBase(build) === null;
}

/**
 * Does this leg still count as a member the last run failed? Only a failed leg can, and it stops the
 * moment the census shows that member at or above the lead's version.
 *
 * The legs outlive their run (`UpdateTurns.end` keeps them), so a member that rolled back and then
 * levelled itself on its own follow kept counting until the next run replaced the legs. An UNKNOWN
 * version keeps the leg counting: "we could not learn it" is not "it is level".
 */
export function legStillFailed(leg: LevelLeg, crew: readonly LevelMember[], current: string): boolean {
  if (!LEG_FAILED.has(leg.state)) return false;
  const member = crew.find((candidate) => candidate.name === leg.name);
  // A packaged member is never a reason to start a run, and its leg is no exception (ADR 0035): a
  // packaged member that has gone quiet reads `unreachable` rather than `package-managed` (`legOf`,
  // crew/follow.ts), and no run from here can ever clear that leg. Twin of the phone's rule.
  if (member?.installKind === "packaged") return false;
  if (current === "") return true;
  const version = member?.version ?? null;
  if (version === null) return true;
  return compareSemver(levelVersion(version), current) < 0;
}

/**
 * A member a run from here can never move: package-managed, and a version below this lead's. The
 * twin of nothing on the phone — the phone never offers the button for it, and this names it in the
 * refusal when a stale card, a second tab or a plain POST asks anyway.
 */
function packagedAndBehind(member: LevelMember, current: string): boolean {
  if (current === "" || member.version === null || member.installKind !== "packaged") return false;
  return compareSemver(levelVersion(member.version), current) < 0;
}

/**
 * Is there anything for a retry to do — a member behind this lead's own version, or one the last run
 * failed that has not levelled since? Never on a lead whose build is a development build: it can hand
 * nobody a turn. The twin of `crewNeedsLevelling` on the phone.
 */
export function crewNeedsLevelling(a: {
  readonly crew: readonly LevelMember[];
  readonly legs: readonly LevelLeg[];
  /** The lead's `package.json` version, which members are compared against. */
  readonly current: string;
  /** The build the lead answers the crew with. Absent ⇒ not known, and read as a release. */
  readonly build?: string;
}): boolean {
  if (!leadLevelsCrew(a.build)) return false;
  return (
    a.crew.some((member) => memberBehind(member, a.current)) ||
    a.legs.some((leg) => legStillFailed(leg, a.crew, a.current))
  );
}

function peersNeedLevelling(state: UpdateStartState): boolean {
  return crewNeedsLevelling({ crew: state.crew ?? [], legs: state.peers ?? [], current: state.current, build: state.build });
}

// ── The handoff ──────────────────────────────────────────────────────────────

/**
 * The command that starts an update from the bridge, detached from the bridge.
 *
 * It is `collie update` — the operator's own verb, spawned as the current binary, so the phone's
 * button and the terminal take the identical path through staging and the handoff to the detached
 * runner (M15/04). The bridge adds nothing to that path and knows nothing about it.
 *
 * **What it does add is one hop out of its own cgroup.** `collie update` stages first and hands off
 * second, and the handoff is what restarts this very service — so a staging child left inside the
 * bridge's unit would be killed by the restart it asked for. `systemd-run --user --collect` asks the
 * user manager to run the staging in a transient unit of its own, and it is that UNIT which sits
 * outside this cgroup; the `systemd-run` client stays a member of it until it exits, which is the
 * distinction the handoff inside `collie update` has to honour in turn
 * ([ADR 0037](../.adr/0037-a-staged-update-confirms-its-runner-before-it-exits.md)). `setsid` at
 * least leaves the process group where there is no user manager; a bare spawn is the last resort on
 * a host with neither. That ladder is deliberately the same three tiers as `cli/update-run.ts`'s
 * `launchPlan`, for the same reasons written there — it is restated rather than imported because
 * nothing in `bridge/` may import from `cli/`. The `--setenv=` arguments are NOT restated: both tiers
 * call {@link runnerSetenvArgs} in `bridge/update.ts`, because the copy the handoff lacked was #754.
 *
 * **`detach` is the spawn's own `setsid()`, and it is on for every tier but `systemd-run`** (#213).
 * macOS has neither `systemd-run` nor a `setsid` binary, so the bare tier used to leave the runner in
 * the launchd job's process group; `collie update` then boots that job out to restart it, launchd
 * kills the whole group, and the `bootstrap` that should follow never runs. The systemd-run tier
 * stays attached on purpose: its client must stay a member of this cgroup until the manager answers
 * (ADR 0037), and systemd kills by cgroup, not by process group, so a new session would buy nothing.
 */
export interface UpdateStartPlan {
  readonly command: string[];
  readonly detach: boolean;
  /**
   * Session variables the LAUNCHER must layer over this process's environment for the CLIENT it
   * spawns. The `systemd-run` tier is the only one with a client that talks to the bus, and this is
   * set only when the manager was reachable through the derived session dir rather than the
   * environment this process inherited (`bridge/systemd-user.ts`): without them the client cannot
   * find the bus the probe just reached, and the update dies before a unit exists. `--setenv` is
   * for the UNIT; the client is not a unit.
   */
  readonly env?: Readonly<Record<string, string>>;
}

export function updateStartCommand(a: {
  readonly platform: string;
  readonly binary: string;
  readonly major: boolean;
  readonly stamp: string;
  readonly hasSystemdRun: boolean;
  readonly hasSetsid: boolean;
  /**
   * The run this update belongs to (M16/04), written into `<state dir>/update.json` by the updater.
   * Absent on a run nobody named — which is every `collie update` typed at a terminal.
   */
  readonly runId?: string | null;
  /**
   * Pin the update to ONE release rather than "the highest of my major" — the peer's own follow
   * (M16/04). Absent on the lead's own button, which takes what an update would take.
   */
  readonly toTag?: string | null;
  /**
   * The rehearsal mirror value the bridge runs with (a test seam, `bridge/update.ts`), raw, or null.
   * The systemd-run tier starts `collie update` in a transient unit with a bare environment, so the
   * value is handed over with `--setenv`, valid or not: `collie update` then takes the same mirror,
   * or refuses the same bad value, and never asks GitHub in its place. The other tiers inherit it.
   */
  readonly mirror?: string | null;
  /**
   * The bridge's own environment. The systemd-run tier forwards the runner keys that are set in it,
   * one `--setenv=` each ({@link runnerSetenvArgs}), for the same reason the mirror is forwarded: the transient unit
   * has a bare environment, and without `COLLIE_INSTANCE`, `COLLIE_MUX` and `COLLIE_CONFIG_DIR` the
   * CLI there resolves the DEFAULT instance and updates and restarts the wrong service (seen
   * 2026-10-28: the Update tap on `next` took `collie.service`). The other tiers inherit it.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /**
   * The config folder this bridge uses (`cfg.configDir`), handed to the runner of the systemd-run tier
   * as `HERDR_PLUGIN_CONFIG_DIR` ({@link runnerSetenvArgs}). `_exec-bridge` sets that variable from the
   * folder the CLI resolved, so a bridge's environment holds it under every launcher; it is passed as an
   * input all the same, because the CLI's own hop has no such variable to forward. `null` hands none.
   */
  readonly configDir: string | null;
  /**
   * The session variables the probe derived when only the derived default reached the manager
   * (`bridge/systemd-user.ts`). Carried onto the plan for the launcher to give the `systemd-run`
   * CLIENT — {@link env} above is what the transient UNIT gets, and the client is not a unit.
   */
  readonly envAdd?: Readonly<Record<string, string>> | null;
  /**
   * The phone's rollback (M60 spec 01): `update --rollback --run-id <id>`, which the CLI hands to the
   * same detached runner as a run with `action: "rollback"`. `major` and `toTag` mean nothing to it
   * and are dropped.
   */
  readonly rollback?: boolean;
  /**
   * The way DOWN (M60 spec 01): `--downgrade` beside `--to-tag`, for "Go back now" and for a crew
   * member following its lead's rollback or switch. Never the default, and meaningless without a tag.
   */
  readonly downgrade?: boolean;
  /** `--line <line>`: the line this one run resolves on, the lead's for a crew member (ADR 0110). */
  readonly line?: "stable" | "edge" | null;
}): UpdateStartPlan {
  const verb = a.rollback === true ? ["update", "--rollback"] : a.major ? ["update", "--major"] : ["update"];
  const pinned = a.rollback !== true && a.toTag !== undefined && a.toTag !== null;
  if (pinned) verb.push("--to-tag", a.toTag ?? "");
  if (pinned && a.downgrade === true) verb.push("--downgrade");
  if (a.rollback !== true && a.line !== undefined && a.line !== null) verb.push("--line", a.line);
  if (a.runId !== undefined && a.runId !== null) verb.push("--run-id", a.runId);
  if (a.platform === "linux" && a.hasSystemdRun) {
    const setenv = runnerSetenvArgs({ env: a.env ?? {}, configDir: a.configDir, mirror: a.mirror ?? null });
    const plan: UpdateStartPlan = {
      command: ["systemd-run", "--user", "--collect", "--unit", `collie-api-update-${a.stamp}`, ...setenv, a.binary, ...verb],
      detach: false,
    };
    return a.envAdd === undefined || a.envAdd === null ? plan : { ...plan, env: a.envAdd };
  }
  if (a.hasSetsid) return { command: ["setsid", a.binary, ...verb], detach: true };
  return { command: [a.binary, ...verb], detach: true };
}

/**
 * What one start of the detached updater answered. `refusal` is set when the bridge decided not to
 * start anything at all, and names the code the route answers with in place of `update.start_failed`.
 */
export type UpdateStartResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly refusal?: "update.manager_unreachable" };

/**
 * Whether the bridge must refuse to start the update, before anything is spawned or written.
 *
 * THE `setsid` TIER IS SAFE ONLY OUTSIDE THE BRIDGE'S OWN SERVICE (1.28.1 rehearsal, case d-B). A
 * child keeps its parent's cgroup, so a `setsid collie update` spawned by a bridge that runs as its
 * systemd unit is a member of that unit, and the restart it was spawned for stops it along with the
 * service: on a checkout that updates in place the service was left inactive (dead), with nothing to
 * start it again. Only `systemd-run` puts the runner in a unit of its own. So a SUPERVISED bridge with
 * no reachable manager (`hasSystemdRun` false: no binary, or a probe that failed twice, the second
 * time with the patient limit) starts nothing and says why; the operator's shell is outside the
 * service and can run the same update.
 *
 * An UNSUPERVISED bridge keeps the fallback (`updateStartCommand`'s `setsid` and bare tiers): a host
 * with no user manager at all, a bridge started from a shell, tmux or a Herdr plugin. Its restart
 * does not stop the cgroup the runner is in. `supervised` is `insideOwnUnit` in
 * `bridge/systemd-user.ts`, which only Linux can answer; every other platform reads false.
 */
export function updateLaunchRefusal(a: {
  readonly platform: string;
  readonly hasSystemdRun: boolean;
  readonly supervised: boolean;
}): "update.manager_unreachable" | null {
  if (a.platform !== "linux" || !a.supervised) return null;
  return a.hasSystemdRun ? null : "update.manager_unreachable";
}

/**
 * The options the runner is spawned with. stdin is ignored; stdout and stderr go to the runner log
 * ({@link openRunnerLog}) when it could be opened, and are ignored when it could not. A file
 * descriptor ties nothing to the bridge: the child holds its own copy, and the bridge closes its
 * one the moment the spawn returns.
 */
export interface UpdateRunnerSpawnOptions {
  readonly cwd: string;
  readonly stdin: "ignore";
  readonly stdout: "ignore" | number;
  readonly stderr: "ignore" | number;
  readonly detached: boolean;
  /**
   * Variables to layer over this process's environment for the child. Present only on the
   * `systemd-run` tier when the launcher must carry the derived session dir to the client
   * ({@link UpdateStartPlan.env}); every other tier inherits the process environment unchanged.
   */
  readonly env?: Readonly<Record<string, string>>;
}

/** `<state dir>/update-runner.log`: the detached runner's own two streams, for one launch (#283). */
export const updateRunnerLogPath = (stateDir: string): string => join(stateDir, "update-runner.log");

/** An opened runner log: the descriptor the child writes to, and the bridge's own close of it. */
export interface RunnerLog {
  readonly fd: number;
  close(): void;
}

/**
 * Open the runner log for one launch, or null when it cannot be opened (the launch then goes ahead
 * with both streams ignored, exactly as before this file existed).
 *
 * WHY IT EXISTS (#283). The runner used to start with every stream ignored, so a runner that died
 * before it wrote a run record left nothing at all: a macOS operator pressed Update three times and
 * the only trace was the last line of a staging log. Whatever the runner prints now lands here, and
 * on the `setsid` and bare tiers that is `collie update`'s whole transcript. On the `systemd-run`
 * tier it is only the client's one line; the runner's own output is in that unit's journal.
 *
 * BOUNDED BY RUNS, NOT BY BYTES. Each launch keeps the previous run's file as `update-runner.log.1`
 * and starts this one empty, so the directory holds at most two runs. A byte cap cannot be applied
 * to a descriptor another process writes to; one run of `collie update` prints a transcript, and a
 * staged build's output is the longest of those.
 */
export function openRunnerLog(stateDir: string, header: string): RunnerLog | null {
  const path = updateRunnerLogPath(stateDir);
  try {
    if (existsSync(path)) renameSync(path, `${path}.1`);
    const fd = openSync(path, "w", 0o600);
    try {
      writeSync(fd, `${header}\n`);
    } catch {
      /* a header nobody could write is not a reason to lose the run's own output */
    }
    return {
      fd,
      close: () => {
        try {
          closeSync(fd);
        } catch {
          /* already closed */
        }
      },
    };
  } catch {
    return null;
  }
}

/** `Bun.spawn` in the bridge; a recorder in a test. */
export type UpdateRunnerSpawn = (command: string[], options: UpdateRunnerSpawnOptions) => { unref(): void };

/**
 * Spawn the plan {@link updateStartCommand} chose. **The one place the runner is spawned**: the
 * phone's button and a peer's own follow both reach it through `startDetachedUpdate` in `index.ts`.
 *
 * Never waited on, and never held open: `collie update` stages and then restarts this very process.
 * The record on disk is how the phone follows it from here (M15/04).
 */
export function launchUpdateRunner(
  plan: UpdateStartPlan,
  a: { readonly cwd: string; readonly spawn: UpdateRunnerSpawn; readonly log?: RunnerLog | null },
): { ok: true } | { ok: false; reason: string } {
  const out = a.log?.fd ?? "ignore";
  try {
    const options = {
      cwd: a.cwd,
      stdin: "ignore",
      stdout: out,
      stderr: out,
      detached: plan.detach,
    } satisfies UpdateRunnerSpawnOptions;
    const child = a.spawn(plan.command, plan.env === undefined ? options : { ...options, env: plan.env });
    child.unref();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    // The child has its own copy of the descriptor by now; this process's copy only holds the file
    // open for nothing.
    a.log?.close();
  }
}

/** How often {@link awaitStartedRun} reads the record. */
const STARTED_RUN_POLL_MS = 100;

/**
 * The record of the run a start began (`runId`), once it is on disk, or null when it is not there
 * within `waitMs` (one read at least). The start's 202 names it so the screen follows that run: a heal
 * (the files current, the bridge restarted onto them) writes its record at once and is often done
 * before the screen's first poll (round 6 of the update scope fix, R4).
 */
export async function awaitStartedRun(
  read: () => UpdateRun | null,
  runId: string,
  o: { readonly waitMs: number; readonly sleep: (ms: number) => Promise<void> },
): Promise<UpdateRun | null> {
  const tries = Math.max(1, Math.ceil(o.waitMs / STARTED_RUN_POLL_MS) + 1);
  for (let i = 0; i < tries; i++) {
    const run = read();
    if (run !== null && run.runId === runId) return run;
    if (i + 1 < tries) await o.sleep(STARTED_RUN_POLL_MS);
  }
  return null;
}
