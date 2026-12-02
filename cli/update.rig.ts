// Shared by the update test files: the fakes, fixtures and harnesses of `collie update`. Not a test file.

import { hostFor } from "../bridge/host.ts";

import {
  BINARY,
  capture,
  context,
  type FakeExec,
  fakeExec,
  type FakeFiles,
  fakeFiles,
  type FakeLinkFs,
  fakeLinkFs,
  posixKey,
  ROOT,
  type Scripted,
  type SeededFiles,
} from "./fakes.ts";
import type { Net } from "./sys.ts";

import { EXIT } from "./io.ts";

import type { JsonObject } from "../bridge/json.ts";

import {
  type ApplyArgs,
  applyArgv,
  cmdApplyUpdate,
  type UpdateDeps,
} from "./update.ts";

// The fakes model a POSIX box and every fixture here is spelled that way (`/opt/collie`, `/inst`), but
// the code under test builds its paths with `join`, which hands back `\opt\collie\cli\main.ts` on
// Windows. `fakeFiles` and `fakeLinkFs` already fold every path through `posixKey`; `posixExec` does
// the same for the exec seam, so a recorded call line and a scripted answer's prefix are POSIX
// whichever way the host spells a path. Where a test compares a string the CODE built (a run
// record's recovery command, an operator-facing sentence), it builds the expected value with `join`
// instead, because that string really does carry the host's separators. Off Windows `posixKey`
// returns its input, so nothing here changes what Linux and macOS record.
export const posixArg = (s: string): string => (s.includes("\\") ? posixKey(s) : s);

