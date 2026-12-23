import { join } from "node:path";

import { HOST, type Host } from "../bridge/host.ts";
import type { JsonValue } from "../bridge/json.ts";
import type { OpsRecord } from "../bridge/crew/ops-store.ts";
import { CrewOpsStore } from "../bridge/crew/ops-store.ts";
import { TrustStore, type TrustedMember, type TrustStoreData } from "../bridge/crew/trust-store.ts";
import { CREW_PROTOCOL_VERSION } from "../bridge/crew/enrollment.ts";
import {
  compareSemver,
  githubCredential,
  readAllTags,
  MIRROR_FETCH,
  mirrorRefusal,
  UPDATE_MIRROR_ENV,
  updateMirror,
} from "../bridge/update.ts";
import { collieVersionBare, manifestVersionFrom } from "../bridge/version.ts";
import { loadContext, type CliContext } from "./context.ts";
import { cmdDoctor, doctorDeps } from "./doctor.ts";
import { isLocal, type Finding } from "./finding.ts";
import {
  binaryLayout,
  classifyInstall,
  PACKAGED_SENTENCE,
  gitArgs,
  type InstallKind,
  originMatches,
  originOf,
  probeInstall,
  updateRepoOf,
  WINDOWS_CHECKOUT_SENTENCE,
} from "./install-kind.ts";
import { packageCommand } from "./package-command.ts";
import { EXIT, type Io } from "./io.ts";
import { type LinkReader, realLinkFs } from "./link.ts";
import { unitElsewhere, unitElsewhereWords } from "./sibling-bridges.ts";
import { agentFileInUse, agentFilePath, collieBinary, scheduledTaskName, unitFilePath, unitName } from "./unit.ts";
import { foreignUnit, supervisionTier } from "./lifecycle.ts";
import { queryTask, TASK_QUERY_PATIENT_MS } from "./task-scheduler.ts";
import {
  type RemoteResult,
  type RemoteRunner,
  runProbe,
  shqPath,
  sshRunner,
} from "./remote.ts";
import { contextExec, realFiles, realNet, resolveRunnableBun, type Exec, type Files, type Net } from "./sys.ts";
import { tagRemote } from "./update-remote.ts";
import {
  majorAction,
  parseApiTags,
  parseRemoteTags,
  planToTag,
  lineChoice,
  type LineChoice,
  planUpdate,
  type ReleaseTag,
  rollbackTarget,
  wantsToTag,
} from "./update.ts";

// `collie update --check` — the read-only preflight (M15/03).
//
// ── IT ANSWERS ONE QUESTION AND CHANGES NOTHING ──────────────────────────────
// "Can an update succeed here right now?" Nothing in this module writes a file, restarts a unit,
// flips `current`, fetches into a checkout or touches config. Every probe is a read, which is what
// makes it safe to poll from the phone (spec 05) and safe to ask before a crew flow acts (spec 06).
// The rule is structural, the same way `cli/doctor.ts` enforces it: the deps below name no
// lifecycle verb, no writer and no mutating store method, so there is nothing here to call.
//
// ── IT RE-USES, IT DOES NOT RE-DERIVE ────────────────────────────────────────
// The target is `cli/update.ts`'s own planner (`planUpdate` over `parseRemoteTags`/`parseApiTags`),
// the install kind is `cli/install-kind.ts`'s, the per-instance diagnosis is `collie doctor`'s
// findings, and a member is reached with `cli/remote.ts`'s probe script over the operator's ssh
// (ADR 0016). A second implementation of a probe is a second thing to drift.
//
// ── EVERY RED NAMES ITS REASON ───────────────────────────────────────────────
// `cli/doctor.ts` argues this twice in its own comments: a warning that fires on a healthy host
// trains the operator to ignore it. So a red here is specific — it names the files, the host, the
// unit or the remote — and anything merely worth knowing (version skew, an unusual install kind, a
// major that is out) is AMBER, which never blocks.

/** The JSON contract's version. Bumped only when a consumer would have to change to read it. */
export const PREFLIGHT_SCHEMA = 1;

export type Verdict = "green" | "amber" | "red";

/**
 * One check's answer. `id` is a **stable identifier** — it is what the PWA card and the crew flow
 * branch on, so it does not move when the prose does — and `remedy` is the one command that clears
 * it, present wherever one exists.
 */
export interface PreflightCheck {
  readonly id: string;
  readonly verdict: Verdict;
  readonly reason: string;
  readonly remedy?: string;
  /**
   * True when {@link PreflightCheck.remedy} names Collie's OWN self-update command.
   *
   * Set where the remedy is produced, and read in exactly one place: a packaged install must not be
   * told to run the command that refuses on it, so that remedy is swapped for the package manager's
   * (or dropped). A boolean rather than a substring test on the prose — the first cut matched
   * `remedy.includes("collie update")`, which silently stops working the day the sentence is
   * reworded, and which cannot distinguish this remedy from "check this machine's network".
   */
  readonly selfUpdateRemedy?: boolean;
}

/** One crew member's answer: how it was reached, and the checks that ran there. */
export interface PreflightMember {
  readonly memberId: string;
  readonly host: string;
  readonly verdict: Verdict;
  readonly checks: readonly PreflightCheck[];
  /**
   * How that member is installed, straight off its own report. Absent ⇒ unknown, which is what a
   * member older than this field answers and what a member we never reached answers.
   *
   * The KIND is the wire fact the crew flow branches on — never a check id, which is prose's
   * neighbour and would make a rename of a check silently un-skip a packaged peer.
   */
  readonly installKind?: InstallKind["kind"];
}

/** The whole document `--json` prints, and the contract specs 05 and 06 read. */
export interface PreflightReport {
  readonly schema: number;
  readonly verdict: Verdict;
  /** How THIS machine is installed. Optional and absent-means-unknown, so the schema does not move. */
  readonly installKind?: InstallKind["kind"];
  readonly checks: readonly PreflightCheck[];
  readonly crew?: readonly PreflightMember[];
  /**
   * The build `collie update --rollback` would go back to, when this install keeps one (M60 spec 01):
   * the version `current` names now and the older one on disk. ABSENT when there is none, which is
   * every in-place checkout, every packaged install, and a first install. The phone offers Roll back
   * from this field, and `POST /api/update/rollback` refuses without it. Additive: the schema stays.
   */
  readonly rollback?: { readonly from: string; readonly to: string };
}

/**
 * Where the preflight reaches the world. Every member is a READ seam, and the set is deliberately
 * smaller than `UpdateDeps`: there is no `restart`, no `link` writer, no `files.write`.
 */
export interface UpdateCheckDeps {
  readonly ctx: CliContext;
  readonly io: Io;
  readonly exec: Exec;
  readonly files: Files;
  /** Reading the published PATH name and the `current` symlink — {@link LinkReader} cannot write. */
  readonly link: LinkReader;
  /** The one anonymous HTTPS GET the binary path makes (the tags endpoint). No test reaches it. */
  readonly net: Net;
  readonly host: Host;
  /**
   * The trust store, narrowed to the ONE method this verb calls. A `TrustStore` is assignable, and
   * nothing wider is — so the read-only contract is a type here rather than a promise in a comment.
   */
  readonly store: { load(): Promise<TrustStoreData | null> };
  /**
   * How the operator reached each member (`crew-ops.json`, ADR 0016), narrowed the same way: read
   * here, never written. A `CrewOpsStore` is assignable.
   */
  readonly ops: { get(memberId: string): Promise<OpsRecord | null> };
  /** The ONE thing that spawns ssh, injected so no test ever does. */
  remote(host: string): RemoteRunner;
  /**
   * `collie doctor`'s findings, behind a seam.
   *
   * A seam rather than a call so a test can state a diagnosis in one line, and so this module never
   * has to know how doctor reaches the world (a trust store, a crew fetch, a beacon sweep).
   */
  doctor(): Promise<readonly Finding[]>;
  /** Whether the lines below may carry colour. False everywhere but a real terminal. */
  readonly colour?: boolean;
}

