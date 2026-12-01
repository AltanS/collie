import { describe, expect, test } from "bun:test";
import { X509Certificate } from "node:crypto";
import { join } from "node:path";

import { peerStore } from "../bridge/crew/fixtures.ts";
import { crewRuntimePath, formatMarker, markerFor } from "../bridge/crew/staleness.ts";
import { serializeTrustStore } from "../bridge/crew/trust-store.ts";
import { hostFor } from "../bridge/host.ts";

import {
  BINARY,
  capture,
  STATE,
  context,
  type FakeExec,
  fakeExec,
  type FakeFiles,
  fakeFiles,
  type FakeLinkFs,
  fakeLinkFs,
  HOME,
  posixKey,
  ROOT,
  type Scripted,
  type SeededFiles,
} from "./fakes.ts";
import type { Net } from "./sys.ts";
import { collieBinary } from "./unit.ts";
import { crewTurnStart, parseUpdateRun, STALE_AFTER_MS, UPDATE_RUN_SCHEMA } from "../bridge/update-run.ts";
import {
  boundTail,
  HANDOFF_CONFIRM_MS,
  healthTimeoutMs,
  idleRun,
  launchPlan,
  lockVerdict,
  LOG_TAIL_LINES,
  REDACTED,
  reduce,
  scrubSecrets,
} from "./update-run.ts";
import { EXIT } from "./io.ts";
import { WINDOWS_CHECKOUT_SENTENCE } from "./install-kind.ts";
import { stagingLogPath, tailOf } from "../bridge/staging-log.ts";
import type { JsonObject } from "../bridge/json.ts";
import { latestUpdateInMajor, mirrorValue, parseReleaseManifest } from "../bridge/update.ts";
import { updateStartCommand } from "../bridge/update-action.ts";
import { parseUpdateLine } from "../bridge/update-line.ts";
import {
  type ApplyArgs,
  applyArgv,
  parseApplyArgs,
  checkoutLayout,
  cmdApplyUpdate,
  cmdUpdate,
  isManagedCheckout,
  smoke,
  smokeReason,
  majorVerdict,
  nextMajorRelease,
  lineChoice,
  parseApiTags,
  parseRemoteTags,
  rollbackTarget,
  planToTag,
  stampCheckout,
  wantsDowngrade,
  wantsLine,
  planUpdate,
  platformId,
  pruneVersions,
  refreshRegistry,
  releaseInMajor,
  trainInMajor,
  updateCheckout,
  type UpdateDeps,
  wantsMajor,
  wantsRunId,
  wantsToTag,
  STATUSLINE_LAG_WORD,
} from "./update.ts";
import { STATUSLINE_BEHIND_WORD } from "./hooks.ts";

// The fakes model a POSIX box and every fixture here is spelled that way (`/opt/collie`, `/inst`), but
// the code under test builds its paths with `join`, which hands back `\opt\collie\cli\main.ts` on
// Windows. `fakeFiles` and `fakeLinkFs` already fold every path through `posixKey`; `posixExec` does
// the same for the exec seam, so a recorded call line and a scripted answer's prefix are POSIX
// whichever way the host spells a path. Where a test compares a string the CODE built (a run
// record's recovery command, an operator-facing sentence), it builds the expected value with `join`
// instead, because that string really does carry the host's separators. Off Windows `posixKey`
// returns its input, so nothing here changes what Linux and macOS record.
const posixArg = (s: string): string => (s.includes("\\") ? posixKey(s) : s);

function posixExec(scripted: Scripted = {}): FakeExec {
  const inner = fakeExec(scripted);
  const args = (a: readonly string[]): string[] => a.map(posixArg);
  return {
    ...inner,
    capture: (tool, a, ...rest) => inner.capture(posixArg(tool), args(a), ...rest),
    inherit: (tool, a) => inner.inherit(posixArg(tool), args(a)),
    runIn: (tool, a, cwd, pathPrefix, ...rest) =>
      inner.runIn(posixArg(tool), args(a), posixArg(cwd), pathPrefix === undefined ? undefined : posixArg(pathPrefix), ...rest),
    runLogged: (command, opts) =>
      inner.runLogged(args(command), { ...opts, cwd: posixArg(opts.cwd), logPath: posixArg(opts.logPath) }),
    spawnDetached: (command, opts) => inner.spawnDetached(args(command), { ...opts, logPath: posixArg(opts.logPath) }),
  };
}

// `update` against fakes. The shell suite proves the git grammar against REAL throwaway repos
// (scripts/collie-cli.test.sh) — what is proved here is the branching: one predicate, two strategies,
// the target selection that keeps a routine update inside its major (ADR 0020), and the rule that a
// managed checkout is never re-linked.

const GIT = `git -C ${ROOT}`;
const TAG_REMOTE = "https::https://github.com/AltanS/collie.git";
const DIST = `${ROOT}/web/dist`;

// `git ls-remote --tags` as the remote actually answers: an ANNOTATED tag appears twice, and
// the peeled (`^{}`) line is the one naming a commit. `nightly` is the ref the anchor must drop;
// `v1.1.0-rc.1` is parsed but reachable only by an install that is itself on a major-1 prerelease.
const LS_REMOTE = [
  "a1a1a1a1\trefs/tags/v0.31.1",
  "b2b2b2b2\trefs/tags/v0.32.0",
  "b2peeled\trefs/tags/v0.32.0^{}",
  "cccccccc\trefs/tags/v1.0.0",
  "dddddddd\trefs/tags/v1.1.0-rc.1",
  "eeeeeeee\trefs/tags/nightly",
  "",
].join("\n");
/** The same remote before v1.0.0 was ever tagged. */
const ONLY_0X = "a1a1a1a1\trefs/tags/v0.31.1\nb2peeled\trefs/tags/v0.32.0\n";
/** A remote mid-beta-train: the 1.x line exists only as prereleases. */
const BETA_TRAIN = [
  "a1a1a1a1\trefs/tags/v0.32.0",
  "b9b9b9b9\trefs/tags/v1.0.0-beta.9",
  "c0c0c0c0\trefs/tags/v1.0.0-beta.10",
  "",
].join("\n");
/** The same train once v1.0.0 was cut. */
const TRAIN_DONE = `${BETA_TRAIN}d0d0d0d0\trefs/tags/v1.0.0\n`;

interface Harness {
  deps: UpdateDeps;
  io: ReturnType<typeof capture>;
  exec: FakeExec;
  files: FakeFiles;
  link: FakeLinkFs;
  restarts: number;
}

// The detached updater's three new seams (M15/04), faked once for every harness in this file: a
// clock a test moves by sleeping, a sleep that moves it, and a pid the fake process table does not
// know — so a lock this suite writes always reads as "the updater is gone".
export const FAKE_PID = 4242;
/** The release every checkout fixture in this file updates TO — what its health gate expects back. */
const STAGED_TARGET = "0.32.0";
let NOW = 1_700_000_000_000;
const clock = () => ({
  now: () => NOW,
  sleep: (ms: number) => {
    NOW += ms;
    return Promise.resolve();
  },
  pid: FAKE_PID,
  execPath: BINARY,
});

/** A `Net` that reaches nothing: every case scripts the two GETs it expects. */
const deadNet: Net = {
  getJson: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  download: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  probe: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  tlsCertificate: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
};

/** `git symbolic-ref -q HEAD` answering non-zero is what "detached, i.e. Herdr-managed" means. */
const MANAGED: Scripted["answers"] = [[`${GIT} symbolic-ref -q HEAD`, { code: 1 }]];
/** What `git remote get-url origin` answers on a checkout of Collie itself. Every case needs one:
 *  `update` refuses to fetch a remote that is not the configured update source, so a fixture with no
 *  origin would be refused before it reached the strategy under test. */
const ORIGIN: NonNullable<Scripted["answers"]> = [
  [`${GIT} remote get-url origin`, { stdout: "https://github.com/AltanS/collie.git\n" }],
];
const LINKED: Scripted["answers"] = [[`${GIT} symbolic-ref -q HEAD`, { code: 0, stdout: "refs/heads/main\n" }]];
const SHALLOW: Scripted["answers"] = [
  [`${GIT} rev-parse --is-shallow-repository`, { stdout: "true\n" }],
];
const FULL: Scripted["answers"] = [
  [`${GIT} rev-parse --is-shallow-repository`, { stdout: "false\n" }],
];

function harness(
  over: Partial<
    Scripted & {
      env: Record<string, string | undefined>;
      restart: number;
      /** The version in the checkout's `herdr-plugin.toml` — where the installed MAJOR is read from. */
      installed: string;
      /** What `/api/health` answers the detached runner's gate, in order. */
      health: readonly HealthReply[];
    }
  > = {},
): Harness {
  const io = capture();
  const exec = posixExec({
    ...over,
    answers: [...(over.answers ?? []), ["/fake/bun --version", { stdout: "1.4.4\n" }], ...ORIGIN],
  });
  const seed: SeededFiles = { [`${DIST}/index.html`]: "OLD", [BINARY]: "OLD BINARY" };
  if (over.installed !== undefined) {
    seed[`${ROOT}/herdr-plugin.toml`] = `id = "herdr.collie"\nversion = "${over.installed}"\n`;
  }
  const files = fakeFiles(seed);
  const link = fakeLinkFs();
  const health = healthNet(over.health, STAGED_TARGET);
  const h: Harness = {
    io,
    exec,
    files,
    link,
    restarts: 0,
    deps: {
      ctx: context(over.env ?? {}),
      io,
      exec,
      files,
      link,
      net: { ...deadNet, getJson: (url) => (url.includes("/api/health") ? health() : deadNet.getJson(url)) },
      host: hostFor("linux"),
      arch: "x64",
      restart: () => {
        h.restarts++;
        return Promise.resolve(over.restart ?? EXIT.OK);
      },
      ...clock(),
    },
  };
  return h;
}

/** Only the mutating git calls — `runIn` records its cwd, the predicates use `capture`. */
const gitRuns = (exec: FakeExec): string[] =>
  exec.calls.filter((c) => c.startsWith(`${ROOT}$ git `)).map((c) => c.slice(`${ROOT}$ `.length));

describe("one predicate, both decisions", () => {
  test("no branch means Herdr-managed", () => {
    expect(isManagedCheckout(posixExec({ answers: MANAGED }), ROOT)).toBe(true);
    expect(isManagedCheckout(posixExec({ answers: LINKED }), ROOT)).toBe(false);
    // git missing entirely reads as managed, and `updateCheckout` refuses before it matters.
    expect(isManagedCheckout(posixExec({ absent: ["git"] }), ROOT)).toBe(true);
  });
});

// ── Target selection (ADR 0020) ──────────────────────────────────────────────
// Pure over the remote's tag list, so the whole decision is provable without a remote.

describe("parseRemoteTags", () => {
  test("keeps releases AND prereleases, and prefers the peeled commit of an annotated tag", () => {
    expect(parseRemoteTags(LS_REMOTE)).toEqual([
      { tag: "v0.31.1", version: "0.31.1", major: 0, prerelease: null, commit: "a1a1a1a1" },
      // b2peeled, NOT b2b2b2b2: the peeled line is the one that names a commit.
      { tag: "v0.32.0", version: "0.32.0", major: 0, prerelease: null, commit: "b2peeled" },
      { tag: "v1.0.0", version: "1.0.0", major: 1, prerelease: null, commit: "cccccccc" },
      // Parsed and carried — WHO may take it is `planUpdate`'s question, not the parser's.
      { tag: "v1.1.0-rc.1", version: "1.1.0-rc.1", major: 1, prerelease: "rc.1", commit: "dddddddd" },
    ]);
    // A non-version ref is invisible to the verb, exactly as it is to the banner.
    expect(parseRemoteTags("y\trefs/heads/main\n")).toEqual([]);
    expect(parseRemoteTags("")).toEqual([]);
  });

  test("a malformed prerelease ref is dropped, not guessed at", () => {
    const junk = [
      "1\trefs/tags/v1.0.0-",
      "2\trefs/tags/v1.0.0-beta..1",
      "3\trefs/tags/v1.0.0-beta.1/x",
      "4\trefs/tags/release-v1.0.0-beta.1",
      "",
    ].join("\n");
    expect(parseRemoteTags(junk)).toEqual([]);
  });
});

describe("releaseInMajor / nextMajorRelease", () => {
  const tags = parseRemoteTags(
    ["1\trefs/tags/v0.32.0", "2\trefs/tags/v1.0.0", "3\trefs/tags/v1.2.0", "4\trefs/tags/v3.0.0"].join("\n"),
  );

  test("the routine target is the highest release inside the installed major", () => {
    expect(releaseInMajor(tags, 1)?.tag).toBe("v1.2.0");
    expect(releaseInMajor(tags, 2)).toBeNull();
  });

  test("releaseInMajor is strict; trainInMajor is the fallback that counts prereleases", () => {
    const train = parseRemoteTags(TRAIN_DONE);
    expect(releaseInMajor(train, 1)?.tag).toBe("v1.0.0");
    expect(trainInMajor(train, 1)?.tag).toBe("v1.0.0"); // the release outranks its own betas
    const mid = parseRemoteTags(BETA_TRAIN);
    expect(releaseInMajor(mid, 1)).toBeNull(); // nothing strict in major 1 yet
    expect(trainInMajor(mid, 1)?.tag).toBe("v1.0.0-beta.10"); // …10 above …9, numerically
  });

  test("--major crosses ONE major at a time — the next one that has a release", () => {
    // Two behind, so the highest available (3.0.0) is deliberately not the target: each crossing is
    // the one the operator consented to, with the release notes that apply to it.
    expect(nextMajorRelease(tags, 0)?.tag).toBe("v1.2.0");
    expect(nextMajorRelease(tags, 1)?.tag).toBe("v3.0.0");
    expect(nextMajorRelease(tags, 3)).toBeNull();
  });
});

describe("planUpdate", () => {
  const tags = parseRemoteTags(LS_REMOTE);
  const plan = (installed: string | null, head: string, crossMajor = false) =>
    planUpdate({ tags, installed, head, crossMajor });

  test("a routine update takes the newest release of its own major and names the one above", () => {
    expect(plan("0.31.1", "a1a1a1a1")).toEqual({
      kind: "advance",
      target: { tag: "v0.32.0", version: "0.32.0", major: 0, prerelease: null, commit: "b2peeled" },
      crossesMajor: false,
      higher: { tag: "v1.0.0", version: "1.0.0", major: 1, prerelease: null, commit: "cccccccc" },
    });
  });

  test("already on the newest release of the major → nothing to do, major still announced", () => {
    const done = plan("0.32.0", "b2peeled");
    expect(done.kind).toBe("current");
    expect(done.kind === "current" && done.higher?.version).toBe("1.0.0");
    // Also "current" by version alone, whatever commit the checkout happens to sit on.
    expect(plan("0.32.0", "somewhere-else").kind).toBe("current");
  });

  test("no tag of the installed major at all (a beta before any 1.x tag) → do nothing", () => {
    // The 0.x tags are not a 1.x install's to take, and its own major has nothing tagged yet.
    expect(
      planUpdate({ tags: parseRemoteTags(ONLY_0X), installed: "1.0.0-beta.5", head: "zzz", crossMajor: false }),
    ).toEqual({ kind: "no-release", major: 1, higher: null });
  });

  test("a STABLE install is offered nothing when only newer prereleases exist", () => {
    // THE regression. `v1.1.0-rc.1` sits above `v1.0.0` in the fixture and must stay invisible here.
    const done = plan("1.0.0", "cccccccc");
    expect(done.kind).toBe("current");
    expect(done.kind === "current" && done.at.tag).toBe("v1.0.0");
  });

  test("a PRERELEASE install takes the train only as a FALLBACK", () => {
    const mid = parseRemoteTags(BETA_TRAIN); // no strict 1.x tag exists yet
    // Fallback: offered the next beta…
    const next = planUpdate({ tags: mid, installed: "1.0.0-beta.9", head: "b9b9b9b9", crossMajor: false });
    expect(next.kind === "advance" && next.target.tag).toBe("v1.0.0-beta.10");
    expect(next.kind === "advance" && next.crossesMajor).toBe(false);
    // …already on the newest beta → nothing to take, and it says so as a train, not as a release.
    const at = planUpdate({ tags: mid, installed: "1.0.0-beta.10", head: "c0c0c0c0", crossMajor: false });
    expect(at.kind).toBe("current");
    expect(at.kind === "current" && at.at.prerelease).toBe("beta.10");
    // Supersede: once v1.0.0 exists it wins, and the beta above the install is skipped entirely.
    const out = planUpdate({
      tags: parseRemoteTags(TRAIN_DONE),
      installed: "1.0.0-beta.9",
      head: "b9b9b9b9",
      crossMajor: false,
    });
    expect(out.kind === "advance" && out.target.tag).toBe("v1.0.0");
  });

  test("a beta install's consent ends at the release — a later minor's rc stays invisible", () => {
    // LS_REMOTE holds v1.0.0 AND v1.1.0-rc.1. A 1.0.0-beta.5 install takes the release, not the rc:
    // the consent taken with a beta was to the road TO its release, not to major 1's prereleases
    // forever. From v1.0.0 on it is a stable install, and blind to the rc like any other.
    const out = plan("1.0.0-beta.5", "zzz");
    expect(out.kind === "advance" && out.target.tag).toBe("v1.0.0");
    expect(out.kind === "advance" && out.crossesMajor).toBe(false);
  });

  test("banner and verb resolve the SAME target from the same inputs", () => {
    // The coupling ADR 0020 relies on: the verb can never land where the banner would not have
    // announced. Both read `bridge/update.ts` — one over ref names, one over parsed tags. The three
    // cases the rule turns on are all in here: fallback, supersede, and consent-ended.
    const sets = [
      ["v0.32.0", "v1.0.0-beta.44", "v1.0.0-beta.45", "nightly"], // fallback: no strict 1.x
      ["v1.0.0-beta.45", "v1.0.0"], // supersede: beta.44 skips beta.45
      ["v0.32.0", "v1.0.0", "v1.1.0-rc.1"], // consent-ended: the rc is invisible
    ];
    for (const names of sets) {
      const tagList = parseRemoteTags(names.map((n, i) => `c${i}\trefs/tags/${n}`).join("\n"));
      for (const installed of ["0.32.0", "1.0.0-beta.5", "1.0.0-beta.44", "1.0.0", "1.1.0-rc.1"]) {
        const major = Number(installed.split(".")[0]);
        const verb = planUpdate({ tags: tagList, installed, head: "nowhere", crossMajor: false });
        const banner = latestUpdateInMajor(names, major, installed);
        const target =
          verb.kind === "advance" ? verb.target.version : verb.kind === "current" ? verb.at.version : null;
        expect(target).toBe(banner);
      }
    }
  });

  test("--major targets the next major; without one, it says so and acts on nothing", () => {
    const cross = plan("0.31.1", "a1a1a1a1", true);
    expect(cross.kind === "advance" && cross.target.tag).toBe("v1.0.0");
    expect(cross.kind === "advance" && cross.crossesMajor).toBe(true);
    expect(plan("1.0.0", "cccccccc", true)).toEqual({ kind: "no-higher-major", major: 1 });
  });

  test("an unreadable version falls back to the newest RELEASE, never to origin HEAD", () => {
    const newest = { tag: "v1.0.0", version: "1.0.0", major: 1, prerelease: null, commit: "cccccccc" };
    expect(plan(null, "zzz")).toEqual({ kind: "unknown-version", newest });
    expect(plan("unknown", "zzz")).toEqual({ kind: "unknown-version", newest });
  });

  test("an unreadable version with no releases on the remote has nothing to pin to", () => {
    expect(planUpdate({ tags: [], installed: null, head: "zzz", crossMajor: false })).toEqual({
      kind: "unknown-version",
      newest: null,
    });
  });
});

describe("majorVerdict / wantsMajor", () => {
  test("compares the fetched manifest against the installed one", () => {
    expect(majorVerdict("0.31.1", "1.0.0")).toBe("crosses");
    expect(majorVerdict("0.31.1", "0.32.0")).toBe("same");
    expect(majorVerdict("1.0.0", "0.32.0")).toBe("same"); // going BACK is not a crossing to gate
    expect(majorVerdict("0.31.1", null)).toBe("unknown");
  });

  test("the flag is the consent, wherever it sits in argv", () => {
    expect(wantsMajor(["--major"])).toBe(true);
    expect(wantsMajor([])).toBe(false);
    expect(wantsMajor(["--plain", "--major"])).toBe(true);
  });
});