export function posixExec(scripted: Scripted = {}): FakeExec {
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

export const GIT = `git -C ${ROOT}`;
export const TAG_REMOTE = "https::https://github.com/AltanS/collie.git";
export const DIST = `${ROOT}/web/dist`;

// `git ls-remote --tags` as the remote actually answers: an ANNOTATED tag appears twice, and
// the peeled (`^{}`) line is the one naming a commit. `nightly` is the ref the anchor must drop;
// `v1.1.0-rc.1` is parsed but reachable only by an install that is itself on a major-1 prerelease.
export const LS_REMOTE = [
  "a1a1a1a1\trefs/tags/v0.31.1",
  "b2b2b2b2\trefs/tags/v0.32.0",
  "b2peeled\trefs/tags/v0.32.0^{}",
  "cccccccc\trefs/tags/v1.0.0",
  "dddddddd\trefs/tags/v1.1.0-rc.1",
  "eeeeeeee\trefs/tags/nightly",
  "",
].join("\n");
/** The same remote before v1.0.0 was ever tagged. */
export const ONLY_0X = "a1a1a1a1\trefs/tags/v0.31.1\nb2peeled\trefs/tags/v0.32.0\n";
/** A remote mid-beta-train: the 1.x line exists only as prereleases. */
export const BETA_TRAIN = [
  "a1a1a1a1\trefs/tags/v0.32.0",
  "b9b9b9b9\trefs/tags/v1.0.0-beta.9",
  "c0c0c0c0\trefs/tags/v1.0.0-beta.10",
  "",
].join("\n");
/** The same train once v1.0.0 was cut. */
export const TRAIN_DONE = `${BETA_TRAIN}d0d0d0d0\trefs/tags/v1.0.0\n`;

export interface Harness {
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
export const STAGED_TARGET = "0.32.0";
export let NOW = 1_700_000_000_000;
export const clock = () => ({
  now: () => NOW,
  sleep: (ms: number) => {
    NOW += ms;
    return Promise.resolve();
  },
  pid: FAKE_PID,
  execPath: BINARY,
});

/** A `Net` that reaches nothing: every case scripts the two GETs it expects. */
export const deadNet: Net = {
  getJson: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  download: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  probe: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
  tlsCertificate: () => Promise.resolve({ ok: false, failure: { status: null, message: "no network in tests" } }),
};

/** `git symbolic-ref -q HEAD` answering non-zero is what "detached, i.e. Herdr-managed" means. */
export const MANAGED: NonNullable<Scripted["answers"]> = [[`${GIT} symbolic-ref -q HEAD`, { code: 1 }]];
/** What `git remote get-url origin` answers on a checkout of Collie itself. Every case needs one:
 *  `update` refuses to fetch a remote that is not the configured update source, so a fixture with no
 *  origin would be refused before it reached the strategy under test. */
export const ORIGIN: NonNullable<Scripted["answers"]> = [
  [`${GIT} remote get-url origin`, { stdout: "https://github.com/AltanS/collie.git\n" }],
];
export const LINKED: NonNullable<Scripted["answers"]> = [[`${GIT} symbolic-ref -q HEAD`, { code: 0, stdout: "refs/heads/main\n" }]];
export const SHALLOW: NonNullable<Scripted["answers"]> = [
  [`${GIT} rev-parse --is-shallow-repository`, { stdout: "true\n" }],
];
export const FULL: NonNullable<Scripted["answers"]> = [
  [`${GIT} rev-parse --is-shallow-repository`, { stdout: "false\n" }],
];

export function harness(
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
export const gitRuns = (exec: FakeExec): string[] =>
  exec.calls.filter((c) => c.startsWith(`${ROOT}$ git `)).map((c) => c.slice(`${ROOT}$ `.length));

export const INST = "/inst";
export const BROOT = `${INST}/versions/1.0.0`;
export const NEW = "1.1.0";
export const PAYLOAD = `collie-${NEW}-linux-x64`;
export const DIGEST = "3f786850e387550fdab836ed7e6dc881de23001b9d9dbb3b9b2b0b0f1a2c3d4e";

/** The `/tags` payload as GitHub actually answers it — the document `parseTagsResponse` reads. */
export const apiTags = (...names: string[]) => names.map((name) => ({ name, commit: { sha: `sha-${name}` } }));

export const manifestDoc = (over: JsonObject = {}) => ({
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

export interface BinaryOptions {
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
export type HealthReply = { down: true } | { version: string; deposed?: boolean };

/**
 * `/api/health` over the same `Net` seam every other GET goes through, answering `replies` in order
 * and repeating the last one for ever — so a gate that polls sees "down, down, up" without a clock.
 */
export function healthNet(replies: readonly HealthReply[] | undefined, fallback: string) {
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

/** The scripted answer to `<versions/v>/bin/collie version`. */
const version = (v: string, out = v): [string, Partial<import("./sys.ts").ExecResult>] => [
  `/inst/versions/${v}/bin/collie version`,
  { stdout: `${out}\n` },
];

export function binaryHarness(over: BinaryOptions = {}): Harness {
  const io = capture();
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

/** A Windows binary's command line, as the exec seam records it. */
const exe = (at: string, rest: string): string => `${at}/bin/collie.exe ${rest}`;

/**
 * {@link binaryHarness} on a Windows host: the binary is `collie.exe`, and a rename moves the junction
 * the link seam holds, as `rename(2)` moves a link on a real disk (see `legacyClone` below).
 */
export function windowsBinaryHarness(over: BinaryOptions = {}): Harness {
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
export const currentTarget = (h: Harness): string | null => {
  const probe = h.link.entries.get(`${INST}/current`);
  return probe?.kind === "symlink" ? posixKey(probe.target) : null;
};

/**
 * The DETACHED RUNNER, driven directly — `collie update` stages and hands off to exactly this
 * (M15/04), so the flip, the restart, the health gate and the rollback are all proved here rather
 * than through the verb that no longer performs them.
 */
export const runner = (h: Harness, a: Omit<ApplyArgs, "handoff">): Promise<number> =>
  cmdApplyUpdate(h.deps, applyArgv({ ...a, handoff: FAKE_PID }));

/** The runner's argv for the binary fixture: 1.0.0 is on disk, 1.1.0 is being made live. */
export const BINARY_APPLY: Omit<ApplyArgs, "handoff"> = {
  to: NEW,
  from: "1.0.0",
  version: NEW,
  commit: "",
  kind: "binary",
};

export const CLONE = ROOT;
export const VERSIONS = `${CLONE}/versions`;
export const CURRENT = `${CLONE}/current`;
export const WT = (tag: string): string => `${VERSIONS}/${tag}`;

/** A LINKED CLONE that has never staged a version — the shape the first staged update migrates. */
export function legacyClone(over: { answers?: Scripted["answers"]; absent?: string[]; installed?: string } = {}): Harness {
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

export interface StagedOptions {
  /** The version directories on disk: name → the version its marker names, or null for no marker. */
  versions?: Record<string, string | null>;
  /** The directory `current` points at. */
  current?: string;
  answers?: Scripted["answers"];
  /** What `/api/health` answers the detached runner's gate, in order. */
  health?: readonly HealthReply[];
}

/** An already-staged checkout: the running root IS a worktree under `versions/`. */
export function stagedHarness(over: StagedOptions = {}): Harness {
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