// ── The floors ───────────────────────────────────────────────────────────────

/**
 * The staged build of spec 02 lays a second copy of the payload down beside the live one, so the
 * floor is "room for another Collie plus its build scratch", not "room for a file".
 */
const DISK_RED_KB = 500 * 1024;
const DISK_AMBER_KB = 1024 * 1024;

/**
 * The oldest Bun this tree's own code is known to run on: the oldest one the whole test suite
 * passes on (1.3.14 fails seven backend test files, and one of them exhausts memory), and since
 * 1.4.4 the first one that rejects certificates issued under the compromised eMudhra intermediates
 * (#568, oven-sh/bun#46300). Below it is AMBER rather than red: a preflight that refuses on a guess
 * is one the operator learns to override.
 */
const MIN_BUN = "1.4.4";

/**
 * Rewrite a remedy that names Collie's own self-update command, and ONLY such a remedy.
 *
 * `upstreamCheck` is also where "check this machine's network", "wait an hour, then re-run this
 * check" and "reinstall from docs/install.md" come from. Those are red verdicts, so clobbering them
 * would make the package sentence the blocking reason the phone displays — an offline host told to
 * run its package manager, which fixes nothing and hides the real fault. So only the remedy that
 * marked ITSELF as the self-update command is touched.
 *
 * The replacement is the package manager's command where the root names one, and NOTHING where it
 * does not. Never prose: a remedy is the one command that clears the check, and a paragraph in that
 * field is a sentence pretending to be a command.
 *
 * The REASON is never touched. "v1.6.0 resolves on github.com/AltanS/collie" is true however the
 * update gets applied, and an operator is better served knowing a release exists.
 */
function packagedRemedy(check: PreflightCheck, root: string): PreflightCheck {
  if (check.selfUpdateRemedy !== true) return check;
  const cmd = packageCommand(root);
  const { remedy: _dropped, selfUpdateRemedy: _flag, ...rest } = check;
  return cmd === null ? rest : { ...rest, remedy: cmd };
}

/** The kinds that rebuild from source, and therefore need Bun. A binary install compiles nothing. */
function buildsFromSource(install: InstallKind): boolean {
  return install.kind === "linked-clone" || install.kind === "detached-checkout";
}

/** The kinds that are a git working tree, and therefore have a tracked-file state to be clean in. */
function isCheckout(install: InstallKind): boolean {
  return install.kind === "linked-clone" || install.kind === "detached-checkout";
}

// ── Verdict algebra ──────────────────────────────────────────────────────────

const RANK = { green: 0, amber: 1, red: 2 } satisfies Record<Verdict, number>;

/** The worst verdict in a set — the summary rule, used for a member and for the whole report. */
export function worst(verdicts: readonly Verdict[]): Verdict {
  let seen: Verdict = "green";
  for (const v of verdicts) if (RANK[v] > RANK[seen]) seen = v;
  return seen;
}

/**
 * A member's verdict AS IT COUNTS TOWARD THE TOP-LEVEL REPORT — distinct from
 * {@link PreflightMember.verdict}, which stays the worst of that member's own checks so the
 * terminal output and the card still show a red `ops-record` line with its remedy.
 *
 * `ops-record` red means "this lead has never been told how to reach that peer" — a fact about the
 * lead's own records, not about whether the LEAD's own update can succeed. Updating the lead needs
 * no route to its peers (`cli/crew-update.ts` already treats an `ops-record` red the same way: it
 * skips that member with its remedy, it does not abort the run). So when a member's ONLY red is
 * `ops-record`, it counts as amber here — a peer needing a route is a fact to show, not a reason to
 * refuse the lead's own update. Any OTHER red (unreachable, no Collie at the path, a red remote
 * preflight) still makes this member count red at the top, same as `cli/crew-update.ts`'s `blocks`.
 */
export function topLevelMemberVerdict(member: PreflightMember): Verdict {
  const reds = member.checks.filter((c) => c.verdict === "red");
  const onlyOpsRecord = reds.length > 0 && reds.every((c) => c.id === "ops-record");
  return onlyOpsRecord ? "amber" : member.verdict;
}

const green = (id: string, reason: string, remedy?: string): PreflightCheck =>
  remedy === undefined ? { id, verdict: "green", reason } : { id, verdict: "green", reason, remedy };
const amber = (id: string, reason: string, remedy?: string, selfUpdateRemedy?: boolean): PreflightCheck =>
  remedy === undefined
    ? { id, verdict: "amber", reason }
    : selfUpdateRemedy === true
      ? { id, verdict: "amber", reason, remedy, selfUpdateRemedy: true }
      : { id, verdict: "amber", reason, remedy };
const red = (id: string, reason: string, remedy?: string): PreflightCheck =>
  remedy === undefined ? { id, verdict: "red", reason } : { id, verdict: "red", reason, remedy };

/**
 * The `PreflightCheck.id` of the packaged install's one line. LOCAL, and deliberately not exported:
 * the crew flow reads {@link PreflightMember.installKind}, the kind itself, never this id. A check
 * id is a label on a sentence; the kind is the fact.
 */
const PACKAGE_CHECK_ID = "package";

/** The doctor rows that say sends do not arrive (cli/send-findings.ts): amber here even as an error. */
const SENDS_CHECK_PREFIX = "sends-";

// ── Instance checks ──────────────────────────────────────────────────────────

/**
 * `doctor` — the existing per-instance diagnostic, consumed rather than re-implemented.
 *
 * Red is a local error doctor stamped `blocksUpdate` (cli/finding.ts): the restart is refused, the
 * new bridge and the rollback both exit at boot, or no version is left to roll back to. Every other
 * error is amber — most are a health report an update neither needs nor worsens, such as a pane
 * whose session cannot be found — and so is a check added later until its line is stamped.
 * Disk, bun, the tree, the tag and the service are their own checks below, not doctor's. Warnings
 * ride along as amber, and `skipped` findings say nothing at all — a check that could not run is
 * not evidence that an update would fail.
 *
 * Crew state reaches the lead's own move at FOUR gates, and the ADR 0050 rule changed only the first
 * two. The two terminal gates still refuse, and this table is the place that says so:
 *
 *   gate                                          reads it                before   after
 *   `doctorCheck`, via doctor's `reach`, `clock`  the card's button       red      amber
 *   `mergedUpdateVerdict`, an `unknown` row       the tap, POST /api/update  blocks  tolerated when absent
 *   `skewCheck`, on the CLI member walk           `collie update --check` red      unchanged
 *   `preflightGate` (`cli/crew-update.ts`)        `collie crew update`    refuses  unchanged
 */