describe("updateCheckout", () => {
  /** A managed checkout on 0.31.1 with the tag list above upstream. */
  const managed = (over: Scripted["answers"] = [], installed = "0.31.1") =>
    harness({
      installed,
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
        [`${GIT} log -1`, { stdout: "abc1234 the newest release\n" }],
        ...over,
      ],
    });

  /**
   * A linked clone on `branch`, whose upstream manifest names `upstreamVersion`. The manifest is
   * answered AT THE UPSTREAM REF, never at the remote's default tip — that distinction is the whole
   * point of the gate (see below).
   */
  const linked = (branch: string, upstreamVersion: string, installed = "0.31.1") =>
    harness({
      installed,
      answers: [
        ...LINKED,
        [`${GIT} rev-parse --abbrev-ref --symbolic-full-name @{u}`, { stdout: `origin/${branch}\n` }],
        [`${GIT} show origin/${branch}:herdr-plugin.toml`, { stdout: `version = "${upstreamVersion}"\n` }],
        // The remote's DEFAULT branch is a major ahead. Reading the gate off it would refuse a pull
        // that never leaves the major — so nothing may ever consult it.
        [`${GIT} show FETCH_HEAD:herdr-plugin.toml`, { stdout: 'version = "9.0.0"\n' }],
      ],
    });

  test("a linked clone fast-forwards its branch, after reading the manifest it would land on", () => {
    const h = linked("main", "0.32.0");
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    // Plain `fetch origin` (the configured refspec), so the remote-tracking ref the pull uses is the
    // one that advanced — `fetch origin HEAD` would only have moved FETCH_HEAD.
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch origin`, `${GIT} pull --ff-only`]);
    expect(h.io.stdout.join("\n")).toContain("git pull --ff-only");
  });

  test("the gate reads the BRANCH'S OWN upstream, not the remote's default tip", () => {
    // The regression: this repo's own deployment host is a clone on `v1`, and after 1.0 lands on
    // `main` a clone kept on a 0.x maintenance branch would see main's major and refuse a pull that
    // only ever fast-forwards within major 0.
    const h = linked("v0.x", "0.32.0");
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch origin`, `${GIT} pull --ff-only`]);
    expect(h.exec.calls).toContain(`${GIT} show origin/v0.x:herdr-plugin.toml`);
    expect(h.exec.calls.some((c) => c.includes("FETCH_HEAD:herdr-plugin.toml"))).toBe(false);
    expect(h.io.stdout.join("\n")).not.toContain("MAJOR");
  });

  test("a linked clone refuses to be pulled across a major, and pulls NOTHING", () => {
    const h = linked("main", "1.0.0");
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch origin`]); // fetched to look; never pulled
    expect(h.io.stdout.join("\n")).toContain("crosses a MAJOR version");
    expect(h.io.stdout.join("\n")).toContain("(origin/main)");
    expect(h.io.stdout.join("\n")).toContain("update-major --plugin herdr.collie");
  });

  test("the consent command names THIS instance's plugin id, not the host's first Collie", () => {
    // `collie-next` is registered with Herdr as `herdr.collie-next`. Printing the bare id
    // here would send the operator to cross a major on a different service on the same host.
    const h = linked("main", "1.0.0");
    expect(updateCheckout({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-next" } }).code).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("update-major --plugin herdr.collie-next");
  });

  test("--major lets the same clone through, on its branch and with its ff-only pull", () => {
    const h = linked("main", "1.0.0");
    expect(updateCheckout(h.deps, { crossMajor: true }).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch origin`, `${GIT} pull --ff-only`]);
  });

  test("a branch with no upstream is left to git: no gate, and the pull reports its own refusal", () => {
    // Nothing to judge and nothing to take — `git pull --ff-only` fails with "no tracking
    // information", which says more about the checkout than we could. A pull that cannot happen
    // cannot cross a major.
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...LINKED,
        [`${GIT} rev-parse --abbrev-ref --symbolic-full-name @{u}`, { code: 128 }],
        [`${ROOT}$ ${GIT} pull`, { code: 1 }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch origin`, `${GIT} pull --ff-only`]);
    expect(h.exec.calls.some((c) => c.includes("herdr-plugin.toml"))).toBe(false);
  });

  test("a managed checkout detaches onto the newest TAG of its major, shallow and forced", () => {
    const h = managed();
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    // A STORING refspec, not the bare ref: the bare form writes FETCH_HEAD and stores no local tag,
    // after which `vite.config.ts` finds no `refs/tags/v0.32.0` at HEAD and stamps the build `-dev`.
    expect(gitRuns(h.exec)).toEqual([
      `${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v0.32.0:refs/tags/v0.32.0`,
      `${GIT} checkout -q --detach --force FETCH_HEAD`,
    ]);
    expect(h.io.stdout.join("\n")).toContain("detach onto v0.32.0");
    expect(h.io.stdout.join("\n")).toContain("→ now at abc1234 the newest release");
    // The major upstream is named — announced, never taken.
    expect(h.io.stdout.join("\n")).toContain("Collie 1.0.0 is out — a NEW MAJOR");
  });

  test("a managed checkout proves Bun after target selection and before its first mutation", () => {
    const h = managed();
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    const listed = h.exec.calls.indexOf(`${GIT} ls-remote --tags ${TAG_REMOTE}`);
    const proved = h.exec.calls.indexOf("/fake/bun --version");
    const fetched = h.exec.calls.findIndex((call) => call.startsWith(`${ROOT}$ ${GIT} fetch`));
    expect(listed).toBeGreaterThanOrEqual(0);
    expect(proved).toBeGreaterThan(listed);
    expect(fetched).toBeGreaterThan(proved);
  });

  test("a managed checkout with an unrunnable Bun stays put after target selection", () => {
    const h = managed([["/fake/bun --version", { code: 124 }]]);
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("the checkout is unchanged");
    expect(gitRuns(h.exec)).toEqual([]);
  });

  test("a managed checkout already on the newest tag of its major moves nothing", () => {
    const h = harness({
      installed: "0.32.0",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain("already current");
    expect(h.io.stdout.join("\n")).toContain("update-major --plugin herdr.collie");
  });

  test("--major on a managed checkout detaches onto the next major's tag", () => {
    const h = managed([], "0.31.1");
    expect(updateCheckout(h.deps, { crossMajor: true }).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)[0]).toBe(`${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v1.0.0:refs/tags/v1.0.0`);
    expect(h.io.stdout.join("\n")).toContain("crossing to Collie 1.0.0");
  });

  test("--major with nothing above the installed major acts on nothing", () => {
    const h = managed([], "1.0.0");
    expect(updateCheckout(h.deps, { crossMajor: true }).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain("no release above major 1");
  });

  test("a beta checkout takes the RELEASE once it exists, over a newer beta", () => {
    const h = harness({
      installed: "1.0.0-beta.9",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: TRAIN_DONE }],
        [`${GIT} rev-parse HEAD`, { stdout: "b9b9b9b9\n" }],
        ...SHALLOW,
        [`${GIT} log -1`, { stdout: "d0d0d0d the release\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    // v1.0.0, NOT v1.0.0-beta.10: the release supersedes every beta that led to it.
    expect(gitRuns(h.exec)[0]).toBe(`${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v1.0.0:refs/tags/v1.0.0`);
    expect(h.io.stdout.join("\n")).toContain("detach onto v1.0.0");
  });

  test("a beta checkout detaches onto the next beta tag while its release is unpublished", () => {
    const h = harness({
      installed: "1.0.0-beta.9",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: BETA_TRAIN }],
        [`${GIT} rev-parse HEAD`, { stdout: "b9b9b9b9\n" }],
        ...SHALLOW,
        [`${GIT} log -1`, { stdout: "c0c0c0c the next beta\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    // A prerelease tag name reaches `refs/tags/` untouched — it is a ref like any other.
    expect(gitRuns(h.exec)).toEqual([
      `${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v1.0.0-beta.10:refs/tags/v1.0.0-beta.10`,
      `${GIT} checkout -q --detach --force FETCH_HEAD`,
    ]);
    expect(h.io.stdout.join("\n")).toContain("detach onto v1.0.0-beta.10");
  });

  test("a beta checkout already on the newest beta names the train, and moves nothing", () => {
    const h = harness({
      installed: "1.0.0-beta.10",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: BETA_TRAIN }],
        [`${GIT} rev-parse HEAD`, { stdout: "c0c0c0c0\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain(
      "already current — v1.0.0-beta.10 is the newest on the major 1 prerelease train.",
    );
    expect(h.io.stdout.join("\n")).not.toContain("no release of major 1 yet");
  });

  test("a stable checkout is never pulled onto a prerelease", () => {
    // v1.1.0-rc.1 is in LS_REMOTE and above v1.0.0. A 1.0.0 install must not see it.
    const h = harness({
      installed: "1.0.0",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "cccccccc\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain("already current — v1.0.0 is the newest release of major 1.");
  });

  test("a major with no tag of its own yet leaves the checkout alone", () => {
    // A 1.0.0-beta install before ANY v1 tag is cut: the 0.x tags are not its to take.
    const h = harness({
      installed: "1.0.0-beta.5",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: ONLY_0X }],
        [`${GIT} rev-parse HEAD`, { stdout: "zzz\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain("no release of major 1 yet");
  });

  test("an unreadable manifest pins to the newest release tag, never to origin HEAD", () => {
    const h = harness({
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "zzz\n" }],
        ...SHALLOW,
        [`${GIT} log -1`, { stdout: "abc1234 tip\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    expect(gitRuns(h.exec)).toEqual([
      `${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v1.0.0:refs/tags/v1.0.0`,
      `${GIT} checkout -q --detach --force FETCH_HEAD`,
    ]);
    expect(h.io.stdout.join("\n")).toContain("pinning to newest release tag v1.0.0");
  });

  test("an unreadable manifest with no releases upstream refuses rather than guess", () => {
    const h = harness({
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: "" }],
        [`${GIT} rev-parse HEAD`, { stdout: "zzz\n" }],
      ],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stderr.join("\n")).toContain("no release tags on origin");
  });

  test("--depth 1 ONLY when the repo is already shallow", () => {
    // Otherwise an update would truncate the history of a full clone someone happens to have
    // detached — a destruction the operator never asked for and cannot undo.
    const h = harness({ installed: "0.31.1", answers: [
      ...MANAGED,
      [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
      [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
      ...FULL,
    ] });
    expect(updateCheckout(h.deps).code).toBe(EXIT.OK);
    // …and the storing refspec rides along on the full-clone variant too.
    expect(gitRuns(h.exec)[0]).toBe(`${GIT} fetch ${TAG_REMOTE} +refs/tags/v0.32.0:refs/tags/v0.32.0`);
  });

  test("a non-git checkout names the reinstall command and fails", () => {
    const h = harness({ answers: [[`${GIT} rev-parse --show-prefix`, { code: 128 }]] });
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("herdr plugin install AltanS/collie --yes");
    expect(gitRuns(h.exec)).toEqual([]);
  });

  test("an unreachable remote fails before anything moves", () => {
    const h = harness({
      installed: "0.31.1",
      answers: [...MANAGED, [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { code: 128 }]],
    });
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.io.stderr.join("\n")).toContain("could not list the upstream release tags");
  });

  test("a failed fetch stops before the checkout", () => {
    const h = managed([[`${ROOT}$ ${GIT} fetch`, { code: 1 }]]);
    expect(updateCheckout(h.deps).code).toBe(EXIT.FAIL);
    expect(gitRuns(h.exec)).toEqual([`${GIT} fetch --depth 1 ${TAG_REMOTE} +refs/tags/v0.32.0:refs/tags/v0.32.0`]);
  });
});

describe("refreshRegistry", () => {
  test("never re-links a Herdr-managed checkout, and says why", () => {
    // `plugin link` re-registers as source.kind=local, after which Herdr REFUSES `plugin install` —
    // the operator's only other way to refresh (ADR 0006).
    const h = harness({ answers: MANAGED });
    refreshRegistry(h.deps);
    expect(h.io.stdout.join("\n")).toContain("registry left alone");
    expect(h.exec.calls.some((c) => c.includes("plugin link"))).toBe(false);
  });

  test("re-links a linked clone", () => {
    const h = harness({ answers: LINKED });
    refreshRegistry(h.deps);
    expect(h.exec.calls).toContain(`herdr plugin link ${ROOT}`);
    expect(h.io.stdout.join("\n")).toContain("re-linked");
  });

  test("a herdr-core host runs no herdr command at all (M74 spec 04)", () => {
    const named = harness({ answers: LINKED, env: { COLLIE_MUX: "herdr-core" } });
    refreshRegistry(named.deps);
    expect(named.exec.calls.some((c) => c.startsWith("herdr"))).toBe(false);
    expect(named.io.stdout).toEqual([]);

    const core = "/run/user/501/herdr-core/default.sock";
    const picked = harness({ answers: LINKED, env: { XDG_RUNTIME_DIR: "/run/user/501" } });
    picked.files.write(core, "");
    refreshRegistry(picked.deps);
    expect(picked.exec.calls.some((c) => c.startsWith("herdr"))).toBe(false);
  });

  test("a Herdr TUI host whose socket is briefly gone keeps its herdr plugin steps", () => {
    const core = "/run/user/501/herdr-core/default.sock";
    const marker = harness({ answers: LINKED, env: { XDG_RUNTIME_DIR: "/run/user/501" } });
    marker.files.write(core, "");
    marker.files.write(`${marker.deps.ctx.home}/.config/herdr/config.toml`, "");
    refreshRegistry(marker.deps);
    expect(marker.exec.calls).toContain(`herdr plugin link ${ROOT}`);

    // The instance's own COLLIE_MUX (its .env, merged into ctx.env) decides before any marker.
    const pinned = harness({ answers: LINKED, env: { XDG_RUNTIME_DIR: "/run/user/501", COLLIE_MUX: "herdr" } });
    pinned.files.write(core, "");
    refreshRegistry(pinned.deps);
    expect(pinned.exec.calls).toContain(`herdr plugin link ${ROOT}`);
  });

  test("is best-effort: no herdr, or a herdr that refuses, never fails the update", () => {
    const none = harness({ absent: ["herdr"], answers: LINKED });
    refreshRegistry(none.deps);
    expect(none.io.stdout).toEqual([]);

    const down = harness({ answers: [...LINKED, ["herdr plugin link", { code: 1 }]] });
    refreshRegistry(down.deps);
    expect(down.io.stdout.join("\n")).toContain(`run: herdr plugin link "${ROOT}"`);
  });
});

describe("_apply-update", () => {
  test("build → restart → refresh registry → ✓", async () => {
    const h = harness({ answers: [...LINKED, ...SHALLOW] });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${ROOT}$ bash ${ROOT}/scripts/check-version.sh`);
    expect(h.restarts).toBe(1);
    expect(h.io.stdout.join("\n")).toContain("✓ update complete");
  });

  test("a failed build does not restart, and says the running service is unchanged", async () => {
    // The checkout has already advanced: this is the skew shape ADR 0006 exists to prevent, and the
    // only safe answer is to swap nothing and say so.
    const h = harness({ answers: [...LINKED, [`${ROOT}/web$ bun run build --`, { code: 1 }]] });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.restarts).toBe(0);
    expect(h.files.entries.get(`${DIST}/index.html`)?.text).toBe("OLD");
    expect(h.io.stderr.join("\n")).toContain("the checkout advanced but the build failed");
    expect(h.io.stdout.join("\n")).not.toContain("update complete");
  });

  // This path has no health gate of its own (ADR 0006), so the restart's code is the whole verdict:
  // a failed one must not end on `✓ update complete`, and `update` then records no `pass` either.
  test("a failed restart stops before the ✓", async () => {
    const h = harness({ answers: [...LINKED, ...SHALLOW], restart: EXIT.FAIL });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.restarts).toBe(1);
    expect(h.io.stdout.join("\n")).not.toContain("update complete");
  });
});

describe("update", () => {
  test("advances the checkout, then hands the rest to the code it just fetched", async () => {
    // The post-advance half MUST run the new build logic, and the new binary does not exist yet —
    // `build` is what produces it. So the handoff re-execs the fetched SOURCE with Bun. This is the
    // MANAGED shape: a linked clone stages instead (M15/02), and ADR 0006's in-place advancement is
    // what a Herdr-managed checkout keeps.
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`);
    // Nothing of the second half ran in THIS process.
    expect(h.restarts).toBe(0);
    expect(h.exec.calls.some((c) => c.includes("check-version.sh"))).toBe(false);
  });

  test("the handoff re-execs the resolved Bun, even when PATH does not name it", async () => {
    const h = harness({
      installed: "0.31.1",
      absent: ["bun"],
      answers: [
        ["/opt/bun/bin/bun --version", { stdout: "1.4.4\n" }],
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    h.files.entries.set("/opt/bun/bin/bun", { text: "" });
    h.deps.ctx.env.BUN_INSTALL = "/opt/bun";
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain("/opt/bun/bin/bun --version");
    expect(h.exec.calls).toContain(
      `${ROOT}$ PATH=/opt/bun/bin:$PATH /opt/bun/bin/bun ${ROOT}/cli/main.ts _apply-update`,
    );
  });

  test("records the run it just finished, so a restarted lead can find its crew turns", async () => {
    // The bug this pins: the in-place path wrote nothing, so `settleUpdateGate` in bridge/index.ts
    // re-read a file that was not there, `updateTurns.begin` never ran, and no peer was ever handed
    // its turn. The lead updated itself and the crew sat still until the operator retried by hand.
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-99"])).toBe(EXIT.OK);
    const written = h.files.read(`${STATE}/update.json`);
    const run = JSON.parse(written ?? "{}");
    // `done` and a run id are the two things the gate reads; `to` is what the peers level to, and it
    // is the version the tree advanced TO, never the one we booted on — the whole reason the read
    // happens after the advance.
    expect(run.state).toBe("done");
    expect(run.runId).toBe("r-99");
    expect(run.to).toBe(STAGED_TARGET);
    expect(run.from).toBe("0.31.1");

    // THE SEAM, held from both sides. The bug was never the missing file, it was that the bridge
    // found nothing to start turns from. So the record this CLI just wrote goes through the BRIDGE's
    // own parser and the BRIDGE's own predicate, and the pair it hands the turn queue is asserted
    // here. Either side moving alone fails this test, which is what the old arrangement could not do.
    // `at` is the record's own `updatedAt`, which is what ages the run on a restart (M20/01).
    expect(crewTurnStart(parseUpdateRun(written))).toEqual({ runId: "r-99", to: STAGED_TARGET, at: run.updatedAt, down: false });
  });

  test("a run started from a terminal is recorded with no id, never a blank one", async () => {
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const written = h.files.read(`${STATE}/update.json`);
    const run = JSON.parse(written ?? "{}");
    expect(run.state).toBe("done");
    expect(run.runId ?? null).toBeNull();
    // And the gate correctly starts NOTHING from it: a run with no id was nobody's crew confirm.
    expect(crewTurnStart(parseUpdateRun(written))).toBeNull();
  });

  test("a build that fails records nothing — the lead did not move, so no peer may", async () => {
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
        [`${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`, { code: 1 }],
      ],
    });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-99"])).toBe(EXIT.FAIL);
    expect(h.files.read(`${STATE}/update.json`)).toBeNull();
  });

  test("a checkout that would not advance never reaches the rebuild", async () => {
    const h = harness({ answers: [[`${GIT} rev-parse --show-prefix`, { code: 128 }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.exec.calls.some((c) => c.includes("_apply-update"))).toBe(false);
  });

  test("no Bun: the managed checkout stays put, and the failure says exactly that", async () => {
    const h = harness({
      absent: ["bun"],
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("the checkout is unchanged");
    expect(gitRuns(h.exec)).toEqual([]);
  });

  // ── Nothing to take + an intact install ⇒ no build, no restart ────────────
  // The verdict alone is NOT the rule. A half-crossed checkout — advanced onto the new tag by an
  // update whose build then failed — reports "already current" on the very re-run the operator was
  // told to make, so the second half of the rule (is there a whole install on disk?) is what keeps
  // that recovery path repairing.

  /** A managed checkout already on the newest tag of major 0, with 1.0.0 published above it. */
  const noop = () =>
    harness({
      installed: "0.32.0",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }],
      ],
    });
  /** Stamp the built bundle as `version` — what `web/dist/build-info.json` carries after a build. */
  const stamp = (h: Harness, version: string): void =>
    void h.files.entries.set(`${DIST}/build-info.json`, {
      text: JSON.stringify({ version, sha: "ab12cd3" }),
    });
  const built = (h: Harness): boolean => h.exec.calls.some((c) => c.includes("_apply-update"));

  test("nothing to take and the install is intact: no build, no restart, and the verdict stands", async () => {
    const h = noop();
    stamp(h, "0.32.0");
    let told = 0;
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ })).toBe(EXIT.OK);
    expect(told).toBe(1);
    expect(built(h)).toBe(false);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain("already current");
    expect(h.exec.calls.some((call) => call.endsWith("bun --version"))).toBe(false);
    // …and the transcript never claims otherwise.
    expect(h.io.stdout.join("\n")).not.toContain("update complete");
  });

  test("a `-dev` stamp is still the same version — the marker is stripped before comparing", async () => {
    // True of every managed install made before the tag fetch started STORING the tag, and of any
    // linked clone built mid-development. It says "not a tagged release", not "a different version".
    const h = noop();
    stamp(h, "0.32.0-dev");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(false);
  });

  test("nothing to take but no bin/collie: build anyway — this is the half-crossed checkout", async () => {
    const h = noop();
    stamp(h, "0.32.0");
    h.files.entries.delete(BINARY);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
  });

  // On Windows a checkout's update is refused before anything else since M43 spec 08 (it needs bash
  // to build, and its task relaunched the clone's own build after a staged update). These two cases
  // pinned that the intact-install check named `bin/collie.exe` there; the refusal comes first now,
  // whatever is on disk, and builds nothing.
  test("Windows: a checkout is refused before the intact-install check, whichever binary is there", async () => {
    for (const exe of [true, false]) {
      const h = noop();
      h.deps.host = hostFor("win32");
      stamp(h, "0.32.0");
      if (exe) {
        h.files.entries.delete(BINARY);
        h.files.entries.set(`${BINARY}.exe`, { text: "" });
      }
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      expect(built(h)).toBe(false);
      expect(h.restarts).toBe(0);
      expect(h.io.stderr).toEqual([`error: ${WINDOWS_CHECKOUT_SENTENCE}`]);
    }
  });

  test("nothing to take but the bundle is of another version: build anyway", async () => {
    const h = noop();
    stamp(h, "0.31.1");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
  });

  test("nothing to take and nothing built at all: build anyway", async () => {
    const h = noop(); // no build-info.json seeded
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
  });

  test("a checkout that MOVED always builds, however intact the old install looked", async () => {
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    stamp(h, "0.31.1"); // matches the manifest — the install was whole before the checkout advanced
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(true);
  });

  test("a linked clone with nothing to take stages nothing — it is the same no-op", async () => {
    // The staged path asks the same second question the in-place one does: a verdict of "already
    // current" ends the verb only when what is on disk is whole. Nothing is fetched, no worktree is
    // added, and an in-place clone is NOT migrated by an update that has nothing to take.
    const h = harness({
      installed: "0.32.0",
      answers: [
        ...LINKED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "b2peeled\n" }],
      ],
    });
    stamp(h, "0.32.0");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("already current");
    expect(gitRuns(h.exec)).toEqual([]);
    expect(built(h)).toBe(false);
  });
  // ── The major notice closes the transcript (F5) ───────────────────────────

  test("the major notice is REPEATED as the last line, after the status block", async () => {
    // It prints early too, where the decision is made — but ~70 lines of build output follow it and
    // the operator reads the tail. This is the notice the whole 1.0 migration depends on.
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`);
    // Twice: once at the decision, once at the end.
    expect(h.io.stdout.filter((l) => l.includes("update-major --plugin herdr.collie"))).toHaveLength(2);
    expect(h.io.stdout.at(-1)).toContain("Collie 1.0.0 is out — a NEW MAJOR. Take it with:");
  });

  test("no major above: nothing is appended to the transcript", async () => {
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: ONLY_0X }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).not.toContain("NEW MAJOR");
  });

  test("a consented crossing does not advertise the release it just took", async () => {
    const h = harness({
      installed: "0.31.1",
      answers: [
        ...MANAGED,
        [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
        [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
        ...SHALLOW,
      ],
    });
    expect(await cmdUpdate(h.deps, ["--major"])).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("crossing to Collie 1.0.0");
    expect(h.io.stdout.join("\n")).not.toContain("NEW MAJOR");
  });


  // ── One update at a time on this machine ───────────────────────────────────
  // 2026-10-14: two detached updaters for one run built into one tree. The in-place path took no lock
  // and wrote its record only at the very end, so the second runner found nothing to stop it.

  const LOCK = `${STATE}/update.lock`;
  const MANAGED_UPDATE: Scripted["answers"] = [
    ...MANAGED,
    [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
    [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
    ...SHALLOW,
  ];
  const APPLY = `${ROOT}$ PATH=/fake:$PATH /fake/bun ${ROOT}/cli/main.ts _apply-update`;

  test("an in-place run refuses while another updater holds the lock, and fetches nothing", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    h.files.write(LOCK, JSON.stringify({ pid: 999, at: NOW }));
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie update" : null);
    expect(await cmdUpdate(h.deps, ["--to-tag", "v0.32.0", "--run-id", "r-1"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("another update is in flight");
    expect(h.io.stderr.join("\n")).toContain("This update does not start a second one. Wait for it to finish.");
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.exec.calls.some((c) => c.includes("_apply-update"))).toBe(false);
    // The other runner's lock is left exactly as it was.
    expect(JSON.parse(h.files.read(LOCK) ?? "{}").pid).toBe(999);
  });

  test("an in-place run refuses beside a live in-flight record another process wrote", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    const record = reduce(
      reduce(idleRun(NOW), { kind: "begin", from: "0.31.1", to: "0.32.0", pid: 999, runId: "r-1" }, NOW),
      { kind: "stage" },
      NOW,
    );
    h.files.write(`${STATE}/update.json`, `${JSON.stringify(record)}\n`);
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie update" : null);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("another update is in flight");
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.files.read(LOCK)).toBeNull();
  });

  test("a young lock whose updater is gone says when it clears and where to remove it", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    h.files.write(LOCK, JSON.stringify({ pid: 999, at: NOW - 1_000 }));
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const said = h.io.stderr.join("\n");
    expect(said).toMatch(/If that update is gone, the lock clears at \d\d:\d\d, or remove .*update\.lock\./);
    expect(said).not.toContain("Wait for it to finish");
    expect(said.slice(said.indexOf("This update"))).not.toContain("—");
  });

  test("a lock another runner wrote between the check and the take is not ours: refuse, leave it", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    const write = h.files.write.bind(h.files);
    h.files.write = (path, text, mode) => {
      write(path, text, mode);
      // The rival's write lands just after ours and wins. Matched by name, not by `=== LOCK`: on
      // Windows the code joins the path with backslashes.
      if (path.endsWith("update.lock")) write(path, JSON.stringify({ pid: 999, at: NOW }), mode);
    };
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie update" : null);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("This update does not start a second one.");
    expect(gitRuns(h.exec)).toEqual([]);
    expect(JSON.parse(h.files.read(LOCK) ?? "{}").pid).toBe(999);
  });

  test("the run does not remove a lock another pid wrote while it worked", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    const runIn = h.deps.exec.runIn.bind(h.deps.exec);
    h.deps.exec.runIn = (...a) => {
      h.files.write(LOCK, JSON.stringify({ pid: 999, at: NOW }));
      return runIn(...a);
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(JSON.parse(h.files.read(LOCK) ?? "{}").pid).toBe(999);
  });

  test("an in-place run holds the lock while it works and drops it when it succeeds", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    const seen: (number | null)[] = [];
    const runIn = h.deps.exec.runIn.bind(h.deps.exec);
    h.deps.exec.runIn = (...a) => {
      // The child is a separate process; the lock on disk is the PARENT's, and the child does not read it.
      seen.push(JSON.parse(h.files.read(LOCK) ?? "null")?.pid ?? null);
      return runIn(...a);
    };
    expect(await cmdUpdate(h.deps, ["--run-id", "r-1"])).toBe(EXIT.OK);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((pid) => pid === FAKE_PID)).toBe(true);
    expect(h.files.read(LOCK)).toBeNull();
  });

  test("an in-place run drops the lock when the apply child fails", async () => {
    const h = harness({ installed: "0.31.1", answers: [...MANAGED_UPDATE, [APPLY, { code: 1 }]] });
    expect(await cmdUpdate(h.deps, ["--run-id", "r-1"])).toBe(EXIT.FAIL);
    expect(h.exec.calls).toContain(APPLY);
    expect(h.files.read(LOCK)).toBeNull();
  });

  test("an in-place run drops the lock when the checkout will not advance", async () => {
    const h = harness({ answers: [[`${GIT} rev-parse --show-prefix`, { code: 128 }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.files.read(LOCK)).toBeNull();
  });

  test("an in-place no-op drops the lock too", async () => {
    const h = noop();
    stamp(h, "0.32.0");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(built(h)).toBe(false);
    expect(h.files.read(LOCK)).toBeNull();
  });

  test("a lock whose updater is gone and long stale does not block an in-place run", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    h.files.write(LOCK, JSON.stringify({ pid: 999, at: NOW - STALE_AFTER_MS - 1 }));
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.files.read(LOCK)).toBeNull();
  });

  // ── Not from inside its own service (1.28.1 rehearsal, cases d-B, d1, d2) ──────
  // A runner left in the service's cgroup is stopped with the service by the restart it carries out,
  // or, with no manager to ask, starts a second bridge and records `done`. Refused before the fetch.

  const USER_UNITS = "0::/user.slice/user-1000.slice/user@1000.service/app.slice";

  test("an in-place run inside its own unit refuses before the fetch, records why, and drops the lock", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    h.files.write("/proc/self/cgroup", `${USER_UNITS}/collie.service\n`);
    expect(await cmdUpdate(h.deps, ["--run-id", "r-1"])).toBe(EXIT.FAIL);
    expect(gitRuns(h.exec)).toEqual([]);
    expect(h.exec.calls.some((c) => c.includes("_apply-update"))).toBe(false);
    const run = parseUpdateRun(h.files.read(`${STATE}/update.json`));
    // `idle` with the reason and THIS run's id, not the previous run's `done`.
    expect(run?.state).toBe("idle");
    expect(run?.runId).toBe("r-1");
    expect(run?.from).toBe("0.31.1");
    expect(run?.reason).toContain("collie.service");
    expect(h.files.read(LOCK)).toBeNull();
    const said = h.io.stderr.join("\n");
    expect(said).toContain("Nothing was changed. Run `collie update` in a shell on this machine.");
    expect(said).not.toContain("—");
  });

  test("a suffixed instance refuses inside its own unit and nowhere else", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    const core = { ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-core" } };
    h.files.write("/proc/self/cgroup", `${USER_UNITS}/collie-core.service\n`);
    expect(await cmdUpdate(core)).toBe(EXIT.FAIL);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.reason).toContain("collie-core.service");
    expect(gitRuns(h.exec)).toEqual([]);
  });

  test("the detached runner's own transient unit is outside the service: the in-place run goes ahead", async () => {
    const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
    h.files.write("/proc/self/cgroup", `${USER_UNITS}/collie-api-update-1794290019140.service\n`);
    expect(await cmdUpdate(h.deps, ["--run-id", "r-1"])).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(APPLY);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))?.state).toBe("done");
  });

  test("a shell in a session scope or a herdr-core pane updates in place as before", async () => {
    for (const cgroup of ["0::/user.slice/user-1000.slice/session-3.scope", `${USER_UNITS}/hc-hold-fa85289c.service`]) {
      const h = harness({ installed: "0.31.1", answers: MANAGED_UPDATE });
      h.files.write("/proc/self/cgroup", `${cgroup}\n`);
      expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
      expect(h.exec.calls).toContain(APPLY);
    }
  });

});