export async function doctorCheck(deps: UpdateCheckDeps): Promise<PreflightCheck> {
  let findings: readonly Finding[];
  try {
    findings = await deps.doctor();
  } catch (err) {
    return amber("doctor", `could not run doctor here (${String(err)})`, "collie doctor");
  }
  // ── ONLY A LOCAL ERROR THAT BLOCKS AN UPDATE IS RED (ADR 0143 rule 11, ADR 0195) ──
  // This check answers one question — can THIS machine take a new version — and a fault on another
  // machine is not an answer to it. `cli/doctor.ts` already builds its findings as two lists and
  // stamps the crew's; this reads that stamp rather than a list of check ids.
  //
  // Nor is every local error an answer to it. Measured 2026-11-27: one Claude pane started on its own
  // config folder reported no session, `agent-sessions` went red, and the phone's Update button stayed
  // off for as long as that pane ran, though the only effect was a hidden History link. The red is
  // the `blocksUpdate` stamp, set at the line that knows the update cannot get past it.
  //
  // Measured 2026-09-20: a laptop went to sleep, `member-reach` went red, and a healthy desktop with
  // the disk, the bun and a clean tree could not take a release for the rest of the day. A crew of
  // one desktop and one laptop had the button disabled most of every day. The crew is built for
  // this: a member levels itself to its lead's release when it comes back (ADR 0016), and
  // CREW_PROTOCOL.md §7.1 makes the skew in between harmless.
  //
  // ADR 0045's floor check is NOT here and is untouched — it is `skewCheck`, its own preflight check
  // on the member walk. A member the update would strand still blocks the confirm.
  //
  // A LOCAL ERROR IS RED ONLY WHEN ITS FINDING CARRIES `blocksUpdate` (cli/finding.ts): the doctor
  // branch that knows the update cannot finish, or would leave it worse, stamps it. Every other local
  // error is amber and named by check id, like a crew error.
  //
  // A `sends-<harness>` row is one such amber error (M71 spec 01, cli/send-findings.ts). It says
  // Collie cannot send to that harness on this machine, and a new version is often the fix: a reader
  // or a profile that does not know the harness's new build. Holding the update back on it would keep
  // the machine on the version that cannot send. It is named by check id, like a crew error.
  const errors = findings.filter((f) => f.status === "error");
  const blocking = errors.filter((f) => isLocal(f) && f.blocksUpdate === true).map((f) => f.check);
  if (blocking.length > 0) {
    return red(
      "doctor",
      `collie doctor reports ${blocking.length} problem${blocking.length === 1 ? "" : "s"}: ${blocking.join(", ")}`,
      "collie doctor — fix the errors this line names, then re-run this check",
    );
  }
  const unstamped = errors.filter((f) => isLocal(f) && f.blocksUpdate !== true);
  const sends = unstamped.filter((f) => f.check.startsWith(SENDS_CHECK_PREFIX)).map((f) => f.check);
  const local = unstamped.filter((f) => !f.check.startsWith(SENDS_CHECK_PREFIX)).map((f) => f.check);
  // ── A CREW ERROR IS AMBER, AND IS REPORTED BY CHECK ID ────────────────────
  // By ID, never by the finding's `detail`. Every check's reason is rendered verbatim on the phone,
  // in the update card's preflight list, and a red one also becomes the card's `blockedReason`. The
  // detail is free prose written for a terminal: `reach` builds `workshop at workshop:8788 — <why>`,
  // so a real host and port would ride this reason into the phone UI, a screenshot and a log. It is
  // No preflight reason is translated, so the choice here is between an untranslated IDENTIFIER and
  // an untranslated SENTENCE — and the card already prints check ids in monospace beside translated
  // text. The id is what the local branch above already reports, its vocabulary is closed, and
  // naming the MACHINES is the update card's job from the roster the phone holds (ADR 0050 point 3).
  //
  // Every crew error is listed. Two at once is an ordinary state — a member that is asleep is both
  // unreachable and, once a rotation passes it, enrolled but inactive — and reporting one would hide
  // the other behind a fault the operator then cannot see.
  const crew = errors.filter((f) => !isLocal(f)).map((f) => f.check);
  const said: string[] = [];
  if (crew.length > 0) said.push(`the crew reports: ${crew.join(", ")}`);
  if (local.length > 0) said.push(`collie doctor reports ${local.join(", ")}, which an update does not depend on`);
  if (sends.length > 0) said.push(`sends do not arrive: ${sends.join(", ")}, and an update may fix them`);
  if (said.length > 0) return amber("doctor", `this machine can still update; ${said.join("; ")}`);
  const warns = findings.filter((f) => f.status === "warn").map((f) => f.check);
  if (warns.length > 0) {
    return amber("doctor", `collie doctor warns about ${warns.join(", ")} — an update still proceeds`);
  }
  return green("doctor", "collie doctor is clean");
}

/** The directory whose free space matters — the install root on a binary install, else the checkout. */
export function diskRoot(ctx: CliContext, install: InstallKind, host: Host = HOST): string {
  return install.kind === "binary" ? binaryLayout(ctx.root, host).installRoot : ctx.root;
}

/**
 * The available 1K blocks `df -Pk <dir>` reports, or null when nothing here could read it. POSIX
 * output is one header line and one row per filesystem; the AVAILABLE column is the fourth field.
 * A row wrapped over two lines (a long device name) is handled by taking the last non-empty line.
 */
export function parseDfAvailableKb(stdout: string): number | null {
  const lines = stdout.split("\n").filter((l) => l.trim() !== "");
  const row = lines[lines.length - 1];
  if (row === undefined || lines.length < 2) return null;
  const fields = row.trim().split(/\s+/);
  const available = fields[fields.length - 3];
  if (available === undefined) return null;
  const kb = Number.parseInt(available, 10);
  return Number.isFinite(kb) ? kb : null;
}

const gib = (kb: number): string => `${(kb / 1024 / 1024).toFixed(1)} GB`;

/** Free space at the install root, against the floor a staged build needs. */
export function diskCheck(deps: UpdateCheckDeps, install: InstallKind): PreflightCheck {
  const dir = diskRoot(deps.ctx, install, deps.host);
  const r = deps.exec.capture("df", ["-Pk", dir]);
  const kb = r.found && r.code === 0 ? parseDfAvailableKb(r.stdout) : null;
  if (kb === null) {
    return amber("disk", `could not read the free space at ${dir} — proceeding blind`);
  }
  if (kb < DISK_RED_KB) {
    return red(
      "disk",
      `${gib(kb)} free at ${dir} — an update needs at least 500 MB to stage the new payload`,
      `free space under ${dir}, then re-run this check`,
    );
  }
  if (kb < DISK_AMBER_KB) {
    return amber("disk", `${gib(kb)} free at ${dir} — under 1 GB, which is tight for a staged build`);
  }
  return green("disk", `${gib(kb)} free at ${dir}`);
}

/**
 * Bun's presence and version — asked ONLY of an install that rebuilds from source.
 *
 * Resolution and the bounded `--version` proof are shared with the updater: a red here must name
 * the same Bun that would refuse before a managed checkout changes. A runnable older Bun remains
 * advisory; this check only proves that the compiler can start.
 */
export function bunCheck(deps: UpdateCheckDeps): PreflightCheck {
  const readiness = resolveRunnableBun(deps.exec, deps.files, deps.ctx.env, deps.ctx.home);
  if (readiness.kind === "missing") {
    return red(
      "bun",
      "bun is not installed, and this install rebuilds from source — the update will not advance the checkout",
      "install Bun from https://bun.sh, then re-run this check",
    );
  }
  if (readiness.kind === "unrunnable") {
    return red(
      "bun",
      `bun at ${readiness.tool.path} is not runnable — \`bun --version\` did not return a readable version`,
      "repair or reinstall Bun, then re-run this check",
    );
  }
  const { bun } = readiness;
  if (compareSemver(bun.version, MIN_BUN) < 0) {
    return amber("bun", `bun ${bun.version} is older than ${MIN_BUN}, the oldest Bun Collie is tested on; the update goes on`);
  }
  if (bun.onPath) return green("bun", `bun ${bun.version}`);
  return green("bun", `bun ${bun.version} at ${bun.path} — off this PATH, and that is the one an update runs`);
}

/**
 * The working tree, in TRACKED FILES ONLY.
 *
 * `--untracked-files=no` is the whole check. An operator who keeps scratch files, a local `.env`,
 * notes or editor droppings beside their checkout must not get a red for it: a preflight that
 * false-positives on a normal working install is one the operator learns to override, which is the
 * failure mode `cli/doctor.ts` already warns about twice. A tracked modification is still a red, and
 * it names the files — the same refusal `cli/crew-update.ts` makes on a member's dirty checkout.
 */
export function treeCheck(deps: UpdateCheckDeps): PreflightCheck {
  const root = deps.ctx.root;
  const r = deps.exec.capture("git", gitArgs(root, ["status", "--porcelain", "--untracked-files=no"]));
  if (!r.found) return amber("tree", "git is not installed here, so the working tree could not be read");
  if (r.code !== 0) return amber("tree", `git could not read the working tree at ${root}`);
  const changed = r.stdout
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter((l) => l !== "");
  if (changed.length === 0) {
    return green("tree", "the checkout has no tracked-file changes (untracked files are ignored)");
  }
  const named = changed.slice(0, 5).join(", ");
  const rest = changed.length > 5 ? `, and ${changed.length - 5} more` : "";
  return red(
    "tree",
    `the checkout has uncommitted changes to tracked files: ${named}${rest}`,
    `\`git stash\` or commit them in ${root}, then re-run this check`,
  );
}

/**
 * Upstream: the fork guard, then the tag list, then the plan.
 *
 * The plan is `cli/update.ts`'s own — this must not re-derive a target, or the preflight and the
 * verb would be able to disagree about what an update is going to take.
 */
export async function upstreamCheck(
  deps: UpdateCheckDeps,
  install: InstallKind,
  toTag: string | null = null,
  choice: LineChoice = lineChoice(deps, []),
): Promise<PreflightCheck> {
  const configured = updateRepoOf(deps.ctx.env);
  const installed = manifestVersionFrom(deps.files.read(join(deps.ctx.root, "herdr-plugin.toml")));

  // The fork guard, copied in spirit from `cli/update.ts`'s `assertOrigin` (which is private there):
  // a checkout whose `origin` is not the configured update source would be force-checked-out onto a
  // stranger's tags, so `update` refuses BEFORE it fetches — and so does this.
  if (isCheckout(install)) {
    const origin = originOf(deps.exec, deps.ctx.root);
    if (!originMatches(origin, configured)) {
      const named =
        origin.kind === "repo"
          ? `github.com/${origin.repo}`
          : origin.kind === "other"
            ? origin.url
            : "unreadable (no `origin` remote, or no git)";
      return red(
        "upstream",
        `this checkout's origin is ${named}, but updates are configured to come from github.com/${configured}`,
        origin.kind === "repo"
          ? `set COLLIE_UPDATE_REPO=${origin.repo} if you run that fork on purpose`
          : 'docs/upgrading.md → "You run a fork"',
      );
    }
  }

  const listed = await listTags(deps, install, configured);
  if (!listed.ok) return red("upstream", listed.reason, listed.remedy);

  // `--to-tag` asks a different question of the same listing: not "what would an update take" but
  // "does THIS release resolve here, and may this install take it". It is what a peer following its
  // lead asks before it spawns anything (M16/04), and it is answered by the same `listTags()`
  // through the same `tagRemote()` — no second listing, no credential, no new mechanism.
  if (toTag !== null) {
    // The SAME line choice the verb will make (M60 spec 01): an Edge tag on an Edge machine, a lower
    // one only with `--downgrade`. A preflight that judged with other rules would green-light a run
    // the verb then refuses.
    const pinned = planToTag({ tags: listed.tags, installed, wanted: toTag, ...choice });
    return pinned.kind === "refused"
      ? red("upstream", pinned.reason, "the release this collie was asked to take is not one it may take")
      : green("upstream", `${pinned.target.tag} resolves on github.com/${configured} — this install may take it`);
  }

  const head = isCheckout(install)
    ? deps.exec.capture("git", gitArgs(deps.ctx.root, ["rev-parse", "HEAD"])).stdout.trim()
    : "";
  const plan = planUpdate({
    tags: listed.tags,
    installed,
    head,
    crossMajor: false,
    line: choice.line,
    rejected: choice.rejected,
  });
  if (plan.kind === "unknown-version") {
    return plan.newest === null
      ? red(
          "upstream",
          `github.com/${configured} publishes no release tags, and this install names no version — there is nothing to take`,
          "reinstall from docs/install.md",
        )
      : amber("upstream", `this install names no readable version — an update would pin it to ${plan.newest.tag}`);
  }
  if (plan.kind === "no-higher-major") return green("upstream", `no release above major ${plan.major} exists yet`);
  if (plan.kind === "no-release") {
    return amber("upstream", `github.com/${configured} publishes no release of major ${plan.major} yet`);
  }
  if (plan.kind === "current") return currentOrMajor(plan.at, plan.higher, deps.ctx.instance);
  const target = `v${plan.target.version}`;
  if (plan.higher !== null) {
    return amber(
      "upstream",
      `${target} is available on major ${plan.target.major}, and Collie ${plan.higher.version} is out — a NEW MAJOR a routine update never takes`,
      `take the release with \`collie update\`; cross the major with \`collie update --major\` (${majorAction(deps.ctx.instance)})`,
      true,
    );
  }
  return green("upstream", `${target} resolves on github.com/${configured} — an update would take it`);
}

/** "Already current" is a green with nothing to do; a major that is out on top of it is amber. */
function currentOrMajor(at: ReleaseTag, higher: ReleaseTag | null, instance: string): PreflightCheck {
  if (higher === null) {
    return green("upstream", `already current — v${at.version} is the newest release of major ${at.major}`);
  }
  return amber(
    "upstream",
    `already current on major ${at.major} (v${at.version}), but Collie ${higher.version} is out — a NEW MAJOR`,
    `read its release notes, then consent with \`collie update --major\` (${majorAction(instance)})`,
    true,
  );
}

type TagListing =
  | { readonly ok: true; readonly tags: readonly ReleaseTag[] }
  | { readonly ok: false; readonly reason: string; readonly remedy: string };

/** How long `git ls-remote` may take before the preflight stops waiting on it. */
const LS_REMOTE_TIMEOUT_MS = 15_000;

/**
 * Why a `git ls-remote` failed, in the only two families a remedy can differ on.
 *
 * `network` is the one the operator fixes by getting the machine online; everything else is the
 * machine being unable to PROVE who it is to that remote, or the remote URL being wrong. Guessing
 * "network" for both is what made a missing SSH agent read as a dead github.com.
 */
export type TagFailure = "network" | "credentials";