// ── The fork guard (M14/02 amendment §1) ─────────────────────────────────────
// `update` talks to a hardcoded `origin` and one of its two strategies force-checks-out onto that
// remote's tags. On a fork that discards local work — measured on youngsecurity/collie at
// 0.35.0+ys.2 — so the remote is asserted BEFORE anything is fetched.

describe("the origin assertion", () => {
  const forked: Scripted["answers"] = [
    [`${GIT} remote get-url origin`, { stdout: "git@github.com:youngsecurity/collie.git\n" }],
  ];

  test("a fork's origin is refused before any fetch, and the refusal names the fork docs", async () => {
    const h = harness({ answers: [...forked, ...MANAGED], installed: "1.0.0" });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const said = h.io.stderr.join("\n");
    expect(said).toContain("youngsecurity/collie");
    expect(said).toContain("AltanS/collie");
    expect(said).toContain("COLLIE_UPDATE_REPO=youngsecurity/collie");
    expect(said).toContain("docs/upgrading.md");
    // Nothing was fetched and nothing was checked out — the whole point of asserting first.
    expect(gitRuns(h.exec).join("\n")).not.toContain("fetch");
    expect(gitRuns(h.exec).join("\n")).not.toContain("checkout");
  });

  test("a checkout that cannot say where it came from is refused too", async () => {
    const h = harness({
      answers: [[`${GIT} remote get-url origin`, { code: 2 }], ...MANAGED],
      installed: "1.0.0",
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("unreadable");
    expect(gitRuns(h.exec).join("\n")).not.toContain("fetch");
  });

  test("COLLIE_UPDATE_REPO moves the assertion — one override, banner and updater together", async () => {
    const h = harness({
      answers: [
        ...forked,
        ...MANAGED,
        [`${GIT} ls-remote --tags https::https://github.com/youngsecurity/collie.git`, { stdout: LS_REMOTE }],
      ],
      installed: "1.0.0",
      env: { COLLIE_UPDATE_REPO: "youngsecurity/collie" },
    });
    // A self-consistent fork operator gets a working updater: already current, not a refusal.
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("already current");
  });
});

// ── The binary install path (M14/01 §3) ──────────────────────────────────────

describe("parseApiTags", () => {
  test("produces exactly what parseRemoteTags produces, from the other document", () => {
    expect(
      parseApiTags([
        { name: "v0.32.0", sha: "b2peeled" },
        { name: "nightly", sha: "eeeeeeee" },
        { name: "v1.0.0", sha: "cccccccc" },
        { name: "v1.0.0-", sha: "junk" },
      ]),
    ).toEqual([
      { tag: "v0.32.0", version: "0.32.0", major: 0, prerelease: null, commit: "b2peeled" },
      { tag: "v1.0.0", version: "1.0.0", major: 1, prerelease: null, commit: "cccccccc" },
    ]);
    // The same anchor as the git path and the banner: a tag one would drop, all three drop.
    expect(parseApiTags([{ name: "release-v1.0.0", sha: "x" }])).toEqual([]);
  });
});

describe("platformId", () => {
  test("names the four designed targets and refuses everything else", () => {
    expect(platformId("linux", "x64")).toBe("linux-x64");
    expect(platformId("linux", "arm64")).toBe("linux-arm64");
    expect(platformId("darwin", "arm64")).toBe("macos-arm64");
    expect(platformId("darwin", "x64")).toBe("macos-x64");
    expect(platformId("linux", "riscv64")).toBeNull();
  });

  test("Windows is x64 only: Windows on ARM gets the honest refusal", () => {
    expect(platformId("win32", "x64")).toBe("windows-x64");
    expect(platformId("win32", "arm64")).toBeNull();
    expect(platformId("win32", "ia32")).toBeNull();
  });
});

const INST = "/inst";
const BROOT = `${INST}/versions/1.0.0`;
const NEW = "1.1.0";
const PAYLOAD = `collie-${NEW}-linux-x64`;
const DIGEST = "3f786850e387550fdab836ed7e6dc881de23001b9d9dbb3b9b2b0b0f1a2c3d4e";

/** The `/tags` payload as GitHub actually answers it — the document `parseTagsResponse` reads. */
const apiTags = (...names: string[]) => names.map((name) => ({ name, commit: { sha: `sha-${name}` } }));

const manifestDoc = (over: JsonObject = {}) => ({
  schemaVersion: 1,
  repo: "AltanS/collie",
  tag: `v${NEW}`,
  version: NEW,
  artifacts: [
    {
      name: `${PAYLOAD}.tar.gz`,
      platform: "linux-x64",
      sha256: DIGEST,
      size: 4,
      payloadRoot: PAYLOAD,
    },
  ],
  ...over,
});

interface BinaryOptions {
  tags?: readonly { name: string; commit: { sha: string } }[];
  manifest?: JsonObject | null;
  /** Fail the manifest GET with this instead of answering it. `manifest: null` is the 404 case. */
  manifestFailure?: { status: number | null; message: string };
  /** The digest the download reports — a different one is the corruption case. */
  digest?: string;
  tagsFailure?: { status: number | null; message: string };
  downloadFailure?: { status: number | null; message: string; kind?: "stall" | "slow" };
  restart?: number;
  smoke?: { pre?: boolean; post?: boolean };
  /** The laid candidate's whole answer to `version`, when a case needs more than a wrong word. */
  smokeAnswer?: Partial<import("./sys.ts").ExecResult>;
  /** What `<root>/current/bin/collie version` answers — the post-flip check reads it. */
  currentSays?: string;
  env?: Record<string, string | undefined>;
  /** Versions already on disk beside the running one. */
  others?: readonly string[];
  /** What `current/bin/collie hooks status --check` answers. Default: exit 0, i.e. nothing to say. */
  hooksCheck?: Partial<import("./sys.ts").ExecResult>;
  /** What `current/bin/collie skill status --check` answers. Default: exit 0. */
  skillCheck?: Partial<import("./sys.ts").ExecResult>;
  /** What `/api/health` answers, in order — the detached runner's gate polls it (M15/04). */
  health?: readonly HealthReply[];
  /** Extra scripted answers, appended after the fixture's own — e.g. a failing systemd bus probe. */
  answers?: Scripted["answers"];
  /** What the handoff's synchronous client answers — the user manager accepting, refusing or wedged. */
  logged?: Scripted["logged"];
}

/** One `/api/health` answer for the fake net: down, deposed, or up as some version. */
type HealthReply = { down: true } | { version: string; deposed?: boolean };

/**
 * `/api/health` over the same `Net` seam every other GET goes through, answering `replies` in order
 * and repeating the last one for ever — so a gate that polls sees "down, down, up" without a clock.
 */
function healthNet(replies: readonly HealthReply[] | undefined, fallback: string) {
  const queue = [...(replies ?? [{ version: fallback }])];
  return () => {
    const reply = queue.length > 1 ? queue.shift()! : (queue[0] ?? { version: fallback });
    if ("down" in reply) {
      return Promise.resolve({ ok: false as const, failure: { status: null, message: "connection refused" } });
    }
    return Promise.resolve({
      ok: true as const,
      value: { version: reply.version, deposed: reply.deposed === true },
    });
  };
}

function binaryHarness(over: BinaryOptions = {}): Harness {
  const io = capture();
  const version = (v: string, out = v): [string, Partial<import("./sys.ts").ExecResult>] => [
    `/inst/versions/${v}/bin/collie version`,
    { stdout: `${out}\n` },
  ];
  const answers: NonNullable<Scripted["answers"]> = [
    // Not a git checkout: the whole point of this shape.
    [`git -C ${BROOT} rev-parse --show-prefix`, { code: 1 }],
    [
      `/inst/versions/${NEW}/bin/collie version`,
      over.smokeAnswer ?? { stdout: over.smoke?.pre === false ? "boom\n" : `${NEW}\n` },
    ],
    [
      `${INST}/current/bin/collie version`,
      { stdout: over.smoke?.post === false ? "boom\n" : `${over.currentSays ?? NEW}\n` },
    ],
    version("1.0.0"),
    [`${INST}/current/bin/collie hooks status --check`, over.hooksCheck ?? { code: EXIT.OK }],
    [`${INST}/current/bin/collie skill status --check`, over.skillCheck ?? { code: EXIT.OK }],
  ];
  const seed: SeededFiles = {
    [`${BROOT}/herdr-plugin.toml`]: 'id = "herdr.collie"\nversion = "1.0.0"\n',
    [`${BROOT}/bin/collie`]: "OLD BINARY",
    [`${BROOT}/web/dist/index.html`]: "OLD",
  };
  for (const v of over.others ?? []) seed[`${INST}/versions/${v}/bin/collie`] = "OLDER BINARY";
  const files = fakeFiles(seed);
  const exec = posixExec({
    answers: [...answers, ...(over.answers ?? [])],
    logged: over.logged,
    // The client's own output goes where the runner's would have — the file `--status` points at.
    logSink: (at, text) => files.write(at, (files.read(at) ?? "") + text),
  });
  const link = fakeLinkFs({ [`${INST}/current`]: { kind: "symlink", target: BROOT } });
  const health = healthNet(over.health, NEW);
  const net: Net = {
    probe: () => Promise.resolve({ ok: false, failure: { status: null, message: "no probe in this case" } }),
    tlsCertificate: () => Promise.resolve({ ok: false, failure: { status: null, message: "no probe in this case" } }),
    getJson: (url) => {
      if (url.includes("/api/health")) return health();
      if (url.includes("api.github.com")) {
        return Promise.resolve(
          over.tagsFailure === undefined
            ? { ok: true as const, value: over.tags ?? apiTags("v1.0.0", `v${NEW}`) }
            : { ok: false as const, failure: over.tagsFailure },
        );
      }
      if (over.manifestFailure !== undefined) {
        return Promise.resolve({ ok: false as const, failure: over.manifestFailure });
      }
      const manifest = over.manifest === undefined ? manifestDoc() : over.manifest;
      return Promise.resolve(
        manifest === null
          ? { ok: false as const, failure: { status: 404, message: "HTTP 404" } }
          : { ok: true as const, value: manifest },
      );
    },
    download: (_url, dest) => {
      if (over.downloadFailure !== undefined) {
        return Promise.resolve({ ok: false as const, failure: over.downloadFailure });
      }
      files.write(dest, "tarball bytes");
      // The fake `tar` cannot write, so the unpacked payload is seeded here — after the scratch
      // sweep, which is the only ordering that matters to the code under test.
      const at = `${INST}/.staging/x/${PAYLOAD}`;
      files.write(`${at}/bin/collie`, "NEW BINARY");
      files.write(`${at}/web/dist/index.html`, "NEW");
      files.write(`${at}/herdr-plugin.toml`, `version = "${NEW}"\n`);
      files.write(`${at}/package.json`, `{"version":"${NEW}"}`);
      return Promise.resolve({ ok: true as const, sha256: over.digest ?? DIGEST, size: 4 });
    },
  };
  const h: Harness = {
    io,
    exec,
    files,
    link,
    restarts: 0,
    deps: {
      ctx: context(over.env ?? {}, { root: BROOT }),
      io,
      exec,
      files,
      link,
      net,
      host: hostFor("linux"),
      arch: "x64",
      restart: () => {
        h.restarts++;
        return Promise.resolve(over.restart ?? EXIT.OK);
      },
      ...clock(),
    },
  };
  return h;
}

/**
 * {@link binaryHarness} on a Windows host: the binary is `collie.exe`, and a rename moves the junction
 * the link seam holds, as `rename(2)` moves a link on a real disk (see `legacyClone` below).
 */
function windowsBinaryHarness(over: BinaryOptions = {}): Harness {
  const exe = (at: string, rest: string): string => `${at}/bin/collie.exe ${rest}`;
  const h = binaryHarness({
    ...over,
    answers: [
      [exe(`${INST}/versions/${NEW}`, "version"), { stdout: `${NEW}\n` }],
      [exe(`${INST}/current`, "version"), { stdout: `${over.currentSays ?? "0.9.0"}\n` }],
      [exe(`${INST}/current`, "hooks status --check"), { code: EXIT.OK }],
      ...(over.answers ?? []),
    ],
  });
  h.deps.host = hostFor("win32");
  for (const v of over.others ?? []) h.files.write(`${INST}/versions/${v}/bin/collie.exe`, "OLDER BINARY");
  h.files.write(`${BROOT}/bin/collie.exe`, "OLD BINARY");
  const rename = h.files.rename;
  h.files.rename = (from, to) => {
    rename(from, to);
    const moved = h.link.entries.get(from);
    if (moved === undefined) return;
    h.link.entries.delete(from);
    h.link.entries.set(to, moved);
  };
  return h;
}

/** What `current` names in the link seam, in the POSIX spelling the fixtures use. */
const currentTarget = (h: Harness): string | null => {
  const probe = h.link.entries.get(`${INST}/current`);
  return probe?.kind === "symlink" ? posixKey(probe.target) : null;
};

/**
 * The DETACHED RUNNER, driven directly — `collie update` stages and hands off to exactly this
 * (M15/04), so the flip, the restart, the health gate and the rollback are all proved here rather
 * than through the verb that no longer performs them.
 */
const runner = (h: Harness, a: Omit<ApplyArgs, "handoff">): Promise<number> =>
  cmdApplyUpdate(h.deps, applyArgv({ ...a, handoff: FAKE_PID }));

/** The runner's argv for the binary fixture: 1.0.0 is on disk, 1.1.0 is being made live. */
const BINARY_APPLY: Omit<ApplyArgs, "handoff"> = {
  to: NEW,
  from: "1.0.0",
  version: NEW,
  commit: "",
  kind: "binary",
};

describe("collie update on a binary install", () => {
  test("reads the tag list past its first page: the newest release at position 120 of 130 is still found", async () => {
    // GitHub pages /tags at 100. The repository had 92 tags on 2026-10-03; the next ones must not vanish.
    const order = [
      ...Array.from({ length: 119 }, (_, i) => `v0.${i + 1}.0`),
      `v${NEW}`,
      "v1.2.0-rc.1",
      ...Array.from({ length: 9 }, (_, i) => `v0.${i + 200}.0`),
    ];
    const h = binaryHarness();
    const { getJson } = h.deps.net;
    const asked: string[] = [];
    h.deps.net = {
      ...h.deps.net,
      getJson: (url, opts) => {
        if (!url.includes("/tags?")) return getJson(url, opts);
        asked.push(url);
        const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
        return Promise.resolve({ ok: true as const, value: apiTags(...order.slice((page - 1) * 100, page * 100)) });
      },
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(asked).toEqual([
      "https://api.github.com/repos/AltanS/collie/tags?per_page=100",
      "https://api.github.com/repos/AltanS/collie/tags?per_page=100&page=2",
    ]);
    // The stable one, as before: the newer rc is still a prerelease and is not taken.
    expect(h.files.ops).toContain(`mv ${INST}/.staging/x/${PAYLOAD} ${INST}/versions/${NEW}`);
  });

  test("lays the version down, then hands the swap to the detached updater with systemd-run", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    // The payload landed as ONE rename into versions/<version>…
    expect(h.files.ops).toContain(`mv ${INST}/.staging/x/${PAYLOAD} ${INST}/versions/${NEW}`);
    // …and then this process stopped. No flip, no restart: the restart would kill the bridge that
    // asked for the update, and a killed updater cannot roll anything back.
    expect(h.link.ops).toEqual([]);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain("Watch it with: collie update --status");
    // Nothing was compiled and nothing re-exec'd: no `bun` anywhere on this path.
    expect(h.exec.calls.join("\n")).not.toContain("bun ");
    // The state file says `staging`, so a bridge that comes up now reports a run in flight.
    expect(JSON.parse(h.files.read(`${STATE}/update.json`) ?? "{}").state).toBe("staging");
    expect(h.exec.ran[0]?.command[0]).toBe("systemd-run");
  });

  test("a rehearsal mirror on loopback answers every release request, and the update says so", async () => {
    const h = binaryHarness({ others: ["0.9.0"], env: { COLLIE_UPDATE_MIRROR: "http://127.0.0.1:8899/", GH_TOKEN: "t" } });
    const asked: string[] = [];
    const { getJson, download } = h.deps.net;
    h.deps.net = {
      ...h.deps.net,
      getJson: (url) => {
        asked.push(url);
        return url.includes("/repos/")
          ? Promise.resolve({ ok: true as const, value: apiTags("v1.0.0", `v${NEW}`) })
          : getJson(url);
      },
      download: (url, dest) => {
        asked.push(url);
        return download(url, dest);
      },
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const base = "http://127.0.0.1:8899";
    expect(asked).toEqual([
      `${base}/repos/AltanS/collie/tags?per_page=100`,
      `${base}/AltanS/collie/releases/download/v${NEW}/collie-${NEW}.manifest.json`,
      `${base}/AltanS/collie/releases/download/v${NEW}/${PAYLOAD}.tar.gz`,
    ]);
    expect(h.io.stderr.join("\n")).toContain(`WARNING: COLLIE_UPDATE_MIRROR is set. This is a test seam: releases come from ${base}`);
  });

  test("every request to the mirror refuses a redirect; with no mirror the requests are the ones they were", async () => {
    const record = (h: Harness) => {
      const seen: { url: string; opts: unknown }[] = [];
      const { getJson, download } = h.deps.net;
      h.deps.net = {
        ...h.deps.net,
        getJson: (url, opts) => {
          seen.push({ url, opts });
          return url.includes("/repos/") && !url.includes("api.github.com")
            ? Promise.resolve({ ok: true as const, value: apiTags("v1.0.0", `v${NEW}`) })
            : getJson(url, opts);
        },
        download: (url, dest, opts) => {
          seen.push({ url, opts });
          return download(url, dest, opts);
        },
      };
      return seen;
    };
    const mirrored = binaryHarness({ others: ["0.9.0"], env: { COLLIE_UPDATE_MIRROR: "http://127.0.0.1:8899" } });
    const viaMirror = record(mirrored);
    expect(await cmdUpdate(mirrored.deps)).toBe(EXIT.OK);
    expect(viaMirror.map((r) => r.opts)).toEqual([{ redirect: "error" }, { redirect: "error" }, { redirect: "error" }]);

    // Unset: the same three URLs as always, and no options at all, so `fetch` gets what it always got.
    const plain = binaryHarness({ others: ["0.9.0"] });
    const viaGithub = record(plain);
    expect(await cmdUpdate(plain.deps)).toBe(EXIT.OK);
    expect(viaGithub).toEqual([
      { url: "https://api.github.com/repos/AltanS/collie/tags?per_page=100", opts: undefined },
      { url: `https://github.com/AltanS/collie/releases/download/v${NEW}/collie-${NEW}.manifest.json`, opts: undefined },
      { url: `https://github.com/AltanS/collie/releases/download/v${NEW}/${PAYLOAD}.tar.gz`, opts: undefined },
    ]);
  });

  test("the checksum is checked on the mirror path too: a mismatch lays nothing down", async () => {
    const h = binaryHarness({ env: { COLLIE_UPDATE_MIRROR: "http://127.0.0.1:8899" }, digest: "9c1a04".padEnd(64, "0") });
    const { getJson } = h.deps.net;
    h.deps.net = {
      ...h.deps.net,
      getJson: (url, opts) =>
        url.includes("/repos/") ? Promise.resolve({ ok: true as const, value: apiTags("v1.0.0", `v${NEW}`) }) : getJson(url, opts),
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain(`checksum mismatch for ${PAYLOAD}.tar.gz`);
    expect(h.files.ops.some((op) => op.includes(`${INST}/versions/${NEW}`))).toBe(false);
    expect(h.link.ops).toEqual([]);
  });

  test("a mirror that is not this machine's loopback stops the update before any request", async () => {
    for (const value of [
      "http://10.0.0.5:8899",
      "https://127.0.0.1:8899",
      "file:///C:/mirror",
      "http://127.0.0.1.example.com",
      "http://localhost@example.com",
      "http://[::1]:8899",
    ]) {
      const h = binaryHarness({ env: { COLLIE_UPDATE_MIRROR: value } });
      const asked: string[] = [];
      const { getJson } = h.deps.net;
      h.deps.net = {
        ...h.deps.net,
        getJson: (url) => {
          asked.push(url);
          return getJson(url);
        },
      };
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      expect(asked).toEqual([]);
      expect(h.io.stderr.join("\n")).toContain(`COLLIE_UPDATE_MIRROR='${value}' is not an http://127.0.0.1 or http://localhost URL`);
      expect(h.link.ops).toEqual([]);
    }
  });

  test("a systemd-run binary with no reachable user bus falls back to setsid, not a doomed handoff", async () => {
    // The exact shape a container ships: the systemd package is on disk (`which systemd-run`
    // finds it) but no user manager or session bus is running (`systemctl --user
    // show-environment` fails) — the failure `handOff` used to miss, wedging every update behind
    // a `systemd-run` that starts, can't reach the bus, and exits without ever handing off.
    const h = binaryHarness({
      others: ["0.9.0"],
      answers: [["systemctl --user show-environment", { code: 1 }]],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.spawned[0]?.command[0]).toBe("setsid");
  });

  test("a manager reachable only through the derived session dir gets it on the client's env", async () => {
    // A Herdr action injects no session variables at all (#194). The probe retries with
    // /run/user/<uid> and succeeds; the `systemd-run` CLIENT it goes on to launch needs the same
    // variables to find that bus, and `runnerEnv` alone cannot supply what the process never had.
    const uid = process.getuid?.() ?? 0;
    const h = binaryHarness({
      others: ["0.9.0"],
      answers: [
        [
          "systemctl --user show-environment",
          { perCall: (_n, env) => ({ code: env?.XDG_RUNTIME_DIR === `/run/user/${uid}` ? 0 : 1 }) },
        ],
      ],
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const client = h.exec.ran[0];
    expect(client?.command[0]).toBe("systemd-run");
    expect(client?.env.XDG_RUNTIME_DIR).toBe(`/run/user/${uid}`);
    expect(client?.env.DBUS_SESSION_BUS_ADDRESS).toBe(`unix:path=/run/user/${uid}/bus`);
  });

  test("a suffixed instance behind the derived session dir: the unit gets --setenv, the client the bus", async () => {
    // #754 and #745 together on the CLI handoff: the instance rides `--setenv` to the transient unit,
    // and the session dir the probe derived rides the client's env, never the command line.
    const uid = process.getuid?.() ?? 0;
    const h = binaryHarness({
      others: ["0.9.0"],
      env: { COLLIE_INSTANCE: "core" },
      answers: [
        [
          "systemctl --user show-environment",
          { perCall: (_n, env) => ({ code: env?.XDG_RUNTIME_DIR === `/run/user/${uid}` ? 0 : 1 }) },
        ],
      ],
    });
    expect(await cmdUpdate({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-core" } })).toBe(EXIT.OK);
    const client = h.exec.ran[0];
    expect(client?.command[0]).toBe("systemd-run");
    expect(client?.command).toContain("--setenv=COLLIE_INSTANCE=core");
    expect(client?.command.join(" ")).not.toContain("XDG_RUNTIME_DIR");
    expect(client?.env.XDG_RUNTIME_DIR).toBe(`/run/user/${uid}`);
    // The runner gets the 1.31.0 form of the name (ADR 0194), the same word the unit carries.
    expect(client?.env.COLLIE_INSTANCE).toBe("core");
  });

  test("the runner flips `current` with one rename, restarts through it, and only then prunes", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    // The symlink was built beside `current` and renamed ONTO it, never removed first.
    expect(h.link.ops).toContain(`symlink versions/${NEW} ${INST}/.current.new`);
    expect(h.files.ops).toContain(`mv ${INST}/.current.new ${INST}/current`);
    // The restart goes through the name that was just switched, never through this old process.
    expect(h.exec.calls).toContain(`${INST}$ ${INST}/current/bin/collie restart`);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain(`✓ updated to ${NEW}`);
    // GC: `current` plus one older is kept, so 0.9.0 goes and 1.0.0 stays.
    expect(h.files.ops.join("\n")).toContain(`${INST}/.trash/0.9.0.`);
    expect(h.files.ops.join("\n")).not.toContain(`${INST}/versions/1.0.0 ${INST}/.trash`);
  });

  test("Windows: the runner restarts through `current/bin/collie.exe`, the name this host's binary has", async () => {
    const exe = (rest: string): string => `${INST}/current/bin/collie.exe ${rest}`;
    const h = binaryHarness({
      answers: [
        [`/inst/versions/${NEW}/bin/collie.exe version`, { stdout: `${NEW}\n` }],
        [exe("version"), { stdout: `${NEW}\n` }],
        [exe("hooks status --check"), { code: EXIT.OK }],
      ],
    });
    h.deps.host = hostFor("win32");
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${INST}$ ${exe("restart")}`);
    expect(h.exec.calls.join("\n")).not.toContain(`${INST}/current/bin/collie restart`);
  });

  test("Windows: takes the `windows-x64` zip, checks its sha256, unpacks it with Windows' own tar.exe", async () => {
    const payload = `collie-${NEW}-windows-x64`;
    const zip = `${payload}.zip`;
    const h = windowsBinaryHarness({
      env: { SystemRoot: "C:\\Windows" },
      manifest: manifestDoc({
        artifacts: [
          { name: `${PAYLOAD}.tar.gz`, platform: "linux-x64", sha256: "0".repeat(64), size: 4, payloadRoot: PAYLOAD },
          { name: zip, platform: "windows-x64", sha256: DIGEST, size: 4, payloadRoot: payload },
        ],
      }),
    });
    const fetched: string[] = [];
    h.deps.net = {
      ...h.deps.net,
      download: (url, dest) => {
        fetched.push(url);
        h.files.write(dest, "zip bytes");
        const at = `${INST}/.staging/x/${payload}`;
        h.files.write(`${at}/bin/collie.exe`, "NEW BINARY");
        h.files.write(`${at}/web/dist/index.html`, "NEW");
        h.files.write(`${at}/herdr-plugin.toml`, `version = "${NEW}"\n`);
        h.files.write(`${at}/package.json`, `{"version":"${NEW}"}`);
        return Promise.resolve({ ok: true as const, sha256: DIGEST, size: 4 });
      },
    };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(fetched).toEqual([`https://github.com/AltanS/collie/releases/download/v${NEW}/${zip}`]);
    expect(h.exec.calls).toContain(`/Windows/System32/tar.exe -xf ${INST}/.staging/${zip} -C ${INST}/.staging/x`);
    expect(h.exec.calls.some((c) => c.startsWith("tar ") || c.startsWith("chmod "))).toBe(false);
    expect(h.files.ops).toContain(`mv ${INST}/.staging/x/${payload} ${INST}/versions/${NEW}`);
  });

  test("Windows: a version the launcher still runs, left in .trash, is a note and not a failed update", async () => {
    // A pruned version whose collie.exe the launcher still executes: Windows refuses to delete it.
    const held = `${INST}/.trash/0.9.0.abc`;
    const h = windowsBinaryHarness({ env: { SystemRoot: "C:\\Windows" } });
    h.files.write(`${held}/bin/collie.exe`, "OLD");
    const removeTree = h.files.removeTree;
    h.files.removeTree = (p) => {
      if (posixKey(p) === held) throw Object.assign(new Error("EPERM: operation not permitted, unlink"), { code: "EPERM" });
      removeTree(p);
    };
    // The update goes on past the sweep to the release check (this fixture's release has no zip).
    await cmdUpdate(h.deps);
    expect(h.io.stderr.join("\n")).toContain("has no Windows build");
    expect(h.io.stdout.some((l) => l.includes("0.9.0.abc") && l.includes("is still in use") && l.includes("It is harmless, and the next update removes it."))).toBe(true);

    // Off Windows the same failure still stops the update, as it always did.
    const linux = binaryHarness();
    linux.files.removeTree = (p) => {
      if (p.includes(".staging")) throw new Error("EACCES");
    };
    await expect(cmdUpdate(linux.deps)).rejects.toThrow("EACCES");
  });

  test("Windows: a zip whose sha256 differs is thrown away, and nothing is unpacked", async () => {
    const h = windowsBinaryHarness({
      digest: "9c1a04".padEnd(64, "0"),
      manifest: manifestDoc({
        artifacts: [{ name: "collie-1.1.0-windows-x64.zip", platform: "windows-x64", sha256: DIGEST, size: 4, payloadRoot: "p" }],
      }),
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("checksum mismatch for collie-1.1.0-windows-x64.zip");
    expect(h.exec.calls.some((c) => c.includes("tar.exe"))).toBe(false);
    expect(h.link.ops).toEqual([]);
  });

  test("Windows: a busy unpacked folder is moved after a retry, and one that stays busy changes nothing", async () => {
    const zipManifest = (payload: string) =>
      manifestDoc({
        artifacts: [{ name: `${payload}.zip`, platform: "windows-x64", sha256: DIGEST, size: 4, payloadRoot: PAYLOAD }],
      });
    const busy = (times: number) => {
      const h = windowsBinaryHarness({ manifest: zipManifest(PAYLOAD) });
      const download = h.deps.net.download;
      h.deps.net = {
        ...h.deps.net,
        download: async (url, dest) => {
          const got = await download(url, dest);
          h.files.write(`${INST}/.staging/x/${PAYLOAD}/bin/collie.exe`, "NEW BINARY");
          return got;
        },
      };
      let left = times;
      const rename = h.files.rename;
      h.files.rename = (from, to) => {
        if (posixKey(to) === `${INST}/versions/${NEW}` && left > 0) {
          left--;
          throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
        }
        rename(from, to);
      };
      return h;
    };
    const twice = busy(2);
    expect(await cmdUpdate(twice.deps)).toBe(EXIT.OK);
    expect(twice.files.ops).toContain(`mv ${INST}/.staging/x/${PAYLOAD} ${INST}/versions/${NEW}`);

    const always = busy(99);
    expect(await cmdUpdate(always.deps)).toBe(EXIT.FAIL);
    expect(always.io.stderr.join("\n")).toContain("Nothing was changed. Try again in a minute.");
    expect(always.files.exists(`${INST}/versions/${NEW}`)).toBe(false);
    expect(always.files.exists(`${INST}/.staging`)).toBe(false);
    expect(always.link.ops).toEqual([]);
  });

  describe("Windows: a folder of the target version is already there and in use (rollback, then update again)", () => {
    const zipManifest = manifestDoc({
      artifacts: [{ name: `${PAYLOAD}.zip`, platform: "windows-x64", sha256: DIGEST, size: 4, payloadRoot: PAYLOAD }],
    });
    const laid = `${INST}/versions/${NEW}`;
    const EBUSY = (): Error => Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
    /**
     * The target's folder laid down by an earlier update. `whole` lays all four files the payload
     * needs; `binary` is its collie.exe, the same bytes as the download unless a test says otherwise.
     */
    const held = (whole: boolean, refuse: "rename" | "delete" | "none" = "rename", binary = "NEW BINARY") => {
      const h = windowsBinaryHarness({ manifest: zipManifest });
      const download = h.deps.net.download;
      h.deps.net = {
        ...h.deps.net,
        download: async (url, dest) => {
          const got = await download(url, dest);
          h.files.write(`${INST}/.staging/x/${PAYLOAD}/bin/collie.exe`, "NEW BINARY");
          return got;
        },
      };
      h.files.write(`${laid}/bin/collie.exe`, binary);
      h.files.write(`${laid}/marker`, "laid before");
      if (whole) {
        h.files.write(`${laid}/web/dist/index.html`, "NEW");
        h.files.write(`${laid}/herdr-plugin.toml`, `version = "${NEW}"\n`);
        h.files.write(`${laid}/package.json`, `{"version":"${NEW}"}`);
      }
      const rename = h.files.rename;
      h.files.rename = (from, to) => {
        if (refuse === "rename" && posixKey(from) === laid) throw EBUSY();
        rename(from, to);
      };
      const removeTree = h.files.removeTree;
      h.files.removeTree = (p) => {
        if (refuse === "delete" && posixKey(p).startsWith(`${INST}/.trash/${NEW}.`)) throw EBUSY();
        removeTree(p);
      };
      return h;
    };

    test("a complete folder holding the same collie.exe is used as it is, with a plain note", async () => {
      const h = held(true);
      expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
      // POSIX keys: on a real Windows run the native `join` spells the folder with backslashes.
      expect(posixKey(h.io.stdout.join("\n"))).toContain(
        `note: ${laid} is still in use and holds this same build, so this update uses it as it is. This does not stop the update.`,
      );
      // The new payload never replaced it, and the staging folder is gone.
      expect(h.files.ops).not.toContain(`mv ${INST}/.staging/x/${PAYLOAD} ${laid}`);
      expect(h.files.read(`${laid}/marker`)).toBe("laid before");
      expect(h.files.exists(`${INST}/.staging`)).toBe(false);
    });

    test("a complete folder whose collie.exe is another build is not used: the update stops and changes nothing", async () => {
      const h = held(true, "rename", "AN OLDER CUT OF THE SAME VERSION");
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      const err = posixKey(h.io.stderr.join("\n"));
      expect(err).toContain(`error: ${laid} is still in use, and its collie.exe is not the one just downloaded, so this update cannot use it or replace it now (`);
      expect(err).toContain("Nothing was changed. Run `collie stop`, then `collie start`, then run `collie update` again.");
      expect(h.link.ops).toEqual([]);
      expect(h.files.read(`${laid}/bin/collie.exe`)).toBe("AN OLDER CUT OF THE SAME VERSION");
      expect(h.files.exists(`${INST}/.staging`)).toBe(false);
    });

    test("a partial one fails the update cleanly, before the flip, and says how to free it", async () => {
      const h = held(false);
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      const err = posixKey(h.io.stderr.join("\n"));
      expect(err).toContain(`${laid} is still in use, and it is missing web/dist/index.html, herdr-plugin.toml, package.json`);
      expect(err).toContain("Run `collie stop`, then `collie start`, then run `collie update` again.");
      expect(h.link.ops).toEqual([]);
      expect(h.files.exists(`${INST}/.staging`)).toBe(false);
    });

    test("a folder that moves but cannot be deleted yet stays in .trash with a plain note", async () => {
      const h = held(true, "delete");
      expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
      const note = h.io.stdout.find((l) => posixKey(l).includes(`${INST}/.trash/${NEW}.`)) ?? "";
      expect(note).toContain("note: the old folder ");
      expect(note).toContain("so it stays for now. It is harmless, and the next update removes it. This does not stop the update.");
      expect(h.files.ops).toContain(`mv ${INST}/.staging/x/${PAYLOAD} ${laid}`);
    });

    test("off Windows a busy partial folder fails cleanly too, and nothing throws", async () => {
      const h = binaryHarness();
      h.files.write(`${INST}/versions/${NEW}/bin/collie`, "old");
      const rename = h.files.rename;
      h.files.rename = (from, to) => {
        if (posixKey(from) === `${INST}/versions/${NEW}`) throw EBUSY();
        rename(from, to);
      };
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      expect(h.io.stderr.join("\n")).toContain("so this update cannot use it or replace it now");
    });
  });

  test("a version folder a live launcher holds cannot be pruned, and the update still succeeds", async () => {
    // Windows: the launcher keeps its own version folder open, so the prune's rename fails with
    // EBUSY. It is a note, never a failure and never a rollback.
    const h = windowsBinaryHarness({ others: ["0.9.0"] });
    const rename = h.files.rename;
    h.files.rename = (from, to) => {
      if (posixKey(from) === `${INST}/versions/0.9.0`) throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      rename(from, to);
    };
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("note: could not remove the old version 0.9.0");
    expect(h.io.stdout.join("\n")).toContain(`✓ updated to ${NEW}`);
    expect(JSON.parse(h.files.read(`${STATE}/update.json`) ?? "{}").state).toBe("done");
    expect(currentTarget(h)).toBe(`${INST}/versions/${NEW}`);
  });

  test("Windows: a payload with no `bin\\collie.exe` is not a payload", async () => {
    const h = windowsBinaryHarness({
      manifest: manifestDoc({
        artifacts: [{ name: `${PAYLOAD}.zip`, platform: "windows-x64", sha256: DIGEST, size: 4, payloadRoot: PAYLOAD }],
      }),
    });
    // The fixture's download lays a POSIX payload down: `bin/collie`, no `.exe`.
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("missing bin/collie.exe");
  });

  test("a manifest with a `windows-x64` entry resolves Linux and macOS exactly as before", async () => {
    const windows = {
      name: `collie-${NEW}-windows-x64.zip`,
      platform: "windows-x64",
      sha256: "f".repeat(64),
      size: 9,
      payloadRoot: `collie-${NEW}-windows-x64`,
      signed: false,
    };
    // The released parser keeps an entry it does not know and drops nothing else.
    const parsed = parseReleaseManifest(manifestDoc({ artifacts: [windows, ...manifestDoc().artifacts] }));
    expect(parsed.ok && parsed.manifest.artifacts.map((a) => a.platform)).toEqual(["windows-x64", "linux-x64"]);
    // No platform but win32/x64 can ever name it.
    for (const os of ["linux", "darwin", "freebsd", "win32"]) {
      for (const arch of ["x64", "arm64", "ia32", "riscv64"]) {
        expect(platformId(os, arch) === "windows-x64").toBe(os === "win32" && arch === "x64");
      }
    }
    // The Linux update takes its own tarball, with the Windows entry listed first.
    const h = binaryHarness({ manifest: manifestDoc({ artifacts: [windows, ...manifestDoc().artifacts] }) });
    const fetched: string[] = [];
    const download = h.deps.net.download;
    h.deps.net = { ...h.deps.net, download: (url, dest) => (fetched.push(url), download(url, dest)) };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(fetched).toEqual([`https://github.com/AltanS/collie/releases/download/v${NEW}/${PAYLOAD}.tar.gz`]);
  });

  test("Windows: a release with no `windows-x64` entry says so plainly and changes nothing", async () => {
    // The fixture's manifest lists linux-x64 only: a release whose Windows build failed.
    const h = windowsBinaryHarness();
    const fetched: string[] = [];
    h.deps.net = { ...h.deps.net, download: (url) => (fetched.push(url), Promise.reject(new Error("no download expected"))) };
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain(`error: release ${NEW} has no Windows build; try again after the next release. Nothing was changed.`);
    expect(err).not.toContain("From source");
    expect(fetched).toEqual([]);
    expect(h.link.ops).toEqual([]);
    expect(h.files.exists(`${INST}/versions/${NEW}`)).toBe(false);
    expect(h.files.exists(`${INST}/.staging`)).toBe(false);
    expect(currentTarget(h)).toBe(BROOT);
    expect(h.exec.calls.some((c) => c.includes("tar"))).toBe(false);
    // The phone reads the same sentence from the run record.
    expect(h.files.read(`${STATE}/update.json`) ?? "").toContain("has no Windows build");
  });

  test("Linux still unpacks with `tar -xzf`, the exact vector it always ran", async () => {
    const h = binaryHarness();
    let told = 0;
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ })).toBe(EXIT.OK);
    // A binary update that hands off is not "nothing to take".
    expect(told).toBe(0);
    expect(h.exec.calls).toContain(`tar -xzf ${INST}/.staging/${PAYLOAD}.tar.gz -C ${INST}/.staging/x`);
  });

  test("Windows: the runner makes `current` a junction beside the old one, removes the old one, then renames", async () => {
    const h = windowsBinaryHarness();
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    // A junction names an absolute folder, and a rename onto a junction fails, so the order is fixed.
    expect(h.link.ops.slice(0, 3)).toEqual([
      `rm ${INST}/.current.new`,
      `junction ${INST}/versions/${NEW} ${INST}/.current.new`,
      `rm ${INST}/current`,
    ]);
    expect(h.files.ops).toContain(`mv ${INST}/.current.new ${INST}/current`);
    expect(h.link.ops.some((op) => op.startsWith("symlink"))).toBe(false);
    expect(currentTarget(h)).toBe(`${INST}/versions/${NEW}`);
  });

  test("Windows: a rename that fails puts the old junction back, so `current` still names the old version", async () => {
    const h = windowsBinaryHarness({ others: ["0.9.0"] });
    const rename = h.files.rename;
    h.files.rename = (from, to) => {
      if (posixKey(to) === `${INST}/current`) throw new Error("EBUSY: resource busy");
      rename(from, to);
    };
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(currentTarget(h)).toBe(BROOT);
    expect(h.link.ops).toContain(`junction ${BROOT} ${INST}/current`);
    expect(h.io.stderr.join("\n")).toContain("EBUSY");
    expect(h.io.stderr.join("\n")).toContain(`still names ${BROOT}. Nothing was changed.`);
    expect(h.restarts).toBe(0);
  });

  test("Windows: when putting the old junction back fails too, the error prints the exact repair command", async () => {
    const h = windowsBinaryHarness({ others: ["0.9.0"] });
    const rename = h.files.rename;
    h.files.rename = (from, to) => {
      if (posixKey(to) === `${INST}/current`) throw new Error("EBUSY: resource busy");
      rename(from, to);
    };
    const junction = h.link.junction;
    h.link.junction = (target, at) => {
      if (posixKey(at) === `${INST}/current`) throw new Error("EPERM: operation not permitted");
      junction(target, at);
    };
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("is missing now, and putting it back failed too");
    // The command an operator can paste into cmd or PowerShell, with both paths spelled out.
    expect(err).toContain(`Make it again by hand: cmd /c mklink /J "\\inst\\current" "${BROOT}"`);
    expect(h.restarts).toBe(0);
  });

  test("Windows: a real folder named `current` is refused and never removed", async () => {
    const h = windowsBinaryHarness({ others: ["0.9.0"] });
    h.link.entries.set(`${INST}/current`, { kind: "other", what: "a directory" });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(h.link.ops).not.toContain(`rm ${INST}/current`);
    expect(h.io.stderr.join("\n")).toContain("it is a directory, not a junction");
  });

  test("Windows: a rollback flips the junction back and restarts", async () => {
    const h = windowsBinaryHarness({ others: ["0.9.0"] });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(h.link.ops).toContain(`junction ${INST}/versions/0.9.0 ${INST}/.current.new`);
    expect(currentTarget(h)).toBe(`${INST}/versions/0.9.0`);
    expect(h.restarts).toBe(1);
  });

  test("a staged payload gets its mode set on the binary this host names", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`chmod 0755 ${INST}/.staging/x/${PAYLOAD}/bin/collie`);
  });

  test("a checksum mismatch changes nothing — no version directory, no flip", async () => {
    const h = binaryHarness({ digest: "9c1a04".padEnd(64, "0") });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("checksum mismatch");
    expect(h.io.stderr.join("\n")).toContain("Nothing was changed");
    expect(h.link.ops).toEqual([]);
    expect(h.files.exists(`${INST}/versions/${NEW}`)).toBe(false);
    expect(h.restarts).toBe(0);
  });

  test("a manifest schemaVersion it cannot read stops the update loudly", async () => {
    const h = binaryHarness({ manifest: manifestDoc({ schemaVersion: 2 }) });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("schemaVersion 2");
    expect(h.link.ops).toEqual([]);
  });

  test("a release with no artifact for this platform sends the operator to the source build", async () => {
    const h = binaryHarness({
      manifest: manifestDoc({ artifacts: [{ name: "x", platform: "macos-arm64", sha256: DIGEST, size: 1, payloadRoot: "x" }] }),
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("no artifact for linux-x64");
    expect(h.io.stderr.join("\n")).toContain("From source");
  });

  test("a rate-limited tag check says so and stops — it never falls back to another endpoint", async () => {
    const h = binaryHarness({ tagsFailure: { status: 403, message: "HTTP 403" } });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("rate-limited");
    expect(h.io.stderr.join("\n")).toContain("set GH_TOKEN");
    expect(h.link.ops).toEqual([]);
  });

  test("a rate limit despite a token names the variable it came from, and never the value (#254)", async () => {
    const h = binaryHarness({
      env: { GITHUB_TOKEN: "ghp_secret_value" },
      tagsFailure: { status: 403, message: "HTTP 403" },
    });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("even with the token in");
    expect(err).toContain("GITHUB_TOKEN");
    expect(err).not.toContain("set GH_TOKEN");
    expect(err).not.toContain("ghp_secret_value");
  });

  test("a refused token is a 401 that names the variable — not a rate limit, not a network fault", async () => {
    const h = binaryHarness({ env: { GH_TOKEN: "ghp_bad" }, tagsFailure: { status: 401, message: "HTTP 401" } });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("refused the token in GH_TOKEN");
    expect(err).not.toContain("rate-limited");
    expect(err).not.toContain("ghp_bad");
    expect(h.link.ops).toEqual([]);
  });

  test("a 401 with no token in the env is the plain HTTP failure — there is no credential to blame", async () => {
    const h = binaryHarness({ tagsFailure: { status: 401, message: "HTTP 401" } });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain("the release check failed (HTTP 401)");
    expect(err).not.toContain("token");
  });

  test("already current reads exactly as it does on a checkout — the paths are indistinguishable", async () => {
    const h = binaryHarness({ tags: apiTags("v1.0.0") });
    let told = 0;
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ })).toBe(EXIT.OK);
    expect(told).toBe(1);
    expect(h.io.stdout.join("\n")).toContain("already current — v1.0.0 is the newest release of major 1.");
    expect(h.restarts).toBe(0);
  });

  test("a version that answers as the OLD one is rolled-back, and the prune never runs", async () => {
    // The health gate's second failure mode: the service is up, and it is up on the wrong code.
    const h = binaryHarness({
      others: ["0.9.0"],
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "2000" },
      health: [{ version: "1.0.0" }],
    });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("rolled back to 1.0.0");
    // Two flips (forward, then back) and two restarts through `current`.
    expect(h.link.ops.filter((o) => o.startsWith("symlink")).length).toBe(2);
    expect(h.exec.calls.filter((c) => c.endsWith("current/bin/collie restart")).length).toBe(2);
    const run = JSON.parse(h.files.read(`${STATE}/update.json`) ?? "{}");
    expect(run.state).toBe("rolled-back");
    expect(run.reason).toContain("came back as 1.0.0, not 1.1.0");
    // A rolled-back run prunes NOTHING: 0.9.0 is still where it was.
    expect(h.files.ops.join("\n")).not.toContain(`${INST}/.trash/0.9.0.`);
  });

  test("a version that does not even run is discarded BEFORE the flip", async () => {
    const h = binaryHarness({ smoke: { pre: false } });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("did not run here");
    expect(h.link.ops).toEqual([]);
    expect(h.restarts).toBe(0);
  });

  test("every smoke run is bounded — a candidate that hangs on `version` fails, not hangs, the update", async () => {
    const h = binaryHarness();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const smokes = h.exec.timeouts.filter((t) => t.call.endsWith("bin/collie version"));
    // One, on the laid payload and BEFORE the flip. What used to be the post-flip smoke is now the
    // detached runner's `/api/health` gate, which asks a running service rather than a binary.
    expect(smokes.length).toBe(1);
    for (const s of smokes) expect(s.ms).toBe(20_000);
  });

  test("COLLIE_UPDATE_REPO is announced before the first fetch — a redirected updater is never silent", async () => {
    const h = binaryHarness({ env: { COLLIE_UPDATE_REPO: "my/collie" } });
    await cmdUpdate(h.deps);
    expect(h.io.stdout[0]).toBe("update source: github.com/my/collie (COLLIE_UPDATE_REPO)");
  });
});

describe("collie update --rollback", () => {
  test("flips back to the newest older version, restarts, and never collects", async () => {
    const h = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0" });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(h.link.ops).toContain(`symlink versions/0.9.0 ${INST}/.current.new`);
    expect(h.restarts).toBe(1);
    // The version rolled away from is the one the operator is most likely to want back.
    expect(h.files.ops.join("\n")).not.toContain(".trash");
  });

  test("with nothing older, it says so rather than doing something", async () => {
    const h = binaryHarness();
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("nothing to roll back to");
    expect(h.link.ops).toEqual([]);
  });

  test("on a Herdr-managed checkout it is refused, and the refusal names the reason", async () => {
    // ADR 0006 (amended 2026-09-03) keeps a managed checkout advancing in place, so there is no
    // `versions/` layout and no previous version on disk to flip back to.
    const h = harness({ answers: MANAGED, installed: "1.0.0" });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("advances in place (ADR 0006)");
  });
});

describe("the phone's rollback: collie update --rollback --run-id (M60 spec 01)", () => {
  const ROLLBACK_APPLY: Omit<ApplyArgs, "handoff"> = {
    to: "0.9.0",
    from: "1.0.0",
    version: "0.9.0",
    commit: "",
    kind: "binary",
    rollback: true,
  };

  test("hands the flip to the detached runner as a rollback run, and moves nothing itself", async () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdUpdate(h.deps, ["--rollback", "--run-id", "r-7"])).toBe(EXIT.OK);
    // The restart would kill the bridge that asked: this process flips nothing and restarts nothing.
    expect(h.link.ops).toEqual([]);
    expect(h.restarts).toBe(0);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "staging", from: "1.0.0", to: "0.9.0", runId: "r-7", action: "rollback" });
    const argv = h.exec.ran[0]?.command ?? [];
    expect(argv[0]).toBe("systemd-run");
    expect(argv).toContain("--rollback");
    expect(argv.slice(argv.indexOf("--to"), argv.indexOf("--to") + 2)).toEqual(["--to", "0.9.0"]);
    // Nothing downloaded: the build is already on disk.
    expect(h.files.ops.join("\n")).not.toContain(".staging/");
  });

  test("with nothing older on disk it is refused before any record or lock is written", async () => {
    const h = binaryHarness();
    expect(await cmdUpdate(h.deps, ["--rollback", "--run-id", "r-7"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("nothing to roll back to — 1.0.0 is the only version installed");
    expect(h.files.read(RUN_FILE)).toBeNull();
    expect(h.files.read(LOCK_FILE)).toBeNull();
    expect(h.exec.ran).toEqual([]);
  });

  test("the runner flips back, checks the older build's health, prunes nothing, and levels the crew down", async () => {
    const h = binaryHarness({ others: ["0.9.0"], health: [{ version: "0.9.0" }] });
    expect(await runner(h, ROLLBACK_APPLY)).toBe(EXIT.OK);
    expect(h.link.ops).toContain(`symlink versions/0.9.0 ${INST}/.current.new`);
    expect(h.files.ops).toContain(`mv ${INST}/.current.new ${INST}/current`);
    const written = h.files.read(RUN_FILE);
    const run = parseUpdateRun(written);
    expect(run).toMatchObject({ state: "done", from: "1.0.0", to: "0.9.0", action: "rollback" });
    expect(h.io.stdout.join("\n")).toContain("✓ rolled back to 0.9.0");
    // The version rolled away from stays: it is the one most likely wanted back.
    expect(h.files.ops.join("\n")).not.toContain(".trash");
    expect(h.files.exists(`${BROOT}/bin/collie`)).toBe(true);
    // A done rollback with a run id levels the crew DOWN to the build it went back to (ADR 0110).
    expect(
      crewTurnStart(written === null ? null : parseUpdateRun(written.replace('"state"', '"runId":"r-7","state"')))?.down,
    ).toBe(true);
  });

  test("an older build that does not come up is rolled FORWARD again, and says so", async () => {
    const h = binaryHarness({
      others: ["0.9.0"],
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" },
      health: [{ down: true }, { down: true }, { down: true }, { down: true }, { version: "1.0.0" }],
    });
    expect(await runner(h, ROLLBACK_APPLY)).toBe(EXIT.FAIL);
    // Flipped to the older build, then once back to the one it left.
    expect(h.link.ops.filter((o) => o.startsWith("symlink"))).toEqual([
      `symlink versions/0.9.0 ${INST}/.current.new`,
      `symlink versions/1.0.0 ${INST}/.current.new`,
    ]);
    expect(parseUpdateRun(h.files.read(RUN_FILE))).toMatchObject({ state: "rolled-back", action: "rollback" });
    expect(h.io.stderr.join("\n")).toContain("rolled forward to 1.0.0 again");
  });

  test("the runner's argv carries --rollback only for a rollback, and reads it back", () => {
    const argv = applyArgv({ ...ROLLBACK_APPLY, handoff: 42 });
    expect(argv).toContain("--rollback");
    expect(parseApplyArgs(argv.slice(1))).toEqual({ ...ROLLBACK_APPLY, handoff: 42 });
    expect(applyArgv({ ...BINARY_APPLY, handoff: 42 })).not.toContain("--rollback");
  });
});

describe("rollbackTarget: the one answer to \"is there a previous build\" (M60 spec 01)", () => {
  test("a binary install: the newest complete version below current, by semver", () => {
    const h = binaryHarness({ others: ["0.9.0", "0.10.0", "0.8.0", "2.0.0"] });
    expect(rollbackTarget(h.deps, BROOT, "binary")).toEqual({
      kind: "ready",
      layout: "binary",
      from: "1.0.0",
      to: "0.10.0",
      fromVersion: "1.0.0",
      toVersion: "0.10.0",
      commit: "",
    });
  });

  test("a binary payload's own build stamp names the commit the health gate checks", () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    h.files.write(`${INST}/versions/0.9.0/web/dist/build-info.json`, JSON.stringify({ version: "0.9.0", sha: "abc1234" }));
    const t = rollbackTarget(h.deps, BROOT, "binary");
    expect(t.kind === "ready" ? t.commit : null).toBe("abc1234");
  });

  test("a binary install with only the live version has none, and says why", () => {
    expect(rollbackTarget(binaryHarness().deps, BROOT, "binary")).toEqual({ kind: "none", reason: "1.0.0 is the only version installed" });
  });

  test("a staged checkout: the newest complete worktree below current, with its marker's commit", () => {
    const h = stagedHarness({ versions: { "v0.8.0": "0.8.0", "v0.9.0": "0.9.0", "v0.9.1": null, "v1.0.0": "1.0.0" } });
    expect(rollbackTarget(h.deps, WT("v1.0.0"), "detached-checkout")).toEqual({
      kind: "ready",
      layout: "checkout",
      from: "v1.0.0",
      to: "v0.9.0",
      fromVersion: "1.0.0",
      toVersion: "0.9.0",
      commit: "abc1234",
    });
  });

  test("packaged and in-place installs keep no previous build", () => {
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(rollbackTarget(h.deps, BROOT, "packaged").kind).toBe("none");
    expect(rollbackTarget(h.deps, ROOT, "detached-checkout").kind).toBe("none");
    expect(rollbackTarget(h.deps, ROOT, "unknown").kind).toBe("none");
  });
});

// ── The hooks nudge after a successful update ────────────────────────────────
// The gap it closes: a new build registers a beacon hook event, the operator's `settings.json` does
// not carry it, and until now only a manual `doctor` or `hooks status` ever said so. What is pinned
// here is WHO ANSWERS — the newly installed binary, through the name that was just switched, because
// the running process is the OLD build and its `BEACON_HOOKS` is the stale list.

const NUDGE = "beacon hooks your settings do not carry yet";
const CHECK = `${INST}/current/bin/collie hooks status --check`;

describe("the hooks nudge", () => {
  test("asks the NEW binary through `current`, and prints one line naming the command", async () => {
    const h = binaryHarness({ hooksCheck: { code: EXIT.STATE } });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    // Through `current`, never this process and never the version directory — the pin `hooks
    // install` itself writes, and the only name that stays valid across the next update.
    expect(h.exec.calls).toContain(CHECK);
    expect(h.io.stdout.join("\n")).toContain(NUDGE);
    expect(h.io.stdout.join("\n")).toContain("collie hooks install claude");
  });

  test("names the statusLine wrap when that is the only thing behind, and still names the command", async () => {
    // The two spellings of the word are one fact; update.ts keeps its own to stay off hooks.ts.
    expect(STATUSLINE_LAG_WORD).toBe(STATUSLINE_BEHIND_WORD);
    const h = binaryHarness({ hooksCheck: { code: EXIT.STATE, stdout: `${STATUSLINE_BEHIND_WORD}\n` } });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    const out = h.io.stdout.join("\n");
    expect(out).toContain("your wrapped statusLine points at an older collie binary; run `collie hooks install claude` to re-point it.");
    expect(out).not.toContain(NUDGE);
  });

  test("stays silent when the new binary reports nothing to do", async () => {
    const h = binaryHarness();
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(CHECK);
    expect(h.io.stdout.join("\n")).not.toContain(NUDGE);
  });

  test("a check that cannot run leaves the update successful and silent", async () => {
    const h = binaryHarness({ hooksCheck: { found: false, code: 127 } });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain(`✓ updated to ${NEW}`);
    expect(h.io.stdout.join("\n")).not.toContain(NUDGE);
    expect(h.io.stderr).toEqual([]);
  });

  test("a check whose spawn THROWS leaves the update successful and silent too", async () => {
    // The real `capture` throws when the child cannot even start (ENOEXEC on a stub, EACCES) —
    // the shell suite runs it against a fake binary and caught exactly this. The fake exec only
    // returns results, so the throw is grafted onto the one call that matters.
    const h = binaryHarness({ hooksCheck: { code: EXIT.STATE } });
    const real = h.deps.exec.capture.bind(h.deps.exec);
    h.deps.exec.capture = (tool, args, timeoutMs) => {
      if (args.join(" ") === "hooks status --check") throw new Error("ENOEXEC: posix_spawn");
      return real(tool, args, timeoutMs);
    };
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain(`✓ updated to ${NEW}`);
    expect(h.io.stdout.join("\n")).not.toContain(NUDGE);
    expect(h.io.stderr).toEqual([]);
  });

  test("the checkout path asks the binary `build` just wrote, for the same reason", async () => {
    // `nudgeHooks` names the binary by the injected platform's spelling, the harness's pinned "linux".
    const built = posixKey(collieBinary(ROOT, hostFor("linux")));
    const h = harness({
      answers: [...LINKED, ...SHALLOW, [`${built} hooks status --check`, { code: EXIT.STATE }]],
    });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${built} hooks status --check`);
    expect(h.io.stdout.join("\n")).toContain(NUDGE);
  });

  test("never fires on a rollback — that flips back, it does not add registrations", async () => {
    const h = binaryHarness({ others: ["0.9.0"], hooksCheck: { code: EXIT.STATE } });
    await cmdUpdate(h.deps, ["--rollback"]);
    expect(h.exec.calls.join("\n")).not.toContain("hooks status --check");
  });
});

// ── The skill follows the update (ADR 0111) ──────────────────────────────────
// After every successful swap the NEW binary runs `skill sync --json` through the stable name, for the
// reason the hooks nudge asks it: the running process is the old build, and its embedded skill text is
// exactly the one that may have moved on. Nothing the sync does can fail the update.
// `COLLIE_SKILL_SYNC=off` keeps the old behaviour: `skill status --check` and one note.

const SKILL_NUDGE = "newer walky talky skill";
const SKILL_CHECK = `${INST}/current/bin/collie skill status --check`;
const SKILL_SYNC = `${INST}/current/bin/collie skill sync --json`;
const SYNC_NOTE = "skill sync did not run";
const CLAUDE_SKILL = "/home/u/.claude/skills/collie-walky-talky/SKILL.md";
const synced = (over: Partial<Record<"changed" | "refused" | "skipped", unknown[]>> = {}): string =>
  JSON.stringify({ changed: [], refused: [], skipped: [], ...over });
const ONE_INSTALL = synced({ changed: [{ harness: "claude", path: CLAUDE_SKILL, action: "installed" }] });

describe("the skill sync after a swap", () => {
  const ROLLBACK: Omit<ApplyArgs, "handoff"> = { ...BINARY_APPLY, to: "0.9.0", version: "0.9.0", rollback: true };
  const SWITCH: Omit<ApplyArgs, "handoff"> = { ...BINARY_APPLY, to: "0.9.0", version: "0.9.0", switch: true };

  test("an update runs it in the NEW binary through `current`, within 30 s, and prints its lines", async () => {
    const h = binaryHarness({ answers: [[SKILL_SYNC, { stdout: ONE_INSTALL }]] });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(SKILL_SYNC);
    expect(h.exec.timeouts).toContainEqual({ call: SKILL_SYNC, ms: 30_000 });
    // The child resolves its own root, never this process's (#283).
    expect(h.exec.overrides).toContainEqual({ call: SKILL_SYNC, env: { COLLIE_PLUGIN_ROOT: null } });
    expect(h.io.stdout).toContain(`installed claude ${CLAUDE_SKILL}`);
    // The sync replaces the note: no second question, no note.
    expect(h.exec.calls).not.toContain(SKILL_CHECK);
    expect(h.io.stdout.join("\n")).not.toContain(SKILL_NUDGE);
  });

  test("a rollback and a switch through the runner run it too, so the agents follow the build down", async () => {
    for (const a of [ROLLBACK, SWITCH]) {
      const h = binaryHarness({
        others: ["0.9.0", "0.8.0"],
        health: [{ version: "0.9.0" }],
        answers: [[SKILL_SYNC, { stdout: synced({ changed: [{ harness: "codex", path: "/home/u/.codex/AGENTS.md", action: "updated" }] }) }]],
      });
      expect(await runner(h, a)).toBe(EXIT.OK);
      expect(h.exec.calls).toContain(SKILL_SYNC);
      expect(h.io.stdout).toContain("updated codex /home/u/.codex/AGENTS.md");
    }
  });

  test("the in-place checkout path runs it in the binary `build` just wrote", async () => {
    const built = posixKey(collieBinary(ROOT, hostFor("linux")));
    const h = harness({ answers: [...LINKED, ...SHALLOW, [`${built} skill sync --json`, { stdout: ONE_INSTALL }]] });
    expect(await cmdApplyUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.calls).toContain(`${built} skill sync --json`);
    expect(h.io.stdout).toContain(`installed claude ${CLAUDE_SKILL}`);
  });

  test("both terminal rollbacks run it after the flip", async () => {
    const binary = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0", answers: [[SKILL_SYNC, { stdout: ONE_INSTALL }]] });
    expect(await cmdUpdate(binary.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(binary.io.stdout.join("\n")).toContain("✓ rolled back to 0.9.0");
    expect(binary.exec.calls).toContain(SKILL_SYNC);
    expect(binary.io.stdout).toContain(`installed claude ${CLAUDE_SKILL}`);

    const staged = stagedHarness({
      versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" },
      answers: [[`${CURRENT}/bin/collie skill sync --json`, { stdout: ONE_INSTALL }]],
    });
    expect(await cmdUpdate(staged.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(staged.io.stdout.join("\n")).toContain("✓ rolled back to 0.9.0");
    expect(staged.exec.calls).toContain(`${CURRENT}/bin/collie skill sync --json`);
    expect(staged.io.stdout).toContain(`installed claude ${CLAUDE_SKILL}`);
  });

  test("nothing changed prints nothing, and a build without the verb is silence too", async () => {
    const quiet = binaryHarness({ answers: [[SKILL_SYNC, { stdout: synced({ skipped: [{ harness: "gemini", path: "/x", reason: "not on this machine" }] }) }]] });
    expect(await runner(quiet, BINARY_APPLY)).toBe(EXIT.OK);
    expect(quiet.io.stdout).toEqual([`✓ updated to ${NEW}`]);

    // A rollback to a build before the verb: `collie skill sync` prints the general brief and exits 0.
    const old = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0", answers: [[SKILL_SYNC, { stdout: "# Collie\nThe brief.\n" }]] });
    expect(await cmdUpdate(old.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(old.io.stdout.join("\n")).not.toContain("The brief");
    expect(old.io.stdout.join("\n")).not.toContain(SYNC_NOTE);
  });

  test("a refusal is a line, not a failure", async () => {
    const h = binaryHarness({
      answers: [[SKILL_SYNC, { stdout: synced({ refused: [{ harness: "codex", path: "/home/u/.codex/AGENTS.md", reason: "/home/u/.codex/AGENTS.md is a symlink" }] }) }]],
    });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.io.stdout).toContain("refused codex /home/u/.codex/AGENTS.md: /home/u/.codex/AGENTS.md is a symlink");
    expect(h.io.stderr).toEqual([]);
  });

  test("a failed, timed-out or unstartable sync never fails the update, and says one note", async () => {
    const failed = binaryHarness({ answers: [[SKILL_SYNC, { code: EXIT.FAIL, stderr: "error: skill sync stopped — EACCES\n" }]] });
    expect(await runner(failed, BINARY_APPLY)).toBe(EXIT.OK);
    expect(failed.io.stdout).toContain(
      "note: skill sync did not run: error: skill sync stopped — EACCES; run `collie skill sync`.",
    );

    const slow = binaryHarness({ answers: [[SKILL_SYNC, { code: 124 }]] });
    expect(await runner(slow, BINARY_APPLY)).toBe(EXIT.OK);
    expect(slow.io.stdout.join("\n")).toContain("skill sync did not run: it took longer than 30 s");

    const boom = binaryHarness();
    const real = boom.deps.exec.capture.bind(boom.deps.exec);
    boom.deps.exec.capture = (tool, args, ...rest) => {
      if (args.join(" ") === "skill sync --json") throw new Error("ENOEXEC: posix_spawn");
      return real(tool, args, ...rest);
    };
    expect(await runner(boom, BINARY_APPLY)).toBe(EXIT.OK);
    expect(boom.io.stdout).toContain(`✓ updated to ${NEW}`);
    expect(boom.io.stdout.join("\n")).toContain("skill sync did not run: ENOEXEC: posix_spawn");
    expect(boom.io.stderr).toEqual([]);
  });

  test("COLLIE_SKILL_SYNC=off falls back to the check and the one note", async () => {
    const h = binaryHarness({ env: { COLLIE_SKILL_SYNC: "off" }, skillCheck: { code: EXIT.STATE } });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(h.exec.calls).not.toContain(SKILL_SYNC);
    expect(h.exec.calls).toContain(SKILL_CHECK);
    expect(h.io.stdout.join("\n")).toContain(SKILL_NUDGE);
    expect(h.io.stdout.join("\n")).toContain("collie skill sync");

    const quiet = binaryHarness({ env: { COLLIE_SKILL_SYNC: "off" } });
    expect(await runner(quiet, BINARY_APPLY)).toBe(EXIT.OK);
    expect(quiet.io.stdout.join("\n")).not.toContain(SKILL_NUDGE);

    // A terminal rollback never nudged, and with the sync off it still does not.
    const back = binaryHarness({ env: { COLLIE_SKILL_SYNC: "off" }, others: ["0.9.0"], currentSays: "0.9.0", skillCheck: { code: EXIT.STATE } });
    expect(await cmdUpdate(back.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(back.exec.calls.join("\n")).not.toContain("skill status --check");
    expect(back.exec.calls.join("\n")).not.toContain("skill sync");
  });
});

// ── The staged checkout path (M15/02) ────────────────────────────────────────
// A checkout builds into `versions/vX.Y.Z` — a git worktree of the release tag — and goes live by
// the same single-rename symlink flip the binary path makes. What is pinned here is that the
// running install is untouched until that flip, that the flip demands the build's own completeness
// marker, and that nothing is pruned by an update.

const CLONE = ROOT;
const VERSIONS = `${CLONE}/versions`;
const CURRENT = `${CLONE}/current`;
const WT = (tag: string): string => `${VERSIONS}/${tag}`;

/** A LINKED CLONE that has never staged a version — the shape the first staged update migrates. */
function legacyClone(over: { answers?: Scripted["answers"]; absent?: string[]; installed?: string } = {}): Harness {
  const h = harness({
    installed: over.installed ?? "0.31.1",
    absent: over.absent,
    answers: [
      ...(over.answers ?? []),
      ...(LINKED ?? []),
      [`${GIT} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }],
      [`${GIT} rev-parse HEAD`, { stdout: "a1a1a1a1\n" }],
      ...(FULL ?? []),
    ],
  });
  // The two seams are separate fakes, so a `rename(2)` over a symlink has to be joined up here: the
  // flip renames `.current.new` onto `current` through the FILES seam, and what moves is a symlink
  // the LINK seam owns. Every probe after the flip — `publishedBinary`, `currentVersionDir` — reads
  // the link seam, so a fixture that did not model this would answer as if the flip never happened.
  const rename = h.files.rename;
  h.files.rename = (from, to) => {
    rename(from, to);
    const moved = h.link.entries.get(from);
    if (moved === undefined) return;
    h.link.entries.delete(from);
    h.link.entries.set(to, moved);
  };
  return h;
}