const NETWORK_STDERR =
  /could not resolve host|name or service not known|temporary failure in name resolution|timed out|timeout|network is unreachable|no route to host|connection refused|connection reset|unable to access/i;

/** The classifier. Empty stderr is `network`: a remote that says nothing is the silence it names. */
export function classifyTagFailure(stderr: string): TagFailure {
  const line = firstLine(stderr);
  if (line === "") return "network";
  return NETWORK_STDERR.test(line) ? "network" : "credentials";
}

const TAG_REMEDY = {
  network: "check this machine's network and its access to the remote, then re-run this check",
  credentials:
    "the listing is anonymous, so this is the remote URL or its credentials — check `git remote get-url origin`, then re-run this check",
} satisfies Record<TagFailure, string>;

/**
 * The remote's tags, by the route this install's `update` would take them: `git ls-remote` on a
 * checkout, the GitHub tags endpoint on a binary install. Same `ReleaseTag[]` either way, so the
 * planner below never learns which one answered.
 */
async function listTags(deps: UpdateCheckDeps, install: InstallKind, repo: string): Promise<TagListing> {
  if (isCheckout(install)) {
    const remote = tagRemote(deps.exec, deps.ctx.root);
    const ls = deps.exec.capture(
      "git",
      gitArgs(deps.ctx.root, ["ls-remote", "--tags", remote]),
      LS_REMOTE_TIMEOUT_MS,
    );
    if (!ls.found) {
      return { ok: false, reason: "git is not installed here, so the upstream tags cannot be listed", remedy: "install git" };
    }
    if (ls.code !== 0) {
      // git's own first line, verbatim: "Permission denied (publickey)" has to read as itself, and
      // never as a remote that did not answer.
      const said = firstLine(ls.stderr);
      const kind = classifyTagFailure(ls.stderr);
      return {
        ok: false,
        reason:
          said === ""
            ? `could not list the release tags of github.com/${repo} — the remote did not answer`
            : `could not list the release tags of github.com/${repo} — git said: ${said}`,
        remedy: TAG_REMEDY[kind],
      };
    }
    return { ok: true, tags: parseRemoteTags(ls.stdout) };
  }
  // The rehearsal mirror (a loopback-only test seam) is where `update` would ask, so it is asked here.
  const mirror = updateMirror(deps.ctx.env);
  if (!mirror.ok) return { ok: false, reason: mirrorRefusal(mirror.value), remedy: `unset ${UPDATE_MIRROR_ENV}` };
  const credential = githubCredential(deps.ctx.env);
  const via = mirror.base === null ? undefined : MIRROR_FETCH;
  const response = await readAllTags(repo, mirror.base, async (url) => {
    const page = await deps.net.getJson(url, via);
    // SAFETY: `Net.getJson` hands back what `Response.json()` produced, which IS a JsonValue by
    // construction; `parseTagsResponse` checks every field it keeps.
    return page.ok ? { ok: true, value: page.value as JsonValue } : page;
  });
  if (!response.ok) {
    const status = response.failure.status;
    // The token is named by the variable it came from, never by value (#254). A 401 without one is
    // not a credential problem and reads as the generic failure below.
    if (status === 401 && credential !== null) {
      return {
        ok: false,
        reason: `GitHub refused the token in ${credential.source} (HTTP 401)`,
        remedy: `fix ${credential.source}, or unset it`,
      };
    }
    if (status === 403 || status === 429) {
      if (credential === null) {
        return {
          ok: false,
          reason: `github.com rate-limited the release check (HTTP ${status})`,
          remedy: "wait an hour, or set GH_TOKEN to a GitHub token with no scopes, then re-run this check",
        };
      }
      return {
        ok: false,
        reason: `github.com rate-limited the release check (HTTP ${status}), even with the token in ${credential.source}`,
        remedy: "wait an hour, then re-run this check",
      };
    }
    return {
      ok: false,
      reason: `could not reach github.com for the release check (${response.failure.message})`,
      remedy: "check this machine's network",
    };
  }
  return { ok: true, tags: parseApiTags(response.tags) };
}

/**
 * Where this install's update puts the new binary, as `cmdUpdate` picks its path: behind `current` for
 * a release install, a staged checkout and a linked clone (its first update stages), in place otherwise.
 * Null where Collie makes no update: a package manager's folder, or one it cannot name.
 */
function binaryAfterUpdate(ctx: CliContext, install: InstallKind, host: Host): string | null {
  if (install.kind === "packaged" || install.kind === "unknown") return null;
  if (install.kind === "binary" || host.path.basename(host.path.dirname(ctx.root)) === "versions") {
    return collieBinary(binaryLayout(ctx.root, host).currentLink, host);
  }
  return collieBinary(install.kind === "linked-clone" ? host.path.join(ctx.root, "current") : ctx.root, host);
}

/**
 * The service unit an update has to restart afterwards. This is not "is it running" — a stopped
 * unit restarts fine — it is "is there something here for the restart to act on".
 *
 * `published` is the binary this install's update puts in place ({@link binaryAfterUpdate}), or null
 * where Collie makes no update. It is read only against a unit another manager owns (ADR 0211).
 */
export function serviceCheck(deps: UpdateCheckDeps, published: string | null = null): PreflightCheck {
  const tier = supervisionTier(deps.exec, deps.host, deps.ctx.env);
  if (tier === "launchd") {
    // Either label counts (ADR 0196): an agent a later Collie wrote under the other label is retired
    // by the restart, which loads this build's own.
    const plist = agentFileInUse(deps.ctx.home, deps.ctx.instance, (path) => deps.files.exists(path));
    return plist !== null
      ? green("service", `the LaunchAgent at ${plist} is in place — the update can restart it`)
      : red(
          "service",
          `no LaunchAgent at ${agentFilePath(deps.ctx.home, deps.ctx.instance)} — an update would have nothing to restart`,
          "collie start",
        );
  }
  if (tier === "taskscheduler") {
    // Windows. The update restarts the bridge through the task's launcher, so the task is what must
    // be there. This branch was missing, and the systemd one below refused every update from the
    // phone with "no systemd user unit" (M43 spec 08 rehearsal, 2026-10-02).
    const name = scheduledTaskName(deps.ctx.instance);
    const task = queryTask(deps.exec, name, deps.host, TASK_QUERY_PATIENT_MS);
    // Amber, never red: a query that timed out is not a missing task, and a red here would block the
    // phone's Update button on a machine whose task is fine (#762).
    if (task.kind === "unknown") {
      return amber("service", `Collie could not check the Task Scheduler task ${name} in time (${task.why}), and the update can go on`);
    }
    return task.kind === "absent"
      ? red("service", `no Task Scheduler task ${name}, so an update would have nothing to restart`, "collie start")
      : green("service", `the Task Scheduler task ${name} is ${task.task.state}, and the update can restart it`);
  }
  if (tier === "unsupervised") {
    return amber(
      "service",
      "no service manager on this host — the bridge is unsupervised, so restart it by hand after the update",
    );
  }
  const unit = unitName(deps.ctx.instance);
  const file = unitFilePath(deps.ctx.home, deps.ctx.instance);
  const foreign = foreignUnit(deps);
  if (foreign !== null && !deps.files.exists(file)) {
    return red("service", `the systemd user unit at ${file} is a link to a file that is gone, and Collie does not manage it, so an update would have nothing to restart`);
  }
  if (!deps.files.exists(file)) {
    return red(
      "service",
      `no systemd user unit at ${file} — an update would have nothing to restart`,
      "collie start",
    );
  }
  const r = deps.exec.capture("systemctl", ["--user", "is-active", unit]);
  const state = r.found && r.stdout.trim() !== "" ? r.stdout.trim() : "unknown";
  // `active`, `inactive` and `activating` are all states `systemctl restart` acts on. `failed` is
  // too — but a unit that is already failing is worth saying out loud before an update blames
  // itself for it.
  // Asked first: an update restarts nothing here, whatever the state.
  const elsewhere = published === null ? null : unitElsewhere(deps, published);
  if (elsewhere !== null) {
    return amber(
      "service",
      `${unit} is ${state}, and Collie does not manage its unit file, which ${unitElsewhereWords(elsewhere)}. An update puts the new version at ${published} and restarts nothing`,
    );
  }
  if (state === "failed") {
    return amber("service", `${unit} is in the failed state — an update will still try to restart it`);
  }
  if (foreign !== null) {
    return green("service", `${unit} is ${state}. Collie does not manage its unit file, and the update can restart it`);
  }
  return green("service", `${unit} is ${state} — the update can restart it`);
}