interface StagedOptions {
  /** The version directories on disk: name → the version its marker names, or null for no marker. */
  versions?: Record<string, string | null>;
  /** The directory `current` points at. */
  current?: string;
  answers?: Scripted["answers"];
  /** What `/api/health` answers the detached runner's gate, in order. */
  health?: readonly HealthReply[];
}

/** An already-staged checkout: the running root IS a worktree under `versions/`. */
function stagedHarness(over: StagedOptions = {}): Harness {
  const current = over.current ?? "v1.0.0";
  const versions = over.versions ?? { "v1.0.0": "1.0.0" };
  const root = WT(current);
  const io = capture();
  const exec = posixExec({
    answers: [
      ...(over.answers ?? []),
      // A worktree of a tag is detached — which is exactly why the layout, not the HEAD, decides
      // that this install stages.
      [`git -C ${root} symbolic-ref -q HEAD`, { code: 1 }],
      [`git -C ${root} remote get-url origin`, { stdout: "https://github.com/AltanS/collie.git\n" }],
    ],
  });
  const seed: SeededFiles = {
    [`${root}/herdr-plugin.toml`]: `id = "herdr.collie"\nversion = "${current.slice(1)}"\n`,
  };
  for (const [dir, marker] of Object.entries(versions)) {
    seed[`${VERSIONS}/${dir}/bin/collie`] = "BINARY";
    if (marker !== null) {
      seed[`${VERSIONS}/${dir}/.collie-build`] = JSON.stringify({ version: marker, commit: "abc1234" });
    }
  }
  const files = fakeFiles(seed);
  const link = fakeLinkFs({ [CURRENT]: { kind: "symlink", target: `versions/${current}` } });
  const health = healthNet(over.health, STAGED_TARGET);
  const h: Harness = {
    io,
    exec,
    files,
    link,
    restarts: 0,
    deps: {
      ctx: context({}, { root }),
      io,
      exec,
      files,
      link,
      net: { ...deadNet, getJson: (url) => (url.includes("/api/health") ? health() : deadNet.getJson(url)) },
      host: hostFor("linux"),
      arch: "x64",
      restart: () => {
        h.restarts++;
        return Promise.resolve(EXIT.OK);
      },
      ...clock(),
    },
  };
  return h;
}