/** Every instance check, in the order they print. */
/** The preflight check that refuses a source checkout on Windows. */
export const WINDOWS_CHECKOUT_CHECK_ID = "windows-checkout";

export async function instanceChecks(
  deps: UpdateCheckDeps,
  toTag: string | null = null,
  known: InstallKind | null = null,
  choice: LineChoice = lineChoice(deps, []),
): Promise<PreflightCheck[]> {
  const install = known ?? classifyInstall(probeInstall(deps, deps.ctx.root));
  if (install.kind === "packaged") {
    // A SHORTER LIST, and every omission is a fact rather than a courtesy. No Bun check because
    // nothing here compiles; no tree check because there is no working tree to be dirty; no disk
    // floor because the floor exists for a staged payload and this install stages nothing — free
    // space under a root we never write would be a red that no action could clear. What remains is
    // what still means something: is this Collie healthy, is a release out, and is the service up.
    const cmd = packageCommand(deps.ctx.root);
    return [
      await doctorCheck(deps),
      green(PACKAGE_CHECK_ID, PACKAGED_SENTENCE, cmd ?? undefined),
      packagedRemedy(await upstreamCheck(deps, install, toTag, choice), deps.ctx.root),
      serviceCheck(deps),
    ];
  }
  if (isCheckout(install) && deps.host.platform === "win32") {
    // One red and nothing else: no build, tree or upstream check can make this update possible, and
    // the phone's button prints this check's own sentence.
    return [red(WINDOWS_CHECKOUT_CHECK_ID, WINDOWS_CHECKOUT_SENTENCE, "install the release zip with install.ps1")];
  }
  const checks: PreflightCheck[] = [await doctorCheck(deps), diskCheck(deps, install)];
  if (buildsFromSource(install)) checks.push(bunCheck(deps));
  if (isCheckout(install)) checks.push(treeCheck(deps));
  checks.push(await upstreamCheck(deps, install, toTag, choice));
  checks.push(serviceCheck(deps, binaryAfterUpdate(deps.ctx, install, deps.host)));
  return checks;
}

// ── Crew checks ──────────────────────────────────────────────────────────────

/** The script that asks a member's own Collie for its preflight. Exit 66 = no binary at that path. */
export function remoteCheckScript(root: string): string {
  return [
    "set -u",
    `ROOT=${shqPath(root)}`,
    'if [ ! -x "$ROOT/bin/collie" ]; then exit 66; fi',
    'exec "$ROOT/bin/collie" update --check --json',
    "",
  ].join("\n");
}

/**
 * A schema-1 report inside whatever the remote printed, or null.
 *
 * Null is the "peer predates preflight" signal: a Collie old enough not to know `--check` answers
 * with a usage error, and that is a version fact, not a failure of the machine.
 */
export function parseReport(stdout: string): PreflightReport | null {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let doc: Partial<PreflightReport> | null;
  try {
    // SAFETY: the assertion asserts NOTHING about the document — every field it names is checked
    // below before it is used, and a value that is not an object at all reads every one of them as
    // `undefined` and fails the first check. It exists only to give `JSON.parse`'s `any` a name.
    doc = JSON.parse(stdout.slice(start, end + 1)) as Partial<PreflightReport> | null;
  } catch {
    return null;
  }
  if (doc === null || doc === undefined) return null;
  if (doc.schema !== PREFLIGHT_SCHEMA || !Array.isArray(doc.checks)) return null;
  const verdict = doc.verdict;
  if (verdict !== "green" && verdict !== "amber" && verdict !== "red") return null;
  // The kind is taken only when it is one this build knows. A member running a newer Collie may name
  // a kind that does not exist here; that reads as unknown, which is the same as absent.
  const kind = doc.installKind !== undefined && KNOWN_KINDS.has(doc.installKind) ? doc.installKind : undefined;
  const report: PreflightReport =
    kind === undefined
      ? { schema: PREFLIGHT_SCHEMA, verdict, checks: doc.checks }
      : { schema: PREFLIGHT_SCHEMA, verdict, installKind: kind, checks: doc.checks };
  const members = doc.crew;
  return members === undefined ? report : { ...report, crew: members };
}

/** The kinds this build understands. A member naming anything else reads as unknown, never as a kind. */
const KNOWN_KINDS: ReadonlySet<string> = new Set<InstallKind["kind"]>([
  "linked-clone",
  "detached-checkout",
  "binary",
  "packaged",
  "unknown",
]);

/** ssh never started, or could not connect — the transport family, distinct from a remote failure. */
const transportFailed = (r: RemoteResult): boolean => !r.spawned || r.code === 255;

/**
 * One member's turn: reach it, prove there is a Collie there, then ask it the same question.
 *
 * The route is RESOLVED before this point ({@link memberRoute}), so this function never reads the
 * ops record itself. That is what lets `collie crew update <member> --host/--path/--port` reach a
 * machine whose remembered route is stale: the walk asks the route this run was given, and the
 * remedy this function prints for a missing checkout is therefore one the operator can act on.
 */
async function memberChecks(
  deps: UpdateCheckDeps,
  member: TrustedMember,
  route: ResolvedRoute,
  ourVersion: string,
): Promise<PreflightMember> {
  const id = member.memberId;
  const host = route.sshHost;
  const done = (checks: readonly PreflightCheck[], installKind?: InstallKind["kind"]): PreflightMember =>
    installKind === undefined
      ? { memberId: id, host, verdict: worst(checks.map((c) => c.verdict)), checks }
      : { memberId: id, host, verdict: worst(checks.map((c) => c.verdict)), checks, installKind };
  if (host === "") {
    return done([
      red(
        "ops-record",
        `no ssh record for "${id}" — this machine has never been told how to reach it`,
        `collie crew update ${id} --host <ssh-host> --path <remote-checkout>`,
      ),
    ]);
  }
  const runner = deps.remote(host);
  try {
    const { result, probe } = await runProbe(runner, { path: route.path, port: route.port });
    if (transportFailed(result)) {
      return done([
        red(
          "reachable",
          `ssh could not reach ${host} (${firstLine(result.stderr) || `exit ${result.code}`})`,
          `check \`ssh ${host}\` from this machine, then re-run this check`,
        ),
      ]);
    }
    if (probe === null || result.code !== 0) {
      return done([
        red(
          "reachable",
          `${host} did not answer the probe (${probe === null ? "unreadable answer" : `exit ${result.code}`})`,
          `run \`collie crew update ${id}\` to see the full transcript`,
        ),
      ]);
    }
    const reached = green("reachable", `${host} answered over ssh`);
    if (probe.checkout === "") {
      return done([
        reached,
        red(
          "collie-present",
          `no Collie checkout at ${host}${route.path === null ? "" : ` (${route.path})`}`,
          `collie crew update ${id} --host ${host} --path <remote-checkout>`,
        ),
      ]);
    }
    const present = green("collie-present", `a Collie at ${host}:${probe.checkout}`);
    const skew = skewCheck(probe.version, ourVersion);
    const remote = await remoteChecks(runner, probe.checkout);
    return done([reached, present, skew, ...remote.checks], remote.installKind);
  } finally {
    runner.close();
  }
}

/**
 * The oldest build that speaks the crew protocol version this build speaks (ADR 0045).
 *
 * THIS CONSTANT AND `CREW_PROTOCOL_VERSION` ARE ONE FACT. `CREW_PROTOCOL_VERSION`
 * (`bridge/crew/enrollment.ts`) is the number on the link; this is the release in which that number
 * first shipped. Protocol 2 first shipped in 1.8.0, so the floor is `1.8.0`. Whoever moves the
 * protocol number moves this string in the same commit, and `cli/update-check.test.ts` fails when
 * the two drift apart.
 */
export const PROTOCOL_FLOOR_VERSION = "1.8.0";

/**
 * The lead's own version from which the floor is enforced: the release that dropped the overlap.
 *
 * A member that does not answer has no floor check, because the check needs its version. A guard for
 * that was written and deleted: it compared the lead's own version against this constant, and every
 * binary that contains the guard is newer than it, so it could not fire. It would have come alive at
 * the next protocol bump and then fired for the whole overlap window, not at the crossing. The edge is
 * accepted, and the next protocol bump must decide the silent-member case with two facts in hand: the
 * target version (`upstreamCheck`) and the member's last reported version, which the lead holds in
 * `CrewRegistry` as a lower bound while the member stays enrolled.
 */
const FLOOR_ENFORCED_FROM = "1.9.0";

/** A plain `X.Y.Z` release version, the only shape this check is willing to call old. */
const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * How a member's build version reads against this lead's.
 *
 * CREW_PROTOCOL §7.1: a build-version difference refuses nothing on the wire, so skew inside a
 * protocol version is amber and never red. ADR 0045 carves out the one exception, and it is this
 * one: a member below {@link PROTOCOL_FLOOR_VERSION} under a lead at {@link FLOOR_ENFORCED_FROM} or
 * newer cannot speak the only protocol this lead has left, so the check is red and names the remedy.
 *
 * A version this lead cannot read stays amber. `""`, `unknown`, `1.8.2-rc1` and `1.9.0-dev` are all
 * unreadable for this purpose: an unparsable version is not a known-old one, and a prerelease is a
 * build the operator chose, which the lead has no business refusing on a suffix.
 */
export function skewCheck(theirs: string, ours: string): PreflightCheck {
  if (theirs === "") return amber("version", "that member did not report a version");
  if (theirs === ours) return green("version", `runs ${theirs}, the same build as this lead`);
  if (belowProtocolFloor(theirs, ours)) {
    return red(
      "version",
      `runs ${theirs} while this lead runs ${ours}, and ${PROTOCOL_FLOOR_VERSION} is the oldest build ` +
        `that speaks crew protocol ${CREW_PROTOCOL_VERSION}, which is the only version this lead speaks`,
      `run \`collie update\` on that member's own machine to bring it to ${PROTOCOL_FLOOR_VERSION} or newer, ` +
        `this lead can no longer reach it over the link`,
    );
  }
  return amber("version", `runs ${theirs} while this lead runs ${ours}, skew is tolerated, not a blocker`);
}

/** True when both versions are plain releases, this lead is at 1.9.0 or newer, and the member is old. */
function belowProtocolFloor(theirs: string, ours: string): boolean {
  if (!RELEASE_VERSION.test(theirs) || !RELEASE_VERSION.test(ours)) return false;
  if (compareSemver(ours, FLOOR_ENFORCED_FROM) < 0) return false;
  return compareSemver(theirs, PROTOCOL_FLOOR_VERSION) < 0;
}

/** The member's own instance checks, asked of its own binary and merged in under the same ids. */
async function remoteChecks(
  runner: RemoteRunner,
  root: string,
): Promise<{ checks: readonly PreflightCheck[]; installKind?: InstallKind["kind"] }> {
  const r = await runner.run(remoteCheckScript(root));
  if (transportFailed(r)) {
    return { checks: [red("preflight", `ssh dropped while asking that member for its preflight (exit ${r.code})`)] };
  }
  const report = parseReport(r.stdout);
  if (report === null) {
    return {
      checks: [
        amber(
          "preflight",
          "peer predates preflight — that Collie has no `update --check`, so its own checks could not be read",
          "collie crew update <member> to level it to this lead's build",
        ),
      ],
    };
  }
  return report.installKind === undefined
    ? { checks: report.checks }
    : { checks: report.checks, installKind: report.installKind };
}

const firstLine = (text: string): string => text.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";

/** A route the walk will use: every field decided, nothing left to fall back on. */
interface ResolvedRoute {
  readonly sshHost: string;
  readonly path: string | null;
  readonly port: number;
}

/**
 * One member's route: what THIS run says about it first, what the ops file remembers second.
 *
 * Pure, and the only place the two sources meet. An override field that is absent leaves the
 * remembered value in place, so a caller may correct the host alone and keep the recorded path.
 */
function memberRoute(deps: UpdateCheckDeps, record: OpsRecord | null, over: MemberRoute | undefined): ResolvedRoute {
  return {
    sshHost: over?.sshHost ?? record?.sshHost ?? "",
    path: over?.path ?? record?.path ?? null,
    port: over?.port ?? record?.port ?? deps.ctx.port,
  };
}

/** Every member's answer, or `undefined` when this collie is not a lead with peers. */
export async function crewChecks(
  deps: UpdateCheckDeps,
  overrides: Readonly<Record<string, MemberRoute>> = {},
): Promise<PreflightMember[] | undefined> {
  const data = await deps.store.load();
  if (data === null || data.crew === null || data.lead !== null || data.peers.length === 0) return undefined;
  const ours = collieVersionBare(deps.ctx.root, (p) => deps.files.read(p));
  const members: PreflightMember[] = [];
  for (const member of data.peers) {
    const record = await deps.ops.get(member.memberId);
    members.push(await memberChecks(deps, member, memberRoute(deps, record, overrides[member.memberId]), ours));
  }
  return members;
}

// ── The verb ─────────────────────────────────────────────────────────────────

/**
 * What a run of the preflight is asked to cover.
 *
 * `local` is the phone's answer and only the phone's: the card updates the LEAD alone (ADR 0016 —
 * peers are levelled from a terminal), so a peer can never be a reason to refuse the lead's own
 * update. It also keeps the member walk, which runs over the operator's own SSH, out of a bridge
 * running as a service with no agent to sign with. The terminal's default is unchanged.
 */