describe("the staged checkout path", () => {
  test("stages the release as a git worktree, builds inside it, then flips `current` with one rename", async () => {
    const h = legacyClone();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    // The tag is FETCHED and STORED, then a worktree of it is added beside the running install.
    expect(gitRuns(h.exec)).toContain(`${GIT} fetch ${TAG_REMOTE} +refs/tags/v0.32.0:refs/tags/v0.32.0`);
    expect(gitRuns(h.exec)).toContain(
      `${GIT} worktree add --detach --force ${WT("v0.32.0")} refs/tags/v0.32.0`,
    );
    // The build runs INSIDE the worktree, from the source that was just checked out there.
    expect(h.exec.calls).toContain(`${WT("v0.32.0")}$ PATH=/fake:$PATH /fake/bun ${WT("v0.32.0")}/cli/main.ts build`);
    // The marker is the build's last act…
    expect(JSON.parse(h.files.read(`${WT("v0.32.0")}/.collie-build`) ?? "{}")).toEqual({
      version: "0.32.0",
      commit: "b2peeled",
    });
    // …and then this process hands off: nothing is flipped and nothing is restarted here.
    expect(h.link.ops).toEqual([]);
    expect(h.restarts).toBe(0);
    expect(h.io.stdout.join("\n")).toContain("Watch it with: collie update --status");
  });

  test("the runner flips `current` with the one rename, restarts through it, and re-links Herdr", async () => {
    const h = legacyClone();
    // The staging half already ran: a built worktree carrying the marker its build wrote LAST.
    h.files.write(`${WT("v0.32.0")}/.collie-build`, JSON.stringify({ version: "0.32.0", commit: "b2peeled" }));
    h.files.entries.set(`${CURRENT}/bin/collie`, { text: "NEW BINARY" });
    expect(
      await runner(h, { to: "v0.32.0", from: null, version: "0.32.0", commit: "b2peeled", kind: "checkout" }),
    ).toBe(EXIT.OK);
    // The swap is the one rename the binary path already makes.
    expect(h.link.ops).toContain(`symlink versions/v0.32.0 ${CLONE}/.current.new`);
    expect(h.files.ops).toContain(`mv ${CLONE}/.current.new ${CURRENT}`);
    // The restart goes through the name that was just switched, never through this old process.
    expect(h.exec.calls).toContain(`${CLONE}$ ${CURRENT}/bin/collie restart`);
    expect(h.restarts).toBe(0);
    expect(h.exec.calls).toContain(`herdr plugin link ${CURRENT}`);
    expect(h.io.stdout.join("\n")).toContain("✓ updated to 0.32.0");
  });

  test("migrates a legacy in-place checkout with no manual step, and says it has no rollback target", async () => {
    const h = legacyClone();
    // The name on PATH was published at the clone's own binary before the migration (ADR 0021).
    // A link target is compared as a string against the path the code built (from the context's root and
    // the harness host), so it is spelled that way.
    h.link.entries.set(`${HOME}/.local/bin/collie`, { kind: "symlink", target: collieBinary(h.deps.ctx.root, h.deps.host) });
    // The flip is what makes this path resolve; the fake filesystem is flat, so it is seeded. `link`
    // names the binary by the harness host's spelling (the pinned Linux host: `collie`), so that is the file it looks for.
    h.files.entries.set(`${CURRENT}/bin/collie`, { text: "NEW BINARY" });
    h.files.entries.set(collieBinary(CURRENT, hostFor("linux")), { text: "NEW BINARY" });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const said = h.io.stdout.join("\n");
    // The layout is spelled by the injected host (the harness pins Linux), not by the machine's `join`.
    expect(said).toContain(`${VERSIONS} and ${CURRENT} are created now`);
    // Nothing to fall back to yet, and the transcript says exactly that rather than implying one.
    expect(said).toContain("nothing to roll back to yet");
    // The pointer follows the flip — and the flip is the RUNNER's, so the republish is too.
    h.files.write(`${WT("v0.32.0")}/.collie-build`, JSON.stringify({ version: "0.32.0", commit: "b2peeled" }));
    expect(
      await runner(h, { to: "v0.32.0", from: null, version: "0.32.0", commit: "b2peeled", kind: "checkout" }),
    ).toBe(EXIT.OK);
    expect(h.link.ops).toContain(`symlink ${posixKey(collieBinary(CURRENT, hostFor("linux")))} ${HOME}/.local/bin/collie`);
    // And Herdr is re-registered at `current`, so a plugin action runs whatever is live.
    expect(h.exec.calls).toContain(`herdr plugin link ${CURRENT}`);
  });

  test("a build fail leaves `current` where it was, names the stage, and takes the worktree away", async () => {
    const h = legacyClone({ answers: [[`${WT("v0.32.0")}$ PATH=/fake:$PATH /fake/bun`, { code: 1 }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("stopped at the BUILD stage");
    expect(h.io.stderr.join("\n")).toContain("`current` never moved");
    // Nothing was ever pointed at the half-built version…
    expect(h.link.ops).toEqual([]);
    expect(h.files.read(`${WT("v0.32.0")}/.collie-build`)).toBeNull();
    // …and both halves of the worktree go, directory and administrative record together.
    expect(h.files.ops).toContain(`rm -rf ${WT("v0.32.0")}`);
    expect(h.exec.calls).toContain(`${GIT} worktree prune`);
  });

  test("a Bun only off PATH still builds the stage, by its absolute path and on the child's PATH", async () => {
    // #169's other half. The preflight already resolves Bun through the candidate list, so a Herdr
    // action with no login shell reports GREEN — and the verb has to run the SAME Bun, or the
    // operator is told the update can proceed by a check the update then contradicts.
    const h = legacyClone({
      absent: ["bun"],
      answers: [[`${HOME}/.bun/bin/bun --version`, { stdout: "1.4.4\n" }]],
    });
    h.files.entries.set(`${HOME}/.bun/bin/bun`, { text: "" });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    // The directory rides along at the FRONT of the child's PATH, and that half is not decoration.
    // A phone-started update runs in a transient systemd user unit with no operator PATH, and
    // `bun cli/main.ts build` shells out to `bunx tsc` — found by NAME or not at all. A lab run on a
    // host whose Bun lives only in `~/.bun/bin` advanced the checkout and then died there:
    // `bunx: command not found`, exit 127, with no binary and no `web/dist` to show for it.
    expect(h.exec.calls).toContain(
      `${WT("v0.32.0")}$ PATH=${HOME}/.bun/bin:$PATH ${HOME}/.bun/bin/bun ${WT("v0.32.0")}/cli/main.ts build`,
    );
  });

  test("the refusal is kept for the one case that earns it: nothing resolves anywhere", async () => {
    // Same fixture as above minus the file — so what the guard reads is `resolveTool`'s null, never
    // a bare `which` that a candidate would have answered.
    const h = legacyClone({ absent: ["bun"] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("bun is not installed");
    expect(h.io.stderr.join("\n")).toContain("nothing was changed");
    expect(gitRuns(h.exec).join("\n")).not.toContain("worktree add");
  });

  test("a fetch that fails stops before any worktree is added", async () => {
    const h = legacyClone({ answers: [[`${ROOT}$ git -C ${ROOT} fetch ${TAG_REMOTE} +refs/tags`, { code: 1 }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("stopped at the FETCH stage");
    expect(gitRuns(h.exec).join("\n")).not.toContain("worktree add");
  });

  test("a staged update that hands off is not reported as nothing to take", async () => {
    const h = legacyClone();
    let told = 0;
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ })).toBe(EXIT.OK);
    expect(told).toBe(0);
  });

  test("prune after health, never during staging: an update removes no version directory", async () => {
    // Pruning here would destroy the rollback target of the very update that may need it. The order
    // is stage, flip, restart, health passes (spec 04), THEN prune.
    const h = legacyClone();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.files.ops.filter((o) => o.startsWith(`rm -rf ${VERSIONS}`))).toEqual([]);
  });

  test("a staged install that is already current stages nothing at all", async () => {
    const h = stagedHarness({ answers: [[`git -C ${WT("v1.0.0")} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }]] });
    let told = 0;
    // The hook is how a lead's `crew update` tells "nothing to take" from "handed off": same exit code.
    expect(await cmdUpdate({ ...h.deps, nothingToTake: () => void told++ })).toBe(EXIT.OK);
    expect(told).toBe(1);
    expect(h.io.stdout.join("\n")).toContain("already current");
    expect(h.exec.calls.join("\n")).not.toContain("worktree add");
    expect(h.link.ops).toEqual([]);
  });

  test("an update that finds its target already staged closes the record it opened", async () => {
    // The `current` branch above is decided from the manifest of the version we are RUNNING. This
    // one is reached when that manifest reads behind while `current` already points at the target —
    // an operator running the old binary by hand right after the phone's update flipped `current`
    // (2026-09-16, a 1.9.0 `bin/collie update` beside a live 1.9.1). `beginStaging` has already
    // written `staging` by then, the branch returns EXIT.OK, and `withStagingRecord` only aborts
    // on failure — so the record sat at `staging` with a pid that had exited, and the phone read
    // "interrupted" about an install that was fine.
    // Decided before the Bun probe and before the record opens: the harness answers no probe, and a
    // probe that ran would fail this run.
    const h = stagedHarness({ answers: [[`git -C ${WT("v1.0.0")} ls-remote --tags ${TAG_REMOTE}`, { stdout: LS_REMOTE }]] });
    h.files.write(`${WT("v1.0.0")}/herdr-plugin.toml`, `id = "herdr.collie"\nversion = "0.32.0"\n`);
    expect(await cmdUpdate(h.deps, ["--major"])).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("already current — v1.0.0 is staged");
    // No record at all: nothing was staged, so there is nothing for a phone to read as failed or
    // interrupted, and no Bun was asked for.
    expect(h.files.read(RUN_FILE)).toBeNull();
    expect(h.exec.calls.join("\n")).not.toContain("--version");
    expect(h.exec.calls.join("\n")).not.toContain("worktree add");
  });

  test("retention keeps `current` plus the two newest previous versions", () => {
    const h = stagedHarness({
      versions: { "v0.7.0": "0.7.0", "v0.8.0": "0.8.0", "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" },
    });
    expect(pruneVersions(h.deps, checkoutLayout(CLONE))).toEqual(["v0.7.0"]);
    expect(h.files.ops).toContain(`rm -rf ${VERSIONS}/v0.7.0`);
    // The administrative half runs wherever a worktree directory is removed.
    expect(h.exec.calls).toContain(`git -C ${WT("v1.0.0")} worktree prune`);
    // …and the two newest previous ones are still there, with `current` untouched.
    expect(h.files.exists(`${VERSIONS}/v0.8.0`)).toBe(true);
    expect(h.files.exists(`${VERSIONS}/v1.0.0`)).toBe(true);
  });

  test("retention counts `current` itself — keep 1 leaves exactly the live version", () => {
    const h = stagedHarness({
      versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" },
    });
    expect(pruneVersions(h.deps, checkoutLayout(CLONE), 1)).toEqual(["v0.9.0"]);
    expect(h.files.exists(`${VERSIONS}/v1.0.0`)).toBe(true);
  });
});

describe("collie update --rollback on a staged checkout", () => {
  test("flips `current` back to the newest retained previous version", async () => {
    const h = stagedHarness({ versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" } });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(h.link.ops).toContain(`symlink versions/v0.9.0 ${CLONE}/.current.new`);
    expect(h.files.ops).toContain(`mv ${CLONE}/.current.new ${CURRENT}`);
    expect(h.exec.calls).toContain(`${CLONE}$ ${CURRENT}/bin/collie restart`);
    expect(h.io.stdout.join("\n")).toContain("✓ rolled back to 0.9.0");
    // Never collects: the version rolled away from is the one most likely to be wanted back.
    expect(h.files.ops.join("\n")).not.toContain("rm -rf");
  });

  test("with nothing retained it says so rather than doing something", async () => {
    const h = stagedHarness();
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("nothing to roll back to");
    expect(h.io.stderr.join("\n")).toContain("the only complete version this checkout");
    expect(h.link.ops).toEqual([]);
  });

  test("the flip refuses a version whose build marker is missing", async () => {
    // A killed build, a full disk, a half-copied directory: the marker is the evidence, and without
    // it the version is not a rollback candidate at all.
    const h = stagedHarness({ versions: { "v0.9.0": null, "v1.0.0": "1.0.0" } });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("nothing to roll back to");
    expect(h.link.ops).toEqual([]);
  });

  test("the flip refuses a marker that names another version, and names the mismatch", async () => {
    const h = stagedHarness({ versions: { "v0.9.0": "0.8.0", "v1.0.0": "1.0.0" } });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("names 0.8.0, not 0.9.0");
    expect(h.link.ops).toEqual([]);
  });

  test("from the phone (--run-id) it becomes a detached rollback run over the same target", async () => {
    const h = stagedHarness({ versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" } });
    expect(await cmdUpdate(h.deps, ["--rollback", "--run-id", "r-8"])).toBe(EXIT.OK);
    expect(h.link.ops).toEqual([]);
    expect(parseUpdateRun(h.files.read(`${STATE}/update.json`))).toMatchObject({
      state: "staging",
      from: "v1.0.0",
      to: "v0.9.0",
      runId: "r-8",
      action: "rollback",
    });
    const argv = h.exec.ran[0]?.command ?? [];
    expect(argv).toContain("--rollback");
    expect(argv.slice(argv.indexOf("--commit"), argv.indexOf("--commit") + 2)).toEqual(["--commit", "abc1234"]);
  });

  test("a rollback that does not come up is rolled FORWARD again", async () => {
    const h = stagedHarness({
      versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" },
      answers: [[`${CLONE}$ ${CURRENT}/bin/collie restart`, { code: 1 }]],
    });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("rolled forward to v1.0.0 again");
    expect(h.link.ops.filter((o) => o.startsWith("symlink")).length).toBe(2);
  });
});

// ── The detached updater (M15/04) ────────────────────────────────────────────
// The machine is a pure reducer over injected effects, so everything below runs with no systemd, no
// service, no network and no clock. The two cases that get discovered in production otherwise — the
// updater dying mid-flight, and a reader arriving at a stale marker — are pinned by name.

const RUN_FILE = `${STATE}/update.json`;
const LOCK_FILE = `${STATE}/update.lock`;

describe("the update reducer", () => {
  const t0 = 1_000;
  const begun = reduce(idleRun(t0), { kind: "begin", from: "v1.0.0", to: "v1.1.0", pid: 7 }, t0);

  test("the reducer walks idle → preflight → staging → restarting → verifying → done", () => {
    let run = begun;
    expect(run.state).toBe("preflight");
    run = reduce(run, { kind: "stage" }, t0 + 1);
    expect(run.state).toBe("staging");
    run = reduce(run, { kind: "restart" }, t0 + 2);
    expect(run.state).toBe("restarting");
    run = reduce(run, { kind: "verify" }, t0 + 3);
    expect(run.state).toBe("verifying");
    run = reduce(run, { kind: "pass" }, t0 + 4);
    expect(run.state).toBe("done");
    // Every transition stamps `updatedAt` and none of them moves `startedAt`.
    expect(run.startedAt).toBe(t0);
    expect(run.updatedAt).toBe(t0 + 4);
    expect(run.attempt).toBe(0);
  });

  test("the reducer allows exactly one rollback, and the second failure is stuck", () => {
    const verifying = reduce(
      reduce(reduce(begun, { kind: "stage" }, t0), { kind: "restart" }, t0),
      { kind: "verify" },
      t0,
    );
    const fail = { kind: "fail", reason: "no answer", logTail: "boom", recovery: "run me" } as const;
    // First failure: back into `restarting` — that IS the rollback restart, and the counter moves.
    const rolling = reduce(verifying, { ...fail, rollbackTo: "v1.0.0" }, t0 + 1);
    expect(rolling.state).toBe("restarting");
    expect(rolling.attempt).toBe(1);
    // The rollback's own health check passing is `rolled-back`, never `done`.
    const back = reduce(reduce(rolling, { kind: "verify" }, t0 + 2), { kind: "pass" }, t0 + 3);
    expect(back.state).toBe("rolled-back");
    // A second failure is terminal, carries the tail and the recovery command, and restarts nothing.
    const second = reduce(reduce(rolling, { kind: "verify" }, t0 + 2), { ...fail, rollbackTo: "v1.0.0" }, t0 + 3);
    expect(second.state).toBe("stuck");
    expect(second.recovery).toBe("run me");
    expect(second.logTail).toBe("boom");
  });

  test("the reducer sends a first failure straight to stuck when there is nothing to roll back to", () => {
    const verifying = reduce(
      reduce(reduce(begun, { kind: "stage" }, t0), { kind: "restart" }, t0),
      { kind: "verify" },
      t0,
    );
    const only = reduce(
      verifying,
      { kind: "fail", reason: "no answer", logTail: "", recovery: "collie update", rollbackTo: null },
      t0 + 1,
    );
    expect(only.state).toBe("stuck");
  });

  test("the reducer refuses a transition it has no meaning for", () => {
    expect(() => reduce(idleRun(t0), { kind: "pass" }, t0)).toThrow("no transition for `pass` from `idle`");
    // A run already in flight cannot be begun a second time — that is the lock's job to prevent,
    // and the machine says so rather than silently restarting its own record.
    expect(() => reduce(begun, { kind: "begin", from: null, to: "x", pid: 1 }, t0)).toThrow();
  });

  test("the reducer interrupts any in-flight state, and no terminal one", () => {
    const staging = reduce(begun, { kind: "stage" }, t0);
    const gone = reduce(staging, { kind: "interrupt", reason: "the updater is gone" }, t0 + 1);
    expect(gone.state).toBe("interrupted");
    expect(gone.reason).toBe("the updater is gone");
    // A finished run cannot be interrupted — there is nobody left to interrupt.
    const done = reduce(reduce(reduce(staging, { kind: "restart" }, t0), { kind: "verify" }, t0), { kind: "pass" }, t0);
    expect(() => reduce(done, { kind: "interrupt", reason: "x" }, t0)).toThrow();
  });

  test("an aborted staging returns the reducer to idle, because nothing moved", () => {
    const staged = reduce(begun, { kind: "stage" }, t0);
    const stopped = reduce(staged, { kind: "abort", reason: "the build failed" }, t0 + 1);
    expect(stopped.state).toBe("idle");
    expect(stopped.reason).toBe("the build failed");
  });
});

describe("the update state file and its lock", () => {
  test("the state file is schema-versioned and written atomically, temp file then rename", async () => {
    const h = binaryHarness();
    await cmdUpdate(h.deps);
    expect(h.files.ops).toContain(`mv ${RUN_FILE}.tmp ${RUN_FILE}`);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.schema).toBe(UPDATE_RUN_SCHEMA);
    expect(run?.state).toBe("staging");
    expect(run?.to).toBe(NEW);
    // 0600: it names a pid and a path on a possibly shared host.
    expect(h.files.entries.get(RUN_FILE)?.mode).toBe(0o600);
  });

  test("a concurrent apply is refused by the pid-and-timestamp lock", async () => {
    const h = binaryHarness();
    h.files.write(LOCK_FILE, JSON.stringify({ pid: 999, at: 1_700_000_000_000 }));
    // The pid is in the process table, so the lock holds whatever its age.
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie _apply-update" : null);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("another update is in flight");
    expect(h.link.ops).toEqual([]);
  });

  test("a live in-flight record of another process stops a binary update before it stages anything", async () => {
    const h = binaryHarness();
    const record = reduce(
      reduce(idleRun(NOW), { kind: "begin", from: "1.0.0", to: NEW, pid: 999, runId: "r-1" }, NOW),
      { kind: "stage" },
      NOW,
    );
    h.files.write(RUN_FILE, `${JSON.stringify(record)}\n`);
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie update" : null);
    const before = h.files.ops.length;
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("This update does not start a second one. Wait for it to finish.");
    expect(h.files.ops.slice(before)).toEqual([]);
    expect(h.link.ops).toEqual([]);
    expect(h.exec.ran).toEqual([]);
    expect(JSON.parse(h.files.read(RUN_FILE) ?? "{}").pid).toBe(999);
  });

  test("a live in-flight record of another process stops a staged checkout update before it stages", async () => {
    const h = stagedHarness();
    const record = reduce(
      reduce(idleRun(NOW), { kind: "begin", from: "1.0.0", to: "1.1.0", pid: 999, runId: "r-1" }, NOW),
      { kind: "stage" },
      NOW,
    );
    h.files.write(RUN_FILE, `${JSON.stringify(record)}\n`);
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie update" : null);
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("This update does not start a second one. Wait for it to finish.");
    expect(h.exec.ran).toEqual([]);
    expect(JSON.parse(h.files.read(RUN_FILE) ?? "{}").pid).toBe(999);
  });

  test("a lock older than ten minutes whose updater is gone no longer blocks a retry", () => {
    const now = 2_000_000_000_000;
    const held = { pid: 999, at: now - STALE_AFTER_MS - 1 };
    expect(lockVerdict(held, now, true, STALE_AFTER_MS).ok).toBe(false);
    expect(lockVerdict(held, now, false, STALE_AFTER_MS).ok).toBe(true);
    // A YOUNG lock with a dead pid still holds: a retry must not race the tail of a finishing run.
    expect(lockVerdict({ pid: 999, at: now - 1_000 }, now, false, STALE_AFTER_MS).ok).toBe(false);
  });

  test("a live pid holds a lock 59 minutes old, and a lock 61 minutes old is a reused pid", () => {
    const now = 2_000_000_000_000;
    expect(lockVerdict({ pid: 999, at: now - 59 * 60_000 }, now, true, STALE_AFTER_MS).ok).toBe(false);
    expect(lockVerdict({ pid: 999, at: now - 61 * 60_000 }, now, true, STALE_AFTER_MS).ok).toBe(true);
  });

  test("the updater dies mid-flight: the stale marker reads as interrupted and the retry proceeds", async () => {
    const h = binaryHarness();
    // Well past the ten-minute rule on the fixture clock — the marker is old AND its pid is gone.
    const stale = 1_600_000_000_000;
    // A run left `verifying` by an updater that is no longer in the process table.
    h.files.write(
      RUN_FILE,
      JSON.stringify({ schema: 1, state: "verifying", from: "1.0.0", to: NEW, startedAt: stale, updatedAt: stale, pid: 999, attempt: 0 }),
    );
    h.files.write(LOCK_FILE, JSON.stringify({ pid: 999, at: stale }));
    expect(await cmdUpdate(h.deps, ["--status"])).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain("interrupted");
    // …and the lock it left behind does not block the next run.
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("staging");
  });
});

describe("the detached updater's health gate", () => {
  test("the health timeout defaults to 30 s and honours COLLIE_UPDATE_HEALTH_TIMEOUT_MS", () => {
    expect(healthTimeoutMs({})).toBe(30_000);
    expect(healthTimeoutMs({ COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "5000" })).toBe(5_000);
    // A value nobody can act on is the default, not a crash and not zero.
    expect(healthTimeoutMs({ COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "nonsense" })).toBe(30_000);
    expect(healthTimeoutMs({ COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "0" })).toBe(30_000);
  });

  test("a health timeout stops polling at the budget and rolls back", async () => {
    const h = binaryHarness({
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "3000" },
      // Down for the forward gate; the rollback only has to prove the old version is up.
      health: [{ down: true }, { down: true }, { down: true }, { down: true }, { version: "1.0.0" }],
    });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("rolled-back");
  });

  // `collie restart` may exit non-zero over a bridge that is merely slow (the Windows tier does, after
  // its own wait). The runner must neither trust that code nor skip its gate and its one rollback.
  test("a restart that exits non-zero still gets the health gate, and the one rollback", async () => {
    const restartFails: NonNullable<BinaryOptions["answers"]> = [
      [`${INST}$ ${INST}/current/bin/collie restart`, { code: 1 }],
    ];
    const late = binaryHarness({ answers: restartFails });
    expect(await runner(late, BINARY_APPLY)).toBe(EXIT.OK);
    // The scripted failure was the call actually made, so the gate below is what decided.
    expect(late.exec.calls).toContain(`${INST}$ ${INST}/current/bin/collie restart`);
    expect(parseUpdateRun(late.files.read(RUN_FILE))?.state).toBe("done");

    const dead = binaryHarness({
      answers: restartFails,
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" },
      health: [{ down: true }, { down: true }, { version: "1.0.0" }],
    });
    expect(await runner(dead, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(parseUpdateRun(dead.files.read(RUN_FILE))?.state).toBe("rolled-back");
    expect(dead.exec.calls.filter((c) => c.endsWith("current/bin/collie restart")).length).toBe(2);
  });

  // #410: a peer with no standby door serves only mutual TLS. Its gate reads the certificate on the
  // port and the runtime marker the bridge wrote at boot, against the moment `runApply` restarted it.
  describe("a crew peer with no standby door", () => {
    const peerHarness = (bootedAt: number) => {
      const h = binaryHarness({ env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" } });
      h.files.write(`${STATE}/crew-trust.json`, serializeTrustStore(peerStore()));
      h.files.write(crewRuntimePath(STATE), formatMarker(markerFor(peerStore(), bootedAt, FAKE_PID)));
      const own = new X509Certificate(peerStore().self.certPem).fingerprint256;
      h.deps = {
        ...h.deps,
        net: { ...h.deps.net, tlsCertificate: () => Promise.resolve({ ok: true as const, fingerprint256: own }) },
        exec: { ...h.exec, processLookup: () => ({ kind: "running" as const, command: "collie" }) },
      };
      return h;
    };

    test("passes on its own certificate and a marker written after the restart", async () => {
      const h = peerHarness(Number.MAX_SAFE_INTEGER);
      expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
      expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("done");
    });

    test("a marker older than the restart is the old process: the update does not pass", async () => {
      const h = peerHarness(0);
      expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
      const record = parseUpdateRun(h.files.read(RUN_FILE));
      expect(record?.state).toBe("stuck");
      expect(record?.reason).toContain("has not booted since the restart");
      // The forward restart, then the rollback's own.
      expect(h.exec.calls.filter((c) => c.endsWith("current/bin/collie restart")).length).toBe(2);
    });
  });

  test("a deposed peer answering health is not a success — it is rolled back like any other failure", async () => {
    const h = binaryHarness({
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" },
      health: [{ version: NEW, deposed: true }, { version: NEW, deposed: true }, { version: "1.0.0" }],
    });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("rolled-back");
    expect(run?.reason).toContain("DEPOSED");
  });

  test("a second failure after the rollback is stuck, with a recovery command and no third restart", async () => {
    const h = binaryHarness({ env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" }, health: [{ down: true }] });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("stuck");
    // The recovery command is a string the code built with `join`, so it carries the host's separators.
    expect(run?.recovery).toBe(`${collieBinary(join(INST, "versions", "1.0.0"), hostFor("linux"))} update --rollback`);
    // Two restarts and no more: forward, then the one rollback.
    expect(h.exec.calls.filter((c) => c.endsWith("current/bin/collie restart")).length).toBe(2);
    expect(h.io.stderr.join("\n")).toContain("Nothing will restart again");
  });

  test("a done run prunes and a rolled-back run does not — the prune is the success half only", async () => {
    const kept = binaryHarness({ others: ["0.9.0"] });
    expect(await runner(kept, BINARY_APPLY)).toBe(EXIT.OK);
    expect(kept.files.ops.join("\n")).toContain(`${INST}/.trash/0.9.0.`);

    const rolled = binaryHarness({
      others: ["0.9.0"],
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" },
      health: [{ version: "1.0.0" }],
    });
    expect(await runner(rolled, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(rolled.files.ops.join("\n")).not.toContain(`${INST}/.trash/0.9.0.`);
  });
});

describe("the detached updater's launch seam", () => {
  const base = { binary: "/inst/current/bin/collie", args: ["_apply-update", "--to", "1.1.0"], unit: "collie", stamp: "abc", env: {} };

  test("linux launches the runner with systemd-run --user --collect and a transient unit name", () => {
    const plan = launchPlan({ ...base, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(plan.kind).toBe("systemd-run");
    expect(plan.command.slice(0, 5)).toEqual(["systemd-run", "--user", "--collect", "--unit", "collie-update-abc"]);
    expect(plan.command.slice(5)).toEqual([base.binary, ...base.args]);
    // This tier has a manager to ask, so the handoff waits for its answer.
    expect(plan.confirms).toBe("manager");
  });

  test("macOS launches a setsid double-forked child instead — there is no systemd-run there", () => {
    const plan = launchPlan({ ...base, host: hostFor("darwin"), hasSystemdRun: false, hasSetsid: true });
    expect(plan.kind).toBe("setsid");
    expect(plan.command).toEqual(["setsid", base.binary, ...base.args]);
    // There is no manager to ask, and the child is the runner itself rather than a client of one.
    expect(plan.confirms).toBe("none");
  });

  test("linux with no systemd-run falls back to the same setsid child and says so", () => {
    const plan = launchPlan({ ...base, host: hostFor("linux"), hasSystemdRun: false, hasSetsid: true });
    expect(plan.kind).toBe("setsid");
    const bare = launchPlan({ ...base, host: hostFor("linux"), hasSystemdRun: false, hasSetsid: false });
    expect(bare.kind).toBe("fork");
    expect(bare.command).toEqual([base.binary, ...base.args]);
    expect(bare.note).toContain("neither systemd-run nor setsid");
    expect(plan.confirms).toBe("none");
    expect(bare.confirms).toBe("none");
  });

  // #754: a transient user unit starts with the USER MANAGER's environment, not the caller's. Without
  // `--setenv` the runner of a suffixed instance resolved the default one, restarted `collie.service`
  // and left `collie-core` on the old version with its record at `staging`.
  const coreEnv = {
    HOME: "/home/pat",
    COLLIE_INSTANCE: "core",
    COLLIE_MUX: "",
    COLLIE_STATE_DIR: "/home/pat/.local/state/collie-core",
    OPENROUTER_API_KEY: "x",
    GITHUB_TOKEN: "x",
  };

  test("the systemd-run tier hands the instance's identity to the runner, in list order, before the binary", () => {
    const plan = launchPlan({ ...base, unit: "collie-core", env: coreEnv, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(plan.command).toEqual([
      "systemd-run",
      "--user",
      "--collect",
      "--unit",
      "collie-core-update-abc",
      "--setenv=HOME=/home/pat",
      "--setenv=COLLIE_INSTANCE=core",
      "--setenv=COLLIE_STATE_DIR=/home/pat/.local/state/collie-core",
      base.binary,
      ...base.args,
    ]);
    // Narrow on purpose: a `--setenv` value is readable in `ps`, so a credential never rides it.
    expect(plan.command.join(" ")).not.toContain("OPENROUTER_API_KEY");
    expect(plan.command.join(" ")).not.toContain("GITHUB_TOKEN");
    // An empty value is skipped, never forwarded as `COLLIE_MUX=`.
    expect(plan.command.join(" ")).not.toContain("COLLIE_MUX");
  });

  test("an environment with none of the keys set adds no --setenv at all", () => {
    const plan = launchPlan({ ...base, env: { OPENROUTER_API_KEY: "x" }, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(plan.command).toEqual(["systemd-run", "--user", "--collect", "--unit", "collie-update-abc", base.binary, ...base.args]);
  });

  test("the setsid and fork tiers are unchanged: their child gets its environment from the spawn", () => {
    const setsid = launchPlan({ ...base, env: coreEnv, host: hostFor("darwin"), hasSystemdRun: false, hasSetsid: true });
    expect(setsid.command).toEqual(["setsid", base.binary, ...base.args]);
    const bare = launchPlan({ ...base, env: coreEnv, host: hostFor("linux"), hasSystemdRun: false, hasSetsid: false });
    expect(bare.command).toEqual([base.binary, ...base.args]);
  });

  test("the API runner and the handoff forward the same --setenv arguments for the same environment", () => {
    const env = { ...coreEnv, PATH: "/usr/bin", COLLIE_PORT: "8788", COLLIE_UPDATE_MIRROR: "http://127.0.0.1:47321" };
    const setenvOf = (command: readonly string[]): string[] => command.filter((part) => part.startsWith("--setenv="));
    const api = updateStartCommand({
      platform: "linux",
      binary: base.binary,
      major: false,
      stamp: "abc",
      hasSystemdRun: true,
      hasSetsid: true,
      mirror: mirrorValue(env),
      env,
    });
    const handoff = launchPlan({ ...base, env, host: hostFor("linux"), hasSystemdRun: true, hasSetsid: true });
    expect(setenvOf(handoff.command)).toEqual(setenvOf(api.command));
    expect(setenvOf(handoff.command)).toContain("--setenv=COLLIE_INSTANCE=core");
  });

  test("a handoff on a suffixed instance names that instance to its runner", async () => {
    const h = binaryHarness({ env: { COLLIE_INSTANCE: "core", OPENROUTER_API_KEY: "x" } });
    await cmdUpdate({ ...h.deps, ctx: { ...h.deps.ctx, instance: "collie-core" } });
    const command = h.exec.ran.at(-1)?.command ?? [];
    expect(command[0]).toBe("systemd-run");
    expect(command[4]?.startsWith("collie-core-update-")).toBe(true);
    expect(command.indexOf("--setenv=COLLIE_INSTANCE=core")).toBeGreaterThan(0);
    expect(command.indexOf("--setenv=COLLIE_INSTANCE=core")).toBeLessThan(command.indexOf(BINARY));
    expect(command.join(" ")).not.toContain("OPENROUTER_API_KEY");
  });

  test("the handoff spawns the runner detached and never flips anything itself", async () => {
    const h = binaryHarness();
    await cmdUpdate(h.deps);
    const client = h.exec.ran.at(-1);
    expect(client?.command[0]).toBe("systemd-run");
    expect(client?.command).toContain("_apply-update");
    // The binary THIS process is executing, not a path derived from the root.
    expect(client?.command).toContain(BINARY);
    // A narrow, named environment: no credential ever reaches a `--setenv` or a `ps` line.
    expect(Object.keys(client?.env ?? {})).not.toContain("COLLIE_VAPID_PRIVATE");
  });
});

describe("the handoff waits for the manager that will own the runner", () => {
  // The defect this closes (M20/15): `systemd-run` was fired and forgotten from inside a `.service`,
  // whose cgroup was torn down 4.8 ms later with the client still a member of it. The transient unit
  // was never created, the record sat at `staging` for the full ten minute staleness window, and the
  // runner log stayed 0 bytes. The fix is to read the client's exit code, which is the manager's own
  // answer to "does the runner exist" (ADR 0037).
  const ACCEPTED = "Running as unit: collie-update-mtsnsbxp.service; invocation ID: 9f2\n";
  const REFUSED = "Failed to start transient service unit: Unit collie-update-abc.service already exists.\n";
  /** The second tier, reached the way a container reaches it: the bus probe says no. */
  const NO_BUS: Scripted["answers"] = [["systemctl --user show-environment", { code: 1 }]];

  test("a manager that accepts the job leaves the record at staging and its own line in the log", async () => {
    const h = binaryHarness({ others: ["0.9.0"], logged: [["systemd-run", { stdout: ACCEPTED }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    const client = h.exec.ran[0];
    expect(client?.command[0]).toBe("systemd-run");
    // Bounded — the difference between a handoff that waits and a staging process that never exits.
    expect(client?.timeoutMs).toBe(HANDOFF_CONFIRM_MS);
    // The client's output goes where the runner's would have, so `--status` has something to show.
    expect(h.files.read(client?.logPath ?? "")).toContain("Running as unit");
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("staging");
    // Nothing was fired and forgotten: on this tier the client IS the launch.
    expect(h.exec.spawned).toEqual([]);
    expect(h.io.stdout.join("\n")).toContain("Watch it with: collie update --status");
  });

  test("a refused handoff aborts the run, releases the lock and quotes what the manager said", async () => {
    const h = binaryHarness({ others: ["0.9.0"], logged: [["systemd-run", { code: 1, stderr: REFUSED }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    // Not `staging`: the phone reads the abort within one poll instead of a live-looking run.
    expect(run?.state).toBe("idle");
    expect(run?.reason).toContain("systemd-run");
    expect(run?.reason).toContain("exit 1");
    // `exit 1` alone tells an operator nothing; the manager said why.
    expect(run?.reason).toContain("already exists");
    // The lock is gone, so the retry is on offer at once rather than in ten minutes.
    expect(h.files.read(LOCK_FILE)).toBeNull();
    expect(h.io.stderr.join("\n")).toContain("Apply it by hand");
    expect(h.link.ops).toEqual([]);
  });

  test("a manager's stderr line past 160 characters is capped, not quoted whole", async () => {
    const long = "x".repeat(400);
    const h = binaryHarness({ others: ["0.9.0"], logged: [["systemd-run", { code: 1, stderr: long }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    const complaint = run?.reason?.split(": ").at(-1) ?? "";
    expect(complaint.length).toBeLessThanOrEqual(161);
    expect(complaint.endsWith("…")).toBe(true);
  });

  test("a wedged manager is a timeout, not a wait without end", async () => {
    const h = binaryHarness({ others: ["0.9.0"], logged: [["systemd-run", { hang: true }]] });
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.reason).toContain("timeout");
    expect(h.files.read(LOCK_FILE)).toBeNull();
    expect(h.exec.ran[0]?.timeoutMs).toBe(HANDOFF_CONFIRM_MS);
  });

  test("a tier that cannot confirm refuses to launch from inside a service", async () => {
    const h = binaryHarness({ others: ["0.9.0"], answers: NO_BUS });
    h.files.write("/proc/self/cgroup", "0::/user.slice/user-1000.slice/user@1000.service/app.slice/collie.service\n");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.reason).toContain("collie.service");
    expect(run?.reason).toContain("needs the user manager");
    // The child on this tier is the whole runner, so launching it here would kill it mid-swap.
    expect(h.exec.spawned).toEqual([]);
    expect(h.files.read(LOCK_FILE)).toBeNull();
  });

  test("the same tier in a session scope detaches exactly as before", async () => {
    const h = binaryHarness({ others: ["0.9.0"], answers: NO_BUS });
    // An ssh shell. A scope has no main process, so nothing in it exiting tears the cgroup down.
    h.files.write("/proc/self/cgroup", "0::/user.slice/user-1000.slice/session-3.scope\n");
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.exec.spawned[0]?.command[0]).toBe("setsid");
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("staging");
  });
});

describe("the recorded log tail", () => {
  test("the log tail is bounded to the last 40 lines and scrubbed of credential-shaped text", () => {
    const noisy = [
      ...Array.from({ length: 60 }, (_, i) => `line ${i}`),
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
      "COLLIE_PACK_SECRET=hunter2",
      'token = "aaaabbbbccccdddd"',
    ].join("\n");
    const tail = scrubSecrets(boundTail(noisy));
    const lines = tail.split("\n");
    expect(lines.length).toBe(LOG_TAIL_LINES);
    // The oldest lines are the ones that went; the newest are the ones that say why it failed.
    expect(lines[0]).toBe("line 23");
    expect(tail).not.toContain("hunter2");
    expect(tail).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(tail).not.toContain("aaaabbbbccccdddd");
    expect(tail).toContain(REDACTED);
  });

  test("the log tail is capped in bytes as well as lines", () => {
    const huge = Array.from({ length: 10 }, () => "x".repeat(4_000)).join("\n");
    expect(boundTail(huge).length).toBeLessThanOrEqual(8 * 1024);
  });

  test("a stuck run records the log tail journalctl gave it", async () => {
    const h = binaryHarness({ env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "1000" }, health: [{ down: true }] });
    h.deps.exec = {
      ...h.deps.exec,
      capture: (tool, args, ms) =>
        tool === "journalctl"
          ? { code: 0, stdout: "collie.service: Failed with result 'exit-code'.\n", stderr: "", found: true }
          : h.exec.capture(tool, args, ms),
    };
    await runner(h, BINARY_APPLY);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.logTail).toContain("Failed with result");
  });
});

describe("collie update --to-tag", () => {
  // The pure resolver first: the four refusals and the one happy path, decided without an install.
  const TAGS = parseApiTags([
    { name: "v1.0.0", sha: "a" },
    { name: "v1.1.0", sha: "b" },
    { name: "v1.2.0-beta.1", sha: "c" },
    { name: "v2.0.0", sha: "d" },
  ]);

  test("to-tag pins the plan to that exact release, not to the highest one", () => {
    const plan = planToTag({ tags: TAGS, installed: "1.0.0", wanted: "v1.1.0" });
    expect(plan.kind).toBe("pinned");
    expect(plan.kind === "pinned" && plan.target.tag).toBe("v1.1.0");
    // The bare spelling resolves to the same tag: a caller composing argv writes one or the other.
    expect(planToTag({ tags: TAGS, installed: "1.0.0", wanted: "1.1.0" }).kind).toBe("pinned");
  });

  test("to-tag refuses a tag that does not exist upstream", () => {
    const plan = planToTag({ tags: TAGS, installed: "1.0.0", wanted: "v9.9.9" });
    expect(plan.kind).toBe("refused");
    expect(plan.kind === "refused" && plan.reason).toContain("no release tag");
  });

  test("to-tag refuses a prerelease", () => {
    const plan = planToTag({ tags: TAGS, installed: "1.0.0", wanted: "v1.2.0-beta.1" });
    expect(plan.kind === "refused" && plan.reason).toContain("prerelease");
  });

  test("to-tag refuses a tag that is not higher than the installed version", () => {
    const plan = planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.0.0" });
    expect(plan.kind === "refused" && plan.reason).toContain("never downgrades");
    // Equal is refused too. There is no "re-install this version" spelling here.
    expect(planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.1.0" }).kind).toBe("refused");
  });

  test("to-tag refuses a major crossing", () => {
    const plan = planToTag({ tags: TAGS, installed: "1.0.0", wanted: "v2.0.0" });
    expect(plan.kind === "refused" && plan.reason).toContain("crosses a major");
  });

  test("to-tag reads both spellings off the argv and blank is absent", () => {
    expect(wantsToTag(["update", "--to-tag", "v1.1.0"])).toBe("v1.1.0");
    expect(wantsToTag(["update", "--to-tag=v1.1.0"])).toBe("v1.1.0");
    expect(wantsToTag(["update"])).toBeNull();
    expect(wantsToTag(["update", "--to-tag"])).toBeNull();
    // `--to` is the detached runner's own flag and is NOT read as a target tag.
    expect(wantsToTag(["_apply-update", "--to", "1.1.0"])).toBeNull();
  });

  test("to-tag on a binary install takes the named release", async () => {
    const h = binaryHarness();
    expect(await cmdUpdate(h.deps, ["--to-tag", `v${NEW}`])).toBe(EXIT.OK);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.to).toBe(NEW);
  });

  test("to-tag on a binary install refuses a tag the remote does not publish", async () => {
    const h = binaryHarness();
    expect(await cmdUpdate(h.deps, ["--to-tag", "v9.9.9"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("no release tag");
    // Nothing was staged: a refusal happens before any download.
    expect(h.files.read(RUN_FILE)).toBeNull();
  });
});

describe("the detached updater argv", () => {
  test("detached updater argv keeps `--to`, and the follow flags never reach it", () => {
    const argv = applyArgv({
      to: "v1.1.0",
      from: "v1.0.0",
      version: "1.1.0",
      commit: "abc1234",
      kind: "checkout",
      handoff: 42,
    });
    // `--to` is the RUNNER's own internal argv and is untouched by M16/04. `--to-tag` is a different
    // flag on a different verb, and the two must never be read for one another.
    expect(argv).toContain("--to");
    expect(argv).not.toContain("--to-tag");
    expect(argv).not.toContain("--run-id");
    // The run id reaches the runner through the RECORD it picks up off disk, not through this argv.
    expect(parseApplyArgs(argv)).toEqual({
      to: "v1.1.0",
      from: "v1.0.0",
      version: "1.1.0",
      commit: "abc1234",
      kind: "checkout",
      handoff: 42,
    });
  });
});

describe("the update run id", () => {
  test("run id rides the record when the caller names one, and is absent when it does not", async () => {
    const withId = binaryHarness();
    expect(await cmdUpdate(withId.deps, ["--run-id", "r-42"])).toBe(EXIT.OK);
    expect(parseUpdateRun(withId.files.read(RUN_FILE))?.runId).toBe("r-42");

    const without = binaryHarness();
    expect(await cmdUpdate(without.deps)).toBe(EXIT.OK);
    expect(parseUpdateRun(without.files.read(RUN_FILE))?.runId).toBeUndefined();
  });

  test("run id reads both spellings and never picks up the runner's own --to", () => {
    expect(wantsRunId(["update", "--run-id", "r-1"])).toBe("r-1");
    expect(wantsRunId(["update", "--run-id=r-1"])).toBe("r-1");
    expect(wantsRunId(["update", "--to-tag", "v1.1.0"])).toBeNull();
  });
});

// ── The install `update` must decline ────────────────────────────────────────
// A package manager laid this Collie down in a folder it owns. Declining is the correct outcome,
// not a diagnosis failure — and it has to READ that way, because the shape used to fall out as
// `unknown` and tell operators their packaged install was unrecognisable.

describe("cmdUpdate — a folder a package manager owns", () => {
  /** A root with a marker, no `.git`, and outside `$HOME` — `/opt/collie`, the fake's own root. */
  function packaged() {
    return harness({ answers: [[`${GIT} rev-parse --show-prefix`, { code: 128 }]], installed: "1.5.2" });
  }

  test("it refuses, and never reaches git, bun or the network", async () => {
    const h = packaged();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
    expect(h.exec.calls.some((c) => c.includes("ls-remote"))).toBe(false);
    expect(h.exec.calls.some((c) => c.includes("bun"))).toBe(false);
    expect(h.restarts).toBe(0);
  });

  test("it names the root and the boundary, and does not diagnose a fault", async () => {
    const h = packaged();
    await cmdUpdate(h.deps);
    const said = h.io.stderr.join("\n");
    expect(said).toContain(ROOT);
    expect(said).toContain("updates come from your package manager");
    // The old wording for this shape. Printing it here is the bug the kind exists to fix.
    expect(said).not.toContain("cannot tell how this Collie was installed");
    expect(said).not.toContain("herdr plugin install");
  });

  test("a root whose prefix names a manager gets the command; one nobody knows gets none", async () => {
    // `/opt/collie` is where `collie-bin` installs, so the command is named. A root no manager
    // claims gets the boundary and stops, rather than a command the operator cannot run.
    const h = packaged();
    await cmdUpdate(h.deps);
    expect(h.io.stderr.join("\n")).toContain("Take the new version with: sudo pacman -Syu collie-bin");

    const nameless = "/srv/collie";
    const u = harness({ answers: [[`git -C ${nameless} rev-parse --show-prefix`, { code: 128 }]], installed: "1.5.2" });
    u.files.entries.set(`${nameless}/herdr-plugin.toml`, { text: 'version = "1.5.2"\n' });
    expect(await cmdUpdate({ ...u.deps, ctx: { ...u.deps.ctx, root: nameless } })).toBe(EXIT.FAIL);
    expect(u.io.stderr.join("\n")).toContain("updates come from your package manager");
    expect(u.io.stderr.join("\n")).not.toContain("Take the new version with:");
  });

  test("`--rollback` gets this boundary too, not the checkout lecture", async () => {
    // `--rollback` is dispatched above the kind fork, so before this it fell through to three
    // sentences about `versions/` layouts and `git checkout v<version>` — none of which exist here.
    const h = packaged();
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.FAIL);
    const said = h.io.stderr.join("\n");
    expect(said).toContain("updates come from your package manager");
    expect(said).not.toContain("git checkout");
    expect(said).not.toContain("ADR 0006");
  });

  test("a writable, user-owned root INSIDE $HOME still reports the unknown it really is", async () => {
    // The near-miss the predicate must keep refusing to claim: all three of clause 4's disjuncts are
    // false here, so a tarball someone unpacked into their own home is still `loose-binary`.
    const inHome = `${HOME}/collie`;
    const h = harness({ answers: [[`git -C ${inHome} rev-parse --show-prefix`, { code: 128 }]] });
    h.files.entries.set(`${inHome}/herdr-plugin.toml`, { text: 'version = "1.5.2"\n' });
    const deps = { ...h.deps, ctx: { ...h.deps.ctx, root: inHome } };
    expect(await cmdUpdate(deps)).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("cannot tell how this Collie was installed");
  });
});

// ── Staging reports itself while it builds (M20/10) ─────────────────────────
//
// The fetch and the build are the longest window of an update and were the one window with nothing
// on the wire: `handOff` wrote the first record AFTER they finished, so the phone showed "Starting…"
// and then "Still starting. The host has not reported the run yet." over the part that takes the
// time.

describe("staging reports itself while it builds", () => {
  const RUN = "r-staging";

  test("a run record and a progress line exist BEFORE the build ends, on the binary path", async () => {
    const h = binaryHarness({});
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.OK);

    // The record is written at the top of the window, not at the bottom. It is the SAME `staging`
    // state the wire already carries, so no reader needs a new word — it simply arrives earlier.
    const ops = h.files.ops.join("\n");
    expect(ops).toContain(`${STATE}/update.json`);

    const log = h.files.read(stagingLogPath(STATE, RUN));
    expect(log).not.toBeNull();
    // Whole lines, and the steps in the order they happened.
    expect(log!.endsWith("\n")).toBe(true);
    const lines = log!.trimEnd().split("\n");
    expect(lines[0]).toContain("fetching");
    expect(lines.some((l) => l.includes("unpacking"))).toBe(true);
    expect(lines.some((l) => l.includes("runs here"))).toBe(true);

    // And the bridge's own reader gets whole lines out of what the CLI just wrote. Both sides of the
    // seam, in one assertion: a writer that changed shape would fail here rather than in production.
    expect(tailOf(log!)).toBe(lines.join("\n"));
  });

  test("the progress file is written BEFORE any launcher runs, so no tier can miss it", async () => {
    // The three-tier ladder — `systemd-run --user --collect`, then `setsid`, then a bare spawn —
    // launches the RUNNER, after staging is over. Only the first tier has a journal, its unit name
    // carries a stamp recorded nowhere, and `--collect` takes the unit away when it exits.
    //
    // So the progress file is not a launcher concern at all. It is written by the staging process
    // itself, and this asserts the ordering that makes all three tiers one case: every write is on
    // disk before anything is spawned. A test per tier would assert the same fact three times and
    // still not say why.
    const h = binaryHarness({ others: ["0.9.0"] });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.OK);
    expect(h.files.read(stagingLogPath(STATE, RUN))).not.toBeNull();
    // The path itself names no unit and no stamp — the two things a journal lookup would need and
    // the two things this install cannot recover.
    expect(stagingLogPath(STATE, RUN)).not.toContain("collie-api-update");

    // The second tier, reached the way a container reaches it, writes the same file.
    const noBus = binaryHarness({ answers: [["systemctl --user show-environment", { code: 1 }]] });
    expect(await cmdUpdate(noBus.deps, ["--run-id", RUN])).toBe(EXIT.OK);
    expect(noBus.exec.spawned[0]?.command[0]).toBe("setsid");
    expect(noBus.files.read(stagingLogPath(STATE, RUN))).not.toBeNull();
  });

  test("a staging that gives up puts the record back to idle instead of leaving a live-looking run", async () => {
    // The window opens at the FETCH, and the fetch is also the first thing that can fail. Every
    // failure below that line returns an exit code and writes nothing more, so without an explicit
    // close the record sits at `staging` until the staleness rule reports `interrupted` ten minutes
    // later — about a process that exited cleanly with the real diagnosis already on the terminal.
    // The phone reads that record as a live run and disables the button, so the retry is not on
    // offer either. `abort` is the state machine's own word for it.
    const h = binaryHarness({ manifestFailure: { status: 500, message: "HTTP 500" } });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("idle");
    // `to` survives the abort, which is the proof the `staging` record was written before the fetch
    // rather than never written at all.
    expect(run?.to).toBe(NEW);
    expect(run?.reason).toContain("staging");
    // Nothing was launched, so nothing is coming later to correct the record.
    expect(h.exec.spawned).toEqual([]);
  });

  describe("a tag whose release is not published yet (#503)", () => {
    // release.yml pushes the tag first and publishes the release last, and in between every asset
    // under the tag answers 404. The phone was offered the version in that window and printed only
    // "staging stopped before the new version was laid down" for the two updates it started.
    const LINE = `error: Collie ${NEW} is tagged, but its release is not published yet. Try again in a few minutes. Nothing was changed.`;

    test("a manifest 404 says the release is not out, and the phone reads the same words", async () => {
      const h = binaryHarness({ manifest: null });
      const fetched: string[] = [];
      h.deps.net = { ...h.deps.net, download: (url) => (fetched.push(url), Promise.reject(new Error("no download expected"))) };
      expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);

      const err = h.io.stderr.join("\n");
      expect(err).toContain(LINE);
      // Not the generic network sentence, which is what the operator and the phone had before.
      expect(err).not.toContain("failed (HTTP 404)");

      const run = parseUpdateRun(h.files.read(RUN_FILE));
      expect(run?.state).toBe("idle");
      expect(run?.to).toBe(NEW);
      expect(run?.reason).toBe(`${NEW} is not published yet, try again in a few minutes`);

      // Changed nothing, and fetched nothing.
      expect(fetched).toEqual([]);
      expect(h.link.ops).toEqual([]);
      expect(h.files.exists(`${INST}/versions/${NEW}`)).toBe(false);
      expect(currentTarget(h)).toBe(BROOT);
      expect(h.exec.spawned).toEqual([]);
    });

    test("it is the same on a plain run with no run id", async () => {
      const h = binaryHarness({ manifest: null });
      expect(await cmdUpdate(h.deps)).toBe(EXIT.FAIL);
      expect(h.io.stderr.join("\n")).toContain(LINE);
    });

    test("every other manifest failure keeps its own message and the generic reason", async () => {
      for (const [failure, line] of [
        [{ status: 500, message: "HTTP 500" }, `error: the release manifest for ${NEW} failed (HTTP 500). Nothing was changed.`],
        [{ status: 403, message: "HTTP 403" }, "GitHub rate-limited the release manifest for"],
        [{ status: null, message: "connection refused" }, "could not reach github.com"],
      ] as const) {
        const h = binaryHarness({ manifestFailure: failure });
        expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
        const err = h.io.stderr.join("\n");
        expect(err).toContain(line);
        expect(err).not.toContain("not published yet");
        const run = parseUpdateRun(h.files.read(RUN_FILE));
        expect(run?.reason).toBe("staging stopped before the new version was laid down");
      }
    });
  });

  test("a download that stalled says so, and does not claim github.com was unreachable (#613)", async () => {
    const message = "stalled: no data for 60 s after 12.3 MB of 57.3 MB";
    const h = binaryHarness({ downloadFailure: { status: null, kind: "stall", message } });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain(`error: downloading collie-${NEW}-linux-x64.tar.gz ${message}. Nothing was changed.`);
    expect(err).not.toContain("could not reach");
    expect(h.files.exists(`${INST}/versions/${NEW}`)).toBe(false);
  });

  test("a download that passed the total cap says so, and not 'could not reach' (#613)", async () => {
    const message = "took longer than 30 min (20.0 MB of 57.3 MB)";
    const h = binaryHarness({ downloadFailure: { status: null, kind: "slow", message } });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    const err = h.io.stderr.join("\n");
    expect(err).toContain(`error: downloading collie-${NEW}-linux-x64.tar.gz ${message}. Nothing was changed.`);
    expect(err).not.toContain("could not reach");
  });

  test("a second update beside a live one writes nothing: `update.json` keeps one writer", async () => {
    // `handOff` refuses a concurrent update, but it refuses at the END of staging — and this record
    // is written at the START of it. Two processes writing one file is the rule the whole update
    // wire rests on, so the lock is read before the window opens, not minutes after.
    const h = binaryHarness({});
    const at = 1_700_000_000_000;
    const live = {
      schema: UPDATE_RUN_SCHEMA,
      state: "restarting",
      from: "1.0.0",
      to: NEW,
      startedAt: at,
      updatedAt: at,
      pid: 999,
      attempt: 0,
    } as const;
    h.files.write(RUN_FILE, JSON.stringify(live));
    h.files.write(LOCK_FILE, JSON.stringify({ pid: 999, at }));
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie _apply-update" : null);

    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    // The live run's record is exactly as its own updater left it.
    expect(parseUpdateRun(h.files.read(RUN_FILE))).toEqual(live);
    // And no progress file was written beside it, nor the live run's own file removed under it.
    expect(h.files.ops.join("\n")).not.toContain("update-staging-");
  });

  test("a live run with no lock yet is still not written over: the lock alone does not cover the window", async () => {
    // The lock is TAKEN at `handOff`, i.e. at the end of staging. So two updates started inside one
    // staging window both read an unheld lock, and the lock check above lets both through. The
    // record on disk is the other half of the same question: an in-flight state another live process
    // wrote is that process's record, and `readUpdateRun` has already applied the staleness rule to
    // it, so a crashed updater does not block a retry for ever.
    //
    // This narrows the window rather than closing it. Whichever process reaches `handOff` first takes
    // the lock and the other is refused there, which is the pre-existing design and is unchanged.
    const h = binaryHarness({});
    const at = 1_700_000_000_000;
    const live = {
      schema: UPDATE_RUN_SCHEMA,
      state: "staging",
      from: "1.0.0",
      to: NEW,
      startedAt: at,
      updatedAt: at,
      pid: 999,
      attempt: 0,
    } as const;
    h.files.write(RUN_FILE, JSON.stringify(live));
    h.files.write(stagingLogPath(STATE, "r-live"), "fetching 1.2.3\n");
    h.deps.exec.processCommand = (pid) => (pid === 999 ? "collie _apply-update" : null);
    // No lock file at all — that is the whole point of this case.

    await cmdUpdate(h.deps, ["--run-id", RUN]);
    // This run opened no window: no progress file of its own, and the live run's file still there.
    expect(h.files.read(stagingLogPath(STATE, RUN))).toBeNull();
    expect(h.files.read(stagingLogPath(STATE, "r-live"))).not.toBeNull();
  });

  test("a run with no id writes no progress file, and stages exactly as before", async () => {
    // An operator running `collie update` in a terminal has no run id, so there is no name to key a
    // file to and nobody polling it. The record is still written early.
    const h = binaryHarness({});
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(h.files.ops.join("\n")).not.toContain("update-staging-");
    expect(JSON.parse(h.files.read(`${STATE}/update.json`) ?? "{}").state).toBe("staging");
  });
});

describe("#283: another install's collie runs under its own root", () => {
  // The updater a phone starts is a child of the service, and the service carries
  // `COLLIE_PLUGIN_ROOT` (the LaunchAgent and the unit both inject it). Every child that is a
  // DIFFERENT install's `collie` must start without it, or it takes this install's root for its own.
  const RUN = "r-283";
  const OWN_ROOT = { COLLIE_PLUGIN_ROOT: null };
  const overrideOf = (exec: FakeExec, suffix: string) => exec.overrides.find((o) => o.call.endsWith(suffix))?.env;

  test("the smoke of the laid candidate removes the inherited variable", async () => {
    const h = binaryHarness({ env: { COLLIE_PLUGIN_ROOT: BROOT } });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.OK);
    expect(overrideOf(h.exec, `/inst/versions/${NEW}/bin/collie version`)).toEqual(OWN_ROOT);
  });

  test("a candidate that answers with the wrong version ends the run idle, with the reason on it", async () => {
    const h = binaryHarness({ smoke: { pre: false } });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("idle");
    expect(run?.runId).toBe(RUN);
    expect(run?.reason).toBe("the new version did not start here (`collie version` answered boom, not 1.1.0)");
    // The phone's progress lines carry the same sentence: the last thing the staging log says.
    expect(h.files.read(stagingLogPath(STATE, RUN))).toContain("the new version did not start here");
    expect(h.io.stderr.join("\n")).toContain("answered boom, not 1.1.0");
  });

  test("a candidate that exits non-zero keeps its exit code and its own last line", async () => {
    const h = binaryHarness({
      smokeAnswer: { code: 1, stderr: "dyld[123]: Library not loaded: /usr/lib/libfoo.dylib\n  Reason: tried: nothing\n" },
    });
    expect(await cmdUpdate(h.deps, ["--run-id", RUN])).toBe(EXIT.FAIL);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run?.state).toBe("idle");
    expect(run?.reason).toBe("the new version did not start here (exit 1): dyld[123]: Library not loaded: /usr/lib/libfoo.dylib");
    // The whole tail goes to the staging log and the terminal; the record keeps the one line.
    expect(h.files.read(stagingLogPath(STATE, RUN))).toContain("dyld[123]: Library not loaded");
    expect(h.io.stderr.join("\n")).toContain("| dyld[123]: Library not loaded");
  });

  test("the reason is capped, like every other abort the phone prints", () => {
    const reason = smokeReason({ ok: false, why: "exit 1", headline: "x".repeat(400), tail: [] });
    expect(reason.length).toBeLessThanOrEqual(161);
    expect(reason.endsWith("…")).toBe(true);
  });

  test("the smoke runs the binary under the injected platform's name, `collie.exe` on Windows", () => {
    const exec = posixExec();
    expect(smoke({ exec, host: hostFor("win32") }, "/c", NEW).ok).toBe(false);
    expect(smoke({ exec, host: hostFor("linux") }, "/c", NEW).ok).toBe(false);
    expect(exec.calls).toEqual(["/c/bin/collie.exe version", "/c/bin/collie version"]);
  });

  test("a signal and a hang are named as such, not as an exit code", () => {
    const killed = smoke(
      { exec: posixExec({ answers: [["/c/bin/collie version", { code: 124, signal: "SIGKILL" }]] }), host: hostFor("linux") },
      "/c",
      NEW,
    );
    expect(killed.ok || smokeReason(killed)).toBe("the new version did not start here (killed by SIGKILL)");
    const hung = smoke(
      { exec: posixExec({ answers: [["/c/bin/collie version", { code: 124 }]] }), host: hostFor("linux") },
      "/c",
      NEW,
    );
    expect(hung.ok || smokeReason(hung)).toBe("the new version did not start here (no answer in 20s)");
  });

  test("the rollback's smoke removes it too", async () => {
    const h = binaryHarness({ others: ["0.9.0"], currentSays: "0.9.0", env: { COLLIE_PLUGIN_ROOT: BROOT } });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(overrideOf(h.exec, `${INST}/current/bin/collie version`)).toEqual(OWN_ROOT);
  });

  test("the runner's restart and hooks check through `current` remove it", async () => {
    const h = binaryHarness({ env: { COLLIE_PLUGIN_ROOT: BROOT } });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.OK);
    expect(overrideOf(h.exec, `${INST}/current/bin/collie hooks status --check`)).toEqual(OWN_ROOT);
    const staged = legacyClone();
    staged.files.write(`${WT("v0.32.0")}/.collie-build`, JSON.stringify({ version: "0.32.0", commit: "b2peeled" }));
    staged.files.entries.set(`${CURRENT}/bin/collie`, { text: "NEW BINARY" });
    expect(
      await runner(staged, { to: "v0.32.0", from: null, version: "0.32.0", commit: "b2peeled", kind: "checkout" }),
    ).toBe(EXIT.OK);
    expect(overrideOf(staged.exec, `${CURRENT}/bin/collie restart`)).toEqual(OWN_ROOT);
  });

  test("the staged build of the new source removes it, or it would build the running tree", async () => {
    const h = legacyClone();
    expect(await cmdUpdate(h.deps)).toBe(EXIT.OK);
    expect(overrideOf(h.exec, `${WT("v0.32.0")}/cli/main.ts build`)).toEqual(OWN_ROOT);
  });
});

describe("a source checkout on Windows (M43 spec 08)", () => {
  test("`collie update` refuses at once, with one sentence, and changes nothing on disk", async () => {
    for (const args of [[], ["--rollback"], ["--to-tag", "v0.32.0"], ["--major"]]) {
      const h = legacyClone();
      h.deps.host = hostFor("win32");
      expect(await cmdUpdate(h.deps, args)).toBe(EXIT.FAIL);
      expect(h.io.stderr).toEqual([`error: ${WINDOWS_CHECKOUT_SENTENCE}`]);
      expect(h.io.stdout).toEqual([]);
      expect(h.files.ops).toEqual([]);
      expect(h.link.ops).toEqual([]);
      expect(h.exec.ran).toEqual([]);
      expect(h.exec.spawned).toEqual([]);
      expect(h.exec.calls.some((c) => /fetch|worktree|ls-remote| build|install/.test(c))).toBe(false);
      expect(h.files.exists(`${STATE}/update.json`)).toBe(false);
      expect(h.restarts).toBe(0);
    }
  });

  test("the sentence is the one the operator reads, word for word", () => {
    expect(WINDOWS_CHECKOUT_SENTENCE).toBe(
      "On Windows, collie updates a release install. A source checkout is not supported for updates; install the release zip with install.ps1.",
    );
  });

  test("off Windows the same checkout is not refused", async () => {
    const h = legacyClone();
    await cmdUpdate(h.deps, []);
    expect(h.io.stderr.join("\n")).not.toContain("On Windows");
  });
});

describe("two release lines: Stable and Edge (M60 spec 01)", () => {
  const TAGS = parseApiTags([
    { name: "v1.0.0", sha: "a" },
    { name: "v1.1.0", sha: "b" },
    { name: "v1.2.0-edge.1", sha: "c" },
    { name: "v1.2.0-edge.2", sha: "d" },
    { name: "v1.2.0-beta.1", sha: "e" },
    { name: "v2.0.0", sha: "f" },
  ]);
  const LINE_FILE = `${STATE}/update-line.json`;
  const lineDoc = (line: "stable" | "edge", rejected: string[] = []) =>
    JSON.stringify({ schema: 1, line, rejected, changedAt: 1 });

  test("--to-tag takes an Edge tag only on an Edge machine", () => {
    const stable = planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.2.0-edge.1" });
    expect(stable.kind === "refused" && stable.reason).toContain("this machine is on the Stable line");
    const edge = planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.2.0-edge.1", line: "edge" });
    expect(edge.kind === "pinned" && edge.target.tag).toBe("v1.2.0-edge.1");
    // An old beta is still never a target, on either line.
    const beta = planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.2.0-beta.1", line: "edge" });
    expect(beta.kind === "refused" && beta.reason).toContain("prerelease");
  });

  test("--to-tag takes a LOWER tag only with --downgrade, and never across a major", () => {
    const plain = planToTag({ tags: TAGS, installed: "1.2.0-edge.2", wanted: "v1.1.0", line: "stable" });
    expect(plain.kind === "refused" && plain.reason).toContain("never downgrades without `--downgrade`");
    const down = planToTag({ tags: TAGS, installed: "1.2.0-edge.2", wanted: "v1.1.0", downgrade: true });
    expect(down.kind === "pinned" && down.target.tag).toBe("v1.1.0");
    // A crew member following its lead's rollback down to an Edge build it still may take.
    const edgeDown = planToTag({ tags: TAGS, installed: "1.2.0-edge.2", wanted: "v1.2.0-edge.1", downgrade: true });
    expect(edgeDown.kind).toBe("pinned");
    const crossing = planToTag({ tags: TAGS, installed: "2.0.0", wanted: "v1.1.0", downgrade: true });
    expect(crossing.kind === "refused" && crossing.reason).toContain("crosses a major");
    // Equal is nothing, with or without the flag.
    expect(planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.1.0", downgrade: true }).kind).toBe("refused");
  });

  test("a build this machine rolled back from is refused as a target, except as the way down", () => {
    const up = planToTag({ tags: TAGS, installed: "1.1.0", wanted: "v1.2.0-edge.2", line: "edge", rejected: ["1.2.0-edge.2"] });
    expect(up.kind === "refused" && up.reason).toContain("rolled back from");
    const plan = planUpdate({ tags: TAGS, installed: "1.1.0", head: "", crossMajor: false, line: "edge", rejected: ["1.2.0-edge.2"] });
    expect(plan.kind === "advance" && plan.target.tag).toBe("v1.2.0-edge.1");
  });

  test("planUpdate offers Edge builds on the Edge line, and only Stable releases on Stable", () => {
    const edge = planUpdate({ tags: TAGS, installed: "1.1.0", head: "", crossMajor: false, line: "edge" });
    expect(edge.kind === "advance" && edge.target.tag).toBe("v1.2.0-edge.2");
    const stable = planUpdate({ tags: TAGS, installed: "1.1.0", head: "", crossMajor: false });
    expect(stable.kind).toBe("current");
    // An Edge build on Stable rides no prerelease train: there is nothing above it to take.
    const ahead = planUpdate({ tags: TAGS, installed: "1.2.0-edge.1", head: "", crossMajor: false, line: "stable" });
    expect(ahead.kind).toBe("current");
  });

  test("the flags, and the line read from update-line.json with --line over it", () => {
    expect(wantsLine(["update", "--line", "edge"])).toBe("edge");
    expect(wantsLine(["update", "--line=stable"])).toBe("stable");
    expect(wantsLine(["update", "--line", "nightly"])).toBeNull();
    expect(wantsDowngrade(["update", "--downgrade"])).toBe(true);
    expect(wantsDowngrade(["update"])).toBe(false);
    const h = binaryHarness();
    expect(lineChoice(h.deps, [])).toEqual({ line: "stable", rejected: [], downgrade: false });
    h.files.write(LINE_FILE, lineDoc("edge", ["1.2.0-edge.2"]));
    expect(lineChoice(h.deps, [])).toEqual({ line: "edge", rejected: ["1.2.0-edge.2"], downgrade: false });
    expect(lineChoice(h.deps, ["--line", "stable", "--downgrade"])).toEqual({
      line: "stable",
      rejected: ["1.2.0-edge.2"],
      downgrade: true,
    });
  });

  test("a binary install on the Edge line takes the Edge build", async () => {
    const h = binaryHarness({ tags: apiTags("v1.0.0", "v1.1.0-edge.1") });
    h.files.write(LINE_FILE, lineDoc("edge"));
    await cmdUpdate(h.deps, []);
    // The fixture's payload answers as 1.1.0, so the smoke stops it; the target is what is asserted.
    expect(h.io.stdout.join("\n")).toContain("binary install: v1.1.0-edge.1 for linux-x64");
    // The same tags on Stable: nothing to take.
    const stable = binaryHarness({ tags: apiTags("v1.0.0", "v1.1.0-edge.1") });
    expect(await cmdUpdate(stable.deps, [])).toBe(EXIT.OK);
    expect(stable.io.stdout.join("\n")).not.toContain("v1.1.0-edge.1");
    expect(stable.files.read(RUN_FILE)).toBeNull();
  });

  test("Go back now flips to the kept Stable build: no download, no build, a switch run", async () => {
    const h = stagedHarness({ current: "v1.1.0-edge.2", versions: { "v1.0.1": "1.0.1", "v1.1.0-edge.2": "1.1.0-edge.2" } });
    expect(await cmdUpdate(h.deps, ["--to-tag", "v1.0.1", "--downgrade", "--run-id", "r-9"])).toBe(EXIT.OK);
    const run = parseUpdateRun(h.files.read(RUN_FILE));
    expect(run).toMatchObject({ state: "staging", from: "v1.1.0-edge.2", to: "v1.0.1", runId: "r-9", action: "switch" });
    const argv = h.exec.ran[0]?.command ?? [];
    expect(argv).toContain("--switch");
    expect(argv).not.toContain("--rollback");
    expect(h.exec.calls.join("\n")).not.toContain("worktree add");
    expect(h.exec.calls.join("\n")).not.toContain("ls-remote");
    expect(h.io.stdout.join("\n")).toContain("through the build this machine kept");
  });

  test("a kept build across a major is not a way down", async () => {
    const h = binaryHarness({ others: ["0.9.0"], tags: apiTags("v0.9.0", "v1.0.0") });
    expect(await cmdUpdate(h.deps, ["--to-tag", "v0.9.0", "--downgrade", "--run-id", "r-9"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("crosses a major");
  });

  test("without --downgrade the same tag is refused, as it always was", async () => {
    const h = binaryHarness({ others: ["0.9.0"], tags: apiTags("v0.9.0", "v1.0.0", "v1.1.0") });
    expect(await cmdUpdate(h.deps, ["--to-tag", "v0.9.0", "--run-id", "r-9"])).toBe(EXIT.FAIL);
    expect(h.io.stderr.join("\n")).toContain("never downgrades");
    expect(h.files.read(RUN_FILE)).toBeNull();
  });

  test("the runner reads --switch back, prunes nothing after it, and says it went back", async () => {
    const SWITCH_APPLY: Omit<ApplyArgs, "handoff"> = {
      to: "0.9.0",
      from: "1.0.0",
      version: "0.9.0",
      commit: "",
      kind: "binary",
      switch: true,
    };
    expect(parseApplyArgs(applyArgv({ ...SWITCH_APPLY, handoff: 42 }).slice(1))).toEqual({ ...SWITCH_APPLY, handoff: 42 });
    const h = binaryHarness({ others: ["0.9.0", "0.8.0"], health: [{ version: "0.9.0" }] });
    expect(await runner(h, SWITCH_APPLY)).toBe(EXIT.OK);
    expect(parseUpdateRun(h.files.read(RUN_FILE))).toMatchObject({ state: "done", to: "0.9.0", action: "switch" });
    expect(h.io.stdout.join("\n")).toContain("✓ went back to 0.9.0");
    expect(h.files.ops.join("\n")).not.toContain(".trash");
  });

  test("while on Edge the last Stable build is kept beside live and previous, outside the count", () => {
    const versions = {
      "v1.0.0": "1.0.0",
      "v1.0.1": "1.0.1",
      "v1.1.0-edge.0": "1.1.0-edge.0",
      "v1.1.0-edge.1": "1.1.0-edge.1",
      "v1.1.0-edge.2": "1.1.0-edge.2",
    };
    const h = stagedHarness({ current: "v1.1.0-edge.2", versions });
    expect(pruneVersions(h.deps, checkoutLayout(CLONE), 2).toSorted()).toEqual(["v1.0.0", "v1.1.0-edge.0"]);
    expect(h.files.exists(`${VERSIONS}/v1.0.1`)).toBe(true);
    expect(h.files.exists(`${VERSIONS}/v1.1.0-edge.1`)).toBe(true);
  });

  test("back on Stable, pruning is what it always was", () => {
    const h = stagedHarness({
      current: "v1.0.2",
      versions: { "v1.0.1": "1.0.1", "v1.1.0-edge.1": "1.1.0-edge.1", "v1.0.2": "1.0.2" },
    });
    // 1.1.0-edge.1 sorts above 1.0.2, so it is the newest other build and the one kept.
    expect(pruneVersions(h.deps, checkoutLayout(CLONE), 2)).toEqual(["v1.0.1"]);
  });

  test("a rollback off an Edge build puts the machine on Stable and rejects the build", async () => {
    const h = stagedHarness({ current: "v1.1.0-edge.2", versions: { "v1.0.1": "1.0.1", "v1.1.0-edge.2": "1.1.0-edge.2" } });
    h.files.write(LINE_FILE, lineDoc("edge"));
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    const record = parseUpdateLine(h.files.read(LINE_FILE));
    expect(record.line).toBe("stable");
    expect(record.rejected).toEqual(["1.1.0-edge.2"]);
    expect(h.io.stdout.join("\n")).toContain("on the Stable line again");
  });

  test("an Edge build that fails its health check is rejected; the line stays Edge (ADR 0110)", async () => {
    const edge = "1.1.0-edge.1";
    const h = binaryHarness({
      others: ["0.9.0", edge],
      env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "2000" },
      health: [{ version: "1.0.0" }],
    });
    h.files.write(LINE_FILE, lineDoc("edge"));
    expect(await runner(h, { ...BINARY_APPLY, to: edge, version: edge })).toBe(EXIT.FAIL);
    expect(parseUpdateRun(h.files.read(RUN_FILE))?.state).toBe("rolled-back");
    const record = parseUpdateLine(h.files.read(LINE_FILE));
    expect(record.line).toBe("edge");
    expect(record.rejected).toEqual([edge]);
    expect(h.io.stderr.join("\n")).toContain(`${edge} is marked as rolled back from and is not offered again.`);
  });

  test("a strict release that fails its health check is not rejected, and writes no line record", async () => {
    const h = binaryHarness({ others: ["0.9.0"], env: { COLLIE_UPDATE_HEALTH_TIMEOUT_MS: "2000" }, health: [{ version: "1.0.0" }] });
    expect(await runner(h, BINARY_APPLY)).toBe(EXIT.FAIL);
    expect(h.files.read(LINE_FILE)).toBeNull();
  });

  test("a rollback off a Stable build writes no line record", async () => {
    const h = stagedHarness({ versions: { "v0.9.0": "0.9.0", "v1.0.0": "1.0.0" } });
    expect(await cmdUpdate(h.deps, ["--rollback"])).toBe(EXIT.OK);
    expect(h.files.read(LINE_FILE)).toBeNull();
  });

  test("an Edge tag's checkout is stamped with the full version and marked assume-unchanged", () => {
    const files = fakeFiles({
      "/co/herdr-plugin.toml": 'id = "herdr.collie"\nversion = "1.2.0"\n',
      "/co/package.json": '{\n  "name": "collie",\n  "version": "1.2.0"\n}\n',
      "/co/web/package.json": '{\n  "name": "web",\n  "version": "1.2.0"\n}\n',
    });
    const exec = posixExec();
    const io = capture();
    const host = hostFor("linux");
    expect(stampCheckout({ files, exec, io, host }, "/co", "v1.2.0-edge.3")).toBe(true);
    expect(files.read("/co/herdr-plugin.toml")).toContain('version = "1.2.0-edge.3"');
    expect(files.read("/co/package.json")).toContain('"version": "1.2.0-edge.3"');
    expect(files.read("/co/web/package.json")).toContain('"version": "1.2.0-edge.3"');
    expect(exec.calls.join("\n")).toContain(
      "git -C /co update-index --assume-unchanged -- herdr-plugin.toml package.json web/package.json",
    );
    // A Stable tag stamps nothing and runs nothing.
    const quiet = posixExec();
    expect(stampCheckout({ files, exec: quiet, io, host }, "/co", "v1.2.0")).toBe(true);
    expect(quiet.calls).toEqual([]);
  });
});