export interface PreflightOptions {
  readonly local?: boolean;
  /**
   * Ask the `upstream` check about ONE exact release instead of "what would an update take" (M16/04).
   *
   * A peer following its lead runs the preflight it was going to run anyway and reads this check's
   * verdict as its answer to "does the lead's tag exist upstream, and may I take it" — so the tag
   * resolution and the health gate cost one subprocess between them rather than two.
   */
  readonly toTag?: string | null;
  /** The line, the rejected builds and `--downgrade`, as the verb would read them (M60 spec 01). */
  readonly choice?: LineChoice;
  /**
   * Route corrections for the member walk, keyed by member id.
   *
   * `collie crew update <member> --host/--path/--port` describes a machine the ops file may
   * remember wrongly. Without this the walk would probe the stale route, go red, and print a
   * remedy the operator had ALREADY followed. Absent fields fall back to the record.
   */
  readonly overrides?: Readonly<Record<string, MemberRoute>>;
}

/** One machine's route as a command line gave it. Every field optional: absent means "keep the record". */
export interface MemberRoute {
  readonly sshHost?: string;
  readonly path?: string | null;
  readonly port?: number;
}

/** The whole document, assembled. Pure of output — {@link cmdUpdateCheck} decides how to print it. */
export async function preflight(deps: UpdateCheckDeps, opts: PreflightOptions = {}): Promise<PreflightReport> {
  // Probed ONCE and threaded through: the report names the kind (it is what the crew flow branches
  // on) and the checks are chosen by it, and two probes could answer differently under a package
  // swap mid-run.
  const install = classifyInstall(probeInstall(deps, deps.ctx.root));
  const checks = await instanceChecks(deps, opts.toTag ?? null, install, opts.choice ?? lineChoice(deps, []));
  // Skipped ENTIRELY under `--local`: no trust store read, no ssh, and no `crew` key in the report.
  const crew = opts.local === true ? undefined : await crewChecks(deps, opts.overrides ?? {});
  // A member's contribution to the TOP verdict is `topLevelMemberVerdict`, not its own `.verdict` —
  // see that function's comment: an `ops-record`-only red on a peer must not disable the lead's own
  // update button.
  const verdict = worst([
    ...checks.map((c) => c.verdict),
    ...(crew ?? []).map(topLevelMemberVerdict),
  ]);
  const base: PreflightReport = { schema: PREFLIGHT_SCHEMA, verdict, installKind: install.kind, checks };
  // No network and no build: the version directories on disk ARE the answer (`rollbackTarget`).
  const back = rollbackTarget(deps, deps.ctx.root, install.kind);
  const report = back.kind === "ready" ? { ...base, rollback: { from: back.fromVersion, to: back.toVersion } } : base;
  return crew === undefined ? report : { ...report, crew };
}

const COLOURS = { green: "[32m", amber: "[33m", red: "[31m" } satisfies Record<Verdict, string>;

/** One check, one line — doctor's layout, with the verdict leading and the remedy closing it. */
export function checkLine(c: PreflightCheck, colour: boolean, indent = "  "): string {
  const head = c.verdict === "green" ? "✓" : `${c.verdict}:`;
  const painted = colour ? `${COLOURS[c.verdict]}${head}[0m` : head;
  // 8 = "amber:" + 2, so every reason starts in the same column; the pad is applied to the UNPAINTED
  // head, because an escape sequence has width in a string and none on a screen.
  const pad = " ".repeat(Math.max(1, 8 - head.length));
  const body = `${indent}${painted}${pad}${c.id.padEnd(15)}${c.reason}`;
  return c.remedy === undefined ? body : `${body} → ${c.remedy}`;
}

function render(deps: UpdateCheckDeps, report: PreflightReport): void {
  const colour = deps.colour === true;
  deps.io.out(`collie update --check — ${report.verdict}`);
  deps.io.out("");
  deps.io.out("instance:");
  for (const c of report.checks) deps.io.out(checkLine(c, colour));
  if (report.rollback !== undefined) {
    deps.io.out("");
    deps.io.out(`rollback: ${report.rollback.to} is kept on disk (collie update --rollback)`);
  }
  if (report.crew === undefined) return;
  deps.io.out("");
  deps.io.out("crew:");
  for (const m of report.crew) {
    // The kind closes the row when that member named one. It tells the operator at a glance which
    // machines the phone will move and which a package manager owns — and a member that named none
    // (one older than the field, or one this run never reached) reads exactly as it always did.
    const kind = m.installKind === undefined ? "" : ` · ${m.installKind}`;
    deps.io.out(`  ${m.memberId} (${m.host === "" ? "no ssh record" : m.host}) — ${m.verdict}${kind}`);
    for (const c of m.checks) deps.io.out(checkLine(c, colour, "    "));
  }
}

/**
 * `collie update --check [--local] [--json]` — the read-only preflight.
 *
 * Exit 0 when nothing is red, {@link EXIT.FAIL} otherwise. Amber never moves the exit code: it is
 * "would proceed, but you should know", and a gate that blocked on it would be a gate every caller
 * learns to pass `--force` to.
 */
export async function cmdUpdateCheck(deps: UpdateCheckDeps, args: readonly string[] = []): Promise<number> {
  const report = await preflight(deps, { local: wantsLocal(args), toTag: wantsToTag(args), choice: lineChoice(deps, args) });
  if (args.includes("--json")) {
    // stdout and nothing else: the whole point of `--json` is that spec 05 and spec 06 can read it.
    deps.io.out(JSON.stringify(report, null, 2));
  } else {
    render(deps, report);
  }
  return report.verdict === "red" ? EXIT.FAIL : EXIT.OK;
}

/** The real seams, resolved once per invocation — the mirror of `cli/deps.ts` for this one verb. */
export function updateCheckDeps(io: Io): UpdateCheckDeps {
  const ctx = loadContext(io.err);
  const exec = contextExec(ctx);
  return {
    ctx,
    io,
    exec,
    files: realFiles,
    link: realLinkFs,
    net: realNet(githubCredential(ctx.env)),
    host: HOST,
    store: new TrustStore(ctx.stateDir),
    ops: new CrewOpsStore(ctx.stateDir),
    remote: (host) => sshRunner(host, ctx.env, ctx.home),
    // Doctor, asked through its OWN `--json` contract rather than through a second entry point:
    // this module never edits `cli/doctor.ts`, and the JSON is the shape that file already
    // guarantees. Its output is captured, so nothing doctor prints reaches this verb's stdout.
    doctor: async () => {
      const lines: string[] = [];
      const held: Io = { out: (l) => void lines.push(l), err: () => {} };
      await cmdDoctor(doctorDeps({ ctx, io: held, exec, files: realFiles }), ["--json"]);
      // SAFETY: `cmdDoctor --json` prints `JSON.stringify(findings)` and nothing else — the shape is
      // `cli/doctor.ts`'s own published contract, and the array check below is what rejects anything
      // that is not it.
      const parsed = JSON.parse(lines.join("\n")) as Finding[] | null;
      return Array.isArray(parsed) ? parsed : [];
    },
    colour: process.stdout.isTTY === true,
  };
}

/** `--check` anywhere in `update`'s argv — the dispatcher's predicate (`cli/program.ts`). */
export function wantsCheck(args: readonly string[]): boolean {
  return args.includes("--check");
}

/** `--local`: check this instance only, and skip the crew members. What the phone's card asks for. */
export function wantsLocal(args: readonly string[]): boolean {
  return args.includes("--local");
}
