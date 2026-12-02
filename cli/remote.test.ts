import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, test } from "bun:test";

import { AuditLog, type AuditEntry } from "../bridge/audit.ts";
import { CREW_PROTOCOL_VERSION } from "../bridge/crew/enrollment.ts";
import { fp, leadStore, material, member, CREW, T0 } from "../bridge/crew/fixtures.ts";
import { serializeTrustStore, TrustStore, type TrustStoreData, type TrustStoreIo } from "../bridge/crew/trust-store.ts";
import {
  capture,
  context,
  fakeExec,
  fakeFiles,
  fakeOps,
  HOME,
  ROOT,
  type SeededFiles,
  type SeededOps, probeDefaults, probeOutput, type ProbeField } from "./fakes.ts";
import { sshResolveArgs } from "./candidates.ts";
import type { Environment } from "./context.ts";
import type { InstallKind } from "./install-kind.ts";
import { EXIT } from "./io.ts";
import { cmdCrew, enrollUrl, type CrewDeps } from "./crew.ts";
import {
  bindOverwriteConfirmation,
  cmdCrewAdd,
  composeStdin,
  hcFact,
  configureScript,
  enrollScript,
  installReleaseScript,
  memberInstallKind,
  routeOf,
  installScript,
  LOCK_HELD_EXIT,
  membershipScript,
  muxChoice,
  muxProbeScript,
  crewAddDeps,
  parseMembership,
  parseProbe,
  probeScript,
  restartScript,
  shq,
  shqPath,
  sshOptions,
  sshRunner,
  STDIN_MARKER,
  type CrewAddDeps,
  type RemoteResult,
} from "./remote.ts";
import { INSTALLER_SH } from "./installer-embed.ts";
import type { MuxProbeReport } from "./mux-probe.ts";
import { realExec } from "./sys.ts";
import { hostFor } from "../bridge/host.ts";

// `collie crew add` against fakes for every seam. **NOTHING here spawns `ssh` or reaches a network**:
// the transport is a function that records `(script, stdin)` pairs and answers from a table, the
// prompts are values, and the trust store is in memory. That is the same safety boundary
// `cli/fakes.ts` draws for the lifecycle verbs and `cli/crew.test.ts` draws for the crew verbs — a
// verb that installs software on another machine is exactly the one that must never be run for real
// by a test suite.

// ── The fake transport ───────────────────────────────────────────────────────

type Leg = "probe" | "install" | "configure" | "membership" | "enroll" | "restart" | "mux-probe";

/** Which leg a script is, read off the script itself — so a test never depends on call ordering. */
function legOf(script: string): Leg {
  if (script.includes("collie-probe:")) return "probe";
  if (script.includes("collie-install:")) return "install";
  if (script.includes("collie-configure:")) return "configure";
  if (script.includes("crew status --no-probe")) return "membership";
  if (script.includes("_mux-probe")) return "mux-probe";
  if (script.includes('"$ROOT/bin/collie" restart')) return "restart";
  if (script.includes("'join'")) return "enroll";
  throw new Error(`unrecognised leg script:\n${script}`);
}

interface Recorded {
  /** The ssh target this run's runner was made for. */
  host: string;
  leg: Leg;
  script: string;
  stdin: string | undefined;
}

const COMMIT = "abc123def4567890abc123def4567890abc123de";
const VERSION = "1.2.3";
const REMOTE_HOME = "/home/pat";
const REMOTE_CHECKOUT = `${REMOTE_HOME}/.collie`;
const TAILSCALE_JSON = JSON.stringify({ Self: { DNSName: "desk.tail.ts.net." } });

// `probeDefaults()` FIRST, then this suite's own values. The shared table is the one place the
// field list lives (`cli/fakes.ts`, held against the golden script by `cli/probe-contract.test.ts`),
// so this cannot be short a field the way it was until 2026-10-01. What stays here is the VALUES,
// which are this suite's subject: a fresh member, nothing installed yet.
const PROBE_DEFAULTS = {
  ...probeDefaults(),
  home: REMOTE_HOME,
  git: "/usr/bin/git",
  bun: "/home/pat/.bun/bin/bun",
  herdr: "/usr/local/bin/herdr",
  configdir: "/home/pat/.config/herdr/plugins/config/herdr.collie",
  envhost: "",
  envport: "",
  // A machine whose Collie has been started once: `collie start` writes `COLLIE_MUX` into the
  // config-dir `.env` and a solo collie leaves `COLLIE_HOST` unset (`cli/mux.ts`, F23). So the
  // default member has already chosen, and leg 3 asks its machine nothing — the cases that DO ask
  // seed `envmux: ""` themselves.
  envmux: "herdr",
  checkout: "",
  checkoutgit: "",
  installroot: "",
  commit: "",
  branch: "",
  dirty: "",
  dirtyfiles: "",
  version: "",
  address: "100.64.10.9",
  port: "free",
  curl: "/usr/bin/curl",
  tar: "/usr/bin/tar",
  sha256: "/usr/bin/sha256sum",
} satisfies Record<string, string>;

/** Leg 1's stdout, as the remote would print it. */
function probeOut(over: Partial<Record<ProbeField, string>> = {}): string {
  return probeOutput({ ...PROBE_DEFAULTS, ...over });
}

/**
 * What the member's own `collie _mux-probe` prints — the same JSON `cli/mux-probe.ts` writes.
 *
 * Built from the names rather than hand-typed, so a case says "two multiplexers run there" and
 * nothing else about the format.
 */
function muxProbeOut(names: readonly string[], explicit: string | null = null): string {
  const found = names.map((mux) => ({ mux, evidence: `a ${mux} thing` }));
  return `${JSON.stringify({ explicit, found })}\n`;
}

const SOLO_STATUS = [
  "mode: solo — this collie is not in a crew (no trust store, or an empty one).",
  "  `collie crew invite` here makes it a lead; `collie join …` makes it a peer.",
].join("\n");

type LegAnswers = Partial<Record<Leg, Partial<RemoteResult>>>;

interface Harness {
  deps: CrewAddDeps;
  io: ReturnType<typeof capture>;
  calls: Recorded[];
  closed: number;
  data(): TrustStoreData | null;
  restarts: number;
  /** How many times the lead was asked for a `git bundle` — zero on the release route. */
  bundles: number;
  /** Every LOCAL spawn, in order — what the candidate picker asked this machine. */
  exec: { calls: string[] };
  /** The ops store the run wrote to, for the record it left. */
  ops: ReturnType<typeof fakeOps>;
}

interface HarnessOptions {
  store?: TrustStoreData | null;
  answers?: LegAnswers;
  /** The whole result for a leg, bypassing the defaults — for `spawned:false` and ssh's own 255. */
  confirm?: boolean | null;
  prompt?: string | null;
  /** What the lead's store looks like when it is re-read after the join. */
  after?: TrustStoreData | null;
  /** The same, per join in order: the first re-read gets the first, and the last one repeats. */
  afterEach?: TrustStoreData[];
  /** The lead's checkout has uncommitted changes, which the bundle leg warns about. */
  dirty?: true;
  /** Probe fields per host: a host that already runs a Collie to replace, say. */
  probes?: Readonly<Record<string, Partial<Record<ProbeField, string>>>>;
  /** A result for EVERY leg of one host, bypassing the defaults — a host that cannot be reached. */
  broken?: Readonly<Record<string, Partial<RemoteResult>>>;
  /** Answers `hello` in the final verdict. `false` = the member does not answer. */
  reachable?: boolean;
  flags?: string[];
  /** Extra resolved env — `COLLIE_PUBLIC_URL` is the one that steers the lead's own address. */
  env?: Record<string, string>;
  /** Seed for the ops store — how `crew add` remembers a host it already reached. */
  ops?: SeededOps;
  /** `~/.ssh/config`'s contents, for the candidate picker. Absent ⇒ there is no such file. */
  sshConfig?: string;
  /** Any other file the picker may read — an ssh `Include` target, say. */
  extraFiles?: Readonly<Record<string, string>>;
  /** `herdr machine list --json`'s stdout. Absent ⇒ there is no `herdr` binary to ask. */
  machines?: string;
  /** `hc machine ls --json`'s stdout. Absent ⇒ there is no `hc` binary to ask. */
  coreMachines?: string;
  /** A core that is not running: `hc` answers `unavailable` as JSON on stdout and exits 5. */
  coreStopped?: true;
  /** `ssh -G <target>` output per target. Absent ⇒ there is no `ssh` to resolve with. */
  resolve?: Readonly<Record<string, string>>;
  /** This lead's install kind. Absent ⇒ a linked clone, the kind every earlier test assumed. */
  installKind?: InstallKind;
  /** `COLLIE_SERVE_PORT`'s resolved value — the front door's port, when it is not 443. */
  servePort?: number;
}

function harness(opts: HarnessOptions = {}): Harness {
  const initial = opts.store === undefined ? leadStore() : opts.store;
  let contents = initial === null ? null : serializeTrustStore(initial);
  const storeIo: TrustStoreIo = {
    read: async () => contents,
    write: async (_p, d) => {
      contents = d;
    },
  };
  const store = new TrustStore("/state", storeIo);
  const ops = fakeOps(opts.ops);
  const out = capture();
  const calls: Recorded[] = [];
  const audit: AuditEntry[] = [];
  let restarts = 0;
  let closed = 0;
  let bundles = 0;
  let reloads = 0;

  // The candidate picker's two sources, and the resolver. All three are ABSENT by default, so every
  // test written before the picker existed sees the machine it always saw: no ssh config, no `herdr`
  // to ask for a machine list, and no `ssh` to resolve an alias with.
  const seeded: SeededFiles = { ...opts.extraFiles };
  if (opts.sshConfig !== undefined) seeded[`${HOME}/.ssh/config`] = opts.sshConfig;
  const answers: [string, Partial<ReturnType<typeof realExec>["capture"]> | { stdout: string }][] = [
    [`git -C ${ROOT} rev-parse HEAD`, { stdout: `${COMMIT}\n` }],
    [`git -C ${ROOT} status --porcelain`, { stdout: opts.dirty === true ? " M cli/remote.ts\n" : "" }],
    [`git -C ${ROOT} show ${COMMIT}:herdr-plugin.toml`, { stdout: `version = "${VERSION}"\n` }],
    ["tailscale status --json", { stdout: TAILSCALE_JSON }],
  ];
  if (opts.machines !== undefined) answers.push(["herdr machine list --json", { stdout: opts.machines }]);
  if (opts.coreMachines !== undefined) answers.push(["hc machine ls --json", { stdout: opts.coreMachines }]);
  if (opts.coreStopped === true) {
    const stopped = { error: { kind: "unavailable", message: "the core listens at /run/user/1000/herdr-core/default.sock" } };
    answers.push(["hc machine ls --json", { code: 5, stdout: JSON.stringify(stopped) }]);
  }
  for (const [target, stdout] of Object.entries(opts.resolve ?? {})) {
    answers.push([`ssh ${sshResolveArgs(target).join(" ")}`, { stdout }]);
  }
  const exec = fakeExec({
    absent: [
      ...(opts.machines === undefined ? ["herdr"] : []),
      ...(opts.coreMachines === undefined && opts.coreStopped !== true ? ["hc"] : []),
      ...(opts.resolve === undefined ? ["ssh"] : []),
    ],
    answers,
  });

  const deps: CrewAddDeps = {
    host: hostFor("linux"),
    // The same reason `cli/crew.test.ts` sets this: the real `setTimeout` in `PeerClient` must never
    // fire and report a fake peer as unreachable.
    ctx: context(
      { COLLIE_CREW_TIMEOUT_MS: "60000", ...opts.env },
      opts.servePort === undefined ? {} : { servePort: opts.servePort },
    ),
    io: out,
    exec,
    files: fakeFiles(seeded),
    store,
    ops,
    // SAFETY: `AuditLog` hands its sink the line it just serialised from an `AuditEntry` — the
    // log's own round trip, not foreign input.
    audit: new AuditLog((l: string) => void audit.push(JSON.parse(l) as AuditEntry), { now: () => T0 }),
    fetch: async () =>
      opts.reachable === false
        ? Promise.reject(new Error("connection refused"))
        : new Response(JSON.stringify({ protocol: CREW_PROTOCOL_VERSION, member: "nas", version: VERSION }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "x-crew-protocol": String(CREW_PROTOCOL_VERSION),
              "x-crew-member": "nas",
            },
          }),
    now: () => T0,
    random: (() => {
      let i = 0;
      return () => `r${++i}`;
    })(),
    mintIdentity: () => Promise.resolve(material("fresh")),
    readStdin: () => Promise.resolve(""),
    restart: () => {
      restarts += 1;
      return Promise.resolve(EXIT.OK);
    },
    serve: () => Promise.resolve(EXIT.OK),
    unserve: () => EXIT.OK,
    clearNotifications: () => Promise.resolve(),
    remote: (host) => ({
      run: async (script, stdin) => {
        const leg = legOf(script);
        calls.push({ host, leg, script, stdin });
        const canned = opts.broken?.[host] ?? opts.answers?.[leg] ?? {};
        const stdout =
          leg === "probe"
            ? probeOut(opts.probes?.[host])
            : leg === "mux-probe"
              ? muxProbeOut(["herdr"])
              : leg === "membership"
                ? SOLO_STATUS
                : leg === "install"
                  ? `collie-install:root=${REMOTE_CHECKOUT}\ncollie-install:version=${VERSION}`
                  : "";
        const fallback: RemoteResult = { code: 0, stdout, stderr: "", spawned: true };
        return { ...fallback, ...canned };
      },
      close: () => {
        closed += 1;
      },
    }),
    confirm: () => (opts.confirm === undefined ? true : opts.confirm),
    prompt: () => opts.prompt ?? null,
    gitBundle: () => {
      bundles += 1;
      return Promise.resolve("QkFTRTY0LWJ1bmRsZQ==");
    },
    installKind: () => opts.installKind ?? { kind: "linked-clone", alsoLayout: false },
    reload: () => {
      const each = opts.afterEach;
      if (each !== undefined) return Promise.resolve(each[Math.min(reloads++, each.length - 1)] ?? null);
      return Promise.resolve(
        opts.after === undefined
          ? leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] })
          : opts.after,
      );
    },
  };

  return {
    deps,
    io: out,
    calls,
    get closed() {
      return closed;
    },
    data: () => store.current(),
    ops,
    get restarts() {
      return restarts;
    },
    get bundles() {
      return bundles;
    },
    exec,
  };
}

const text = (io: ReturnType<typeof capture>): string => [...io.stdout, ...io.stderr].join("\n");
const run = (h: Harness, args: string[] = ["nas.example"]): Promise<number> => cmdCrewAdd(h.deps, args);

/** The install.sh layout a release member carries: `<root>/versions/<x.y.z>` behind `<root>/current`. */
const MEMBER_INSTALL_ROOT = `${REMOTE_HOME}/.local/share/collie`;
const MEMBER_CURRENT = `${MEMBER_INSTALL_ROOT}/current`;

/**
 * A lead with NO COMMIT — the shape #248 is about.
 *
 * Its manifest is seeded because the release route pins the member to the version this lead reports
 * (`collieVersionBare`), and that is read through `deps.files` exactly as the verb reads it.
 */
function releaseHarness(opts: HarnessOptions = {}): Harness {
  return harness({
    installKind: { kind: "binary" },
    ...opts,
    extraFiles: {
      [`${ROOT}/herdr-plugin.toml`]: `id = "herdr.collie"\nversion = "${VERSION}"\n`,
      ...opts.extraFiles,
    },
  });
}

// ── The generated scripts, pinned ────────────────────────────────────────────
// A leg script is a program that runs on someone ELSE's machine. Pinning the text is what stops a
// change to it landing invisibly; the rule tests below make "no `curl | sh`, no `PATH` assumption"
// mechanically checkable rather than a promise in a comment.

const GOLDEN: [file: string, script: string][] = [
  ["leg1-probe.sh", probeScript({ path: null, port: 8787 })],
  ["leg1-probe-path.sh", probeScript({ path: "/srv/collie", port: 9000 })],
  ["leg2-install.sh", installScript({ root: "/home/pat/.collie", commit: "abc123", version: "1.2.3" })],
  [
    "leg2-install-release.sh",
    installReleaseScript({
      installRoot: "/home/pat/.local/share/collie",
      tag: "v1.2.3",
      repo: "AltanS/collie",
      version: "1.2.3",
    }),
  ],
  [
    "leg3-configure.sh",
    configureScript({ configDir: "/cfg", host: "100.1.2.3", port: 8787, mux: null, instance: null }),
  ],
  [
    "leg3-configure-instance.sh",
    configureScript({ configDir: "/cfg", host: "100.1.2.3", port: 9000, mux: null, instance: "v1" }),
  ],
  [
    "leg3-configure-mux.sh",
    configureScript({ configDir: "/cfg", host: "100.1.2.3", port: 8787, mux: "tmux", instance: null }),
  ],
  ["leg3-mux-probe.sh", muxProbeScript("/home/pat/.collie")],
  ["leg4-membership.sh", membershipScript("/home/pat/.collie")],
  // Not one of `crew add`'s legs — `crew update` drives it, and it is pinned here with the rest
  // because it is the same kind of thing: a program this machine writes and another one runs.
  ["restart.sh", restartScript("/home/pat/.collie")],
  [
    "leg4-enroll.sh",
    enrollScript({
      root: "/home/pat/.collie",
      leadAddress: "desk.tail.ts.net",
      peerAddress: "100.1.2.3:8787",
      label: "nas",
    }),
  ],
];

describe("the leg scripts", () => {
  for (const [file, script] of GOLDEN) {
    test(`${file} matches its golden file`, () => {
      // The generated script is LF text (a template literal normalises its line breaks). A Windows
      // checkout may translate the golden file to CRLF, which is the checkout's doing, not the script's.
      const golden = readFileSync(join(import.meta.dir, "testdata", file), "utf8").replaceAll("\r\n", "\n");
      expect(script).toBe(golden);
    });
  }

  test("nothing is piped into a shell, and no leg dials a URL of its own", () => {
    for (const [file, script] of GOLDEN) {
      expect(`${file}: ${script}`).not.toContain("wget");
      // The bundle leg NAMES one URL, as the value it sets `origin` to; it never fetches it.
      const dialled = script.split("\n").filter((l) => !l.startsWith("ORIGIN="));
      expect(`${file}: ${dialled.join("\n")}`).not.toMatch(/https?:\/\//);
      expect(script).not.toMatch(/\|\s*(ba)?sh\b/);
      // Two legs NAME `curl`, and both only resolve it: the probe reports where it is, and the
      // release leg puts that directory on PATH for the installer it hands to `/bin/sh`. The fetch
      // is the installer's own, pinned to a tag and verified against the release's manifest — and
      // it is still not `curl … | sh`, which is the line this test is really drawing.
      for (const line of script.split("\n")) {
        if (!line.includes("curl")) continue;
        expect(`${file}: ${line}`).toMatch(/collie_tool curl|^\S+: say curl /);
      }
    }
  });

  test("no script assumes a tool is on PATH — every one is resolved or absolute", () => {
    for (const [file, script] of GOLDEN) {
      for (const line of script.split("\n")) {
        // A line may NAME a tool as an argument (`collie_tool git`); it may never START with one.
        expect(`${file}: ${line}`).not.toMatch(/^\s*(git|bun|herdr|tailscale|ss|netstat|collie)\b/);
      }
    }
  });

  test("tool resolution is `command -v` then fixed-path `[ -x ]`, as the shim does it", () => {
    const probe = probeScript({ path: null, port: 8787 });
    expect(probe).toContain('command -v "$_n"');
    expect(probe).toContain('[ -x "$_c" ]');
    expect(probe).toContain('"${BUN_INSTALL:-$HOME/.bun}/bin/$_n"');
    // Only an ABSOLUTE answer from `command -v` is taken: it reports a shell function as a bare word.
    expect(probe).toContain("/*) printf '%s' \"$_p\"; return 0 ;;");
  });

  test("the config root is asked for on the remote, never composed here", () => {
    expect(probeScript({ path: null, port: 8787 })).toContain("plugin config-dir 'herdr.collie'");
  });

  test("remote writes are tmp → verify → rename", () => {
    const install = installScript({ root: "/r", commit: "c", version: "v" });
    // `git bundle verify` needs *a* repository, and cwd over ssh is $HOME — not one. A scratch repo
    // under $WORK is init'd first, and verify runs `-C` into it rather than bare from cwd.
    expect(install).toContain('"$GIT" init -q "$WORK/verify"');
    expect(install).toContain('"$GIT" -C "$WORK/verify" bundle verify "$WORK/bundle.part"');
    // The old bare-cwd verify swallowed stderr entirely; the new one captures it into the error.
    expect(install).not.toContain('"$GIT" bundle verify "$WORK/bundle.part" >/dev/null 2>&1');
    expect(install).toContain("did not verify: $VMSG");
    expect(install).toContain('mv "$WORK/bundle.part" "$WORK/bundle"');
    const configure = configureScript({ configDir: "/cfg", host: "h", port: 1, mux: null, instance: null });
    expect(configure).toContain('[ -s "$TMP" ]');
    expect(configure).toContain('mv "$TMP" "$ENVFILE"');
  });

  // The release leg's contract, in one place: the three variables that steer install.sh, the tag it
  // is pinned to, the version it must come back with, and the markers the caller reads.
  test("the release leg pins the tag, names the repo, and re-reads the version it laid down", () => {
    const script = installReleaseScript({
      installRoot: "/srv/collie",
      tag: "v1.2.3",
      repo: "me/collie",
      version: "1.2.3",
    });
    expect(script).toContain('DIR=\'/srv/collie\'');
    expect(script).toContain(
      'COLLIE_DIR="$DIR" COLLIE_UPDATE_REPO=\'me/collie\' COLLIE_TAG=\'v1.2.3\' /bin/sh "$WORK/install.sh" 1>&2',
    );
    // A pinned tag is the one path through install.sh that asks api.github.com nothing, so no
    // GitHub token matters on the far machine.
    expect(script).not.toContain("api.github.com");
    expect(script).toContain('VERSION=$("$ROOT/bin/collie" version | head -n 1)');
    expect(script).toContain('  "$EXPECT"*) ;;');
    expect(script).toContain("exit 26");
    expect(script).toContain("collie-install:root=%s");
    expect(script).toContain('"$ROOT" "$VERSION"');
    expect(script).toContain('ROOT="$DIR/current"');
    // The installer's own output goes to stderr, so this leg's stdout carries the markers alone.
    expect(script).toContain("1>&2");
  });

  test("the build is the shim's own bootstrap, not a second build path", () => {
    expect(installScript({ root: "/r", commit: "c", version: "v" })).toContain(
      '"$BUN" run cli/main.ts build',
    );
  });

  test("configure preserves values Collie did not set, and publishes no front door", () => {
    const script = configureScript({ configDir: "/cfg", host: "h", port: 1, mux: null, instance: null });
    expect(script).toContain("grep -v -E");
    expect(script).not.toContain("tailscale");
    expect(script).not.toContain("serve");
  });

  test("`--insecure` is never passed on the operator's behalf", () => {
    for (const [, script] of GOLDEN) expect(script).not.toContain("insecure");
  });

  test("shq closes a single quote rather than trusting the value", () => {
    expect(shq("a'b")).toBe(`'a'\\''b'`);
    expect(shq("; rm -rf /")).toBe(`'; rm -rf /'`);
  });

  test("shqPath expands a leading `~` against the REMOTE $HOME, never this machine's", () => {
    expect(shqPath("~/apps/collie-stable")).toBe(`"$HOME"/'apps/collie-stable'`);
    expect(shqPath("~")).toBe(`"$HOME"`);
  });

  test("shqPath leaves an ordinary path exactly as `shq` would", () => {
    expect(shqPath("/opt/collie")).toBe(shq("/opt/collie"));
    expect(shqPath("~notauser/x")).toBe(shq("~notauser/x"));
  });

  test("the probe script never carries a literal tilde for a `~`-rooted --path", () => {
    const script = probeScript({ path: "~/apps/collie-stable", port: 8787 });
    expect(script).toContain(`for _d in "$HOME"/'apps/collie-stable' "$HOME"/'apps/collie-stable/current'; do`);
    expect(script).not.toContain("~");
  });
});

// ── The transport contract ───────────────────────────────────────────────────

describe("the ssh options", () => {
  test("one multiplexed control socket, batch mode, keepalives", () => {
    const opts = sshOptions("/tmp/x/s").join(" ");
    expect(opts).toContain("ControlMaster=auto");
    expect(opts).toContain("ControlPath=/tmp/x/s");
    expect(opts).toContain("ControlPersist=60");
    expect(opts).toContain("BatchMode=yes");
    expect(opts).toContain("ServerAliveInterval=15");
    expect(opts).toContain("ServerAliveCountMax=4");
  });

  test("no multiplexing where the platform cannot: the Control* options drop, the rest stay", () => {
    // Windows OpenSSH has no AF_UNIX control socket — `ControlMaster=auto` there fails the whole
    // connection ("getsockname failed: Not a socket"), so on win32 the legs run unshared and each
    // authenticates on its own, which BatchMode turns into a legible failure when a key is missing.
    const opts = sshOptions("/tmp/x/s", false).join(" ");
    expect(opts).not.toContain("ControlMaster");
    expect(opts).not.toContain("ControlPath");
    expect(opts).not.toContain("ControlPersist");
    expect(opts).toContain("BatchMode=yes");
    expect(opts).toContain("ServerAliveInterval=15");
    expect(opts).toContain("ServerAliveCountMax=4");
  });

  test("the host-key policy is never touched, in either direction", () => {
    // The operator's `known_hosts` is ridden, never reimplemented (ADR 0015). A host whose key
    // changed must fail the way `ssh` fails.
    expect(sshOptions("/tmp/x/s").join(" ")).not.toContain("StrictHostKeyChecking");
    expect(readFileSync(join(import.meta.dir, "remote.ts"), "utf8")).not.toContain("StrictHostKeyChecking");
  });
});

describe("composeStdin", () => {
  test("splices the payload in at the marker", () => {
    expect(composeStdin(`a\n${STDIN_MARKER}\nb\n`, "PAYLOAD")).toBe("a\nPAYLOAD\nb\n");
  });

  test("a script with no marker may not be given a payload, and vice versa", () => {
    expect(() => composeStdin("a\n", "P")).toThrow();
    expect(() => composeStdin(`a\n${STDIN_MARKER}\n`, undefined)).toThrow();
  });

  test("a payload that could close the heredoc early is refused, not trusted", () => {
    expect(() => composeStdin(`${STDIN_MARKER}\n`, "x\n__COLLIE_PAYLOAD__\nrm -rf /")).toThrow();
  });

  test("a payload holding every JS string-replacement pattern composes byte for byte", () => {
    const before = "a\n";
    const after = "\nb\n";
    const payload = "x$' y$` z$& w$$ v$1 u$<name>\nmore text";
    expect(composeStdin(`${before}${STDIN_MARKER}${after}`, payload)).toBe(`${before}${payload}${after}`);
  });

  test("the installer's own regex ends in $', which a string replacement would misread", () => {
    expect(composeStdin(`a\n${STDIN_MARKER}\nb\n`, INSTALLER_SH)).toBe(`a\n${INSTALLER_SH}\nb\n`);
  });
});

// ── Parsers ──────────────────────────────────────────────────────────────────

describe("parseProbe", () => {
  test("reads the fields and requires the end sentinel", () => {
    const probe = parseProbe(probeOut({ checkout: "/x", commit: "deadbeef" }));
    expect(probe?.checkout).toBe("/x");
    expect(probe?.commit).toBe("deadbeef");
    expect(probe?.home).toBe(REMOTE_HOME);
  });

  test("a half-finished answer is unparseable, not a probe that said no", () => {
    expect(parseProbe("collie-probe:git=/usr/bin/git\n")).toBeNull();
    expect(parseProbe("bash: line 1: syntax error")).toBeNull();
  });

  test("an absent field reads as empty, never as undefined", () => {
    expect(parseProbe("collie-probe:probe=ok")?.address).toBe("");
  });

  // The fields the release route decides from. A probe and its parser ship together, so an older
  // probe never reaches this code — but an absent key still reads as empty, like every other one.
  test("reads what kind of install the member carries, and the installer's three tools", () => {
    const probe = parseProbe(
      probeOut({
        checkout: MEMBER_CURRENT,
        checkoutgit: "no",
        installroot: MEMBER_INSTALL_ROOT,
        curl: "/usr/bin/curl",
        tar: "/bin/tar",
        sha256: "/usr/bin/shasum",
      }),
    );
    expect(probe?.checkoutgit).toBe("no");
    expect(probe?.installroot).toBe(MEMBER_INSTALL_ROOT);
    expect(probe?.curl).toBe("/usr/bin/curl");
    expect(probe?.tar).toBe("/bin/tar");
    expect(probe?.sha256).toBe("/usr/bin/shasum");
    const bare = parseProbe("collie-probe:probe=ok")!;
    expect([bare.checkoutgit, bare.installroot, bare.curl, bare.tar, bare.sha256]).toEqual(["", "", "", "", ""]);
  });
});

describe("parseMembership", () => {
  test("solo", () => {
    expect(parseMembership(SOLO_STATUS)).toEqual({ packId: null, crewName: null, memberId: null });
  });

  test("a member of a crew", () => {
    const status = ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n");
    expect(parseMembership(status)).toEqual({ packId: "crew-1", crewName: "the herd", memberId: "nas" });
  });

  test("a 1.6.0 machine still says `crew`, and that reads the same", () => {
    const status = ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n");
    expect(parseMembership(status)).toEqual({ packId: "crew-1", crewName: "the herd", memberId: "nas" });
  });

  test("a shape this build cannot read fails rather than assuming solo", () => {
    expect(parseMembership("who knows")).toBeNull();
  });
});

// ── The verb ─────────────────────────────────────────────────────────────────

describe("routeOf (#248)", () => {
  // The one decision both verbs read. `crew add` and `crew update` must never disagree about it: a
  // member added by release and then levelled by bundle would take a commit into a layout with no
  // git checkout to receive it.
  test("a lead with no commit hands out a release; every other kind pushes its commit", () => {
    for (const kind of [{ kind: "binary" }, { kind: "packaged" }] as const) {
      expect(routeOf(kind)).toBe("release");
    }
    for (const kind of [
      { kind: "linked-clone", alsoLayout: false },
      { kind: "detached-checkout", alsoLayout: true },
      { kind: "unknown", why: "broken-checkout" },
      { kind: "unknown", why: "orphan-layout" },
      { kind: "unknown", why: "no-marker" },
      { kind: "unknown", why: "loose-binary" },
    ] as const) {
      // `unknown` too: its own git error is the right one for a broken or missing checkout.
      expect(routeOf(kind)).toBe("bundle");
    }
  });
});

describe("memberInstallKind (#248)", () => {
  const at = (over: Record<string, string>) => memberInstallKind(parseProbe(probeOut(over))!);

  test("the member's kind is read off the two shapes leg 1 reports, never guessed", () => {
    expect(at({ checkout: "", checkoutgit: "", installroot: "" })).toBe("none");
    expect(at({ checkout: REMOTE_CHECKOUT, checkoutgit: "yes" })).toBe("git");
    expect(at({ checkout: MEMBER_CURRENT, checkoutgit: "no", installroot: MEMBER_INSTALL_ROOT })).toBe("binary");
    // A Collie that is neither: `other` is a real answer, not a fallback.
    expect(at({ checkout: "/opt/collie", checkoutgit: "no", installroot: "" })).toBe("other");
  });
});

describe("collie crew add", () => {
  test("no host is a usage error", async () => {
    const h = harness();
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(h.calls).toHaveLength(0);
  });

  // ── The candidate picker (M22/07) ───────────────────────────────────────────
  // With a target NOTHING below runs and every golden above still matches. With none, `crew add`
  // offers the machines this box already knows about and the operator picks one.

  test("an absent herdr and an absent ssh config both yield no candidates and no error", async () => {
    const h = harness();
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(h.io.stdout).toEqual([]);
    expect(text(h.io)).toContain("usage: collie crew add <ssh-host>");
    expect(text(h.io)).not.toContain("warn:");
    expect(text(h.io)).not.toContain("Candidate hosts");
  });

  test("a target skips the picker entirely — nothing local is asked", async () => {
    const h = harness({ sshConfig: "Host attic", machines: '[{"target":"nas"}]', resolve: {} });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.exec.calls.filter((c) => c.startsWith("ssh ") || c.startsWith("herdr ") || c.startsWith("hc "))).toEqual([]);
  });

  test("no host lists the ssh config candidates and adds the one the operator picks", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "2" });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.io.stdout).toContain("Candidate hosts on this machine:");
    // Each row states its source, so a name's origin is never a guess.
    expect(h.io.stdout.some((l) => l.includes("1  attic      ssh config"))).toBe(true);
    expect(h.io.stdout.some((l) => l.includes("2  build-box  ssh config"))).toBe(true);
    expect(text(h.io)).toContain("probing build-box…");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "configure", "membership", "enroll"]);
  });

  test("a name may be typed instead of a number, and the existing confirm still runs", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "attic" });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("probing attic…");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "configure", "membership", "enroll"]);
  });

  test("two aliases for one machine are ONE row, showing both names and both sources", async () => {
    const h = harness({
      sshConfig: "Host attic",
      machines: '[{"target":"op@attic.lan:22","label":"attic"}]',
      resolve: {
        attic: "user op\nhostname attic.lan\nport 22",
        "op@attic.lan:22": "user op\nhostname attic.lan\nport 22",
      },
      prompt: "",
    });
    expect(await run(h, [])).toBe(EXIT.STATE);
    const rows = h.io.stdout.filter((l) => l.includes("ssh config") || l.includes("herdr"));
    expect(rows).toEqual(["   1  attic  ssh config, herdr  also op@attic.lan:22"]);
    expect(h.io.stdout).toContain("Nothing was added.");
  });

  test("a candidate already in the crew is marked with its member id rather than dropped", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      ops: { nas: { sshHost: "nas-box", path: REMOTE_CHECKOUT, port: 8787, recordedAt: T0 } },
      sshConfig: "Host nas-box\nHost attic",
      prompt: "1",
      after: leadStore({
        peers: [
          member({ memberId: "nas", address: "100.64.10.9:8787" }),
          member({ memberId: "attic", address: "100.64.10.9:8787" }),
        ],
      }),
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    // The source tag and the mark are SEPARATE columns: "where the name came from" and "this lead
    // already has it" are different facts, and a merged column would read as one.
    expect(h.io.stdout.some((l) => l.includes('nas-box  ssh config  already enrolled as "nas"'))).toBe(true);
    // Marked, not offered: number 1 is the OTHER row.
    expect(text(h.io)).toContain("probing attic…");
  });

  test("a member joined by hand, with no crew add record, is named as a maybe and never hidden", async () => {
    // M84 test 2, BUG 1: no crew-ops.json at all. `member` is matched on the host of its trust-store
    // address, `attic` on its member id. Neither is proof, so all three rows are offered; the delta
    // (`collie start`) still counts the two as accounted for.
    const h = harness({
      store: leadStore({
        peers: [
          member({ memberId: "member", address: "192.168.77.2:8787" }),
          member({ memberId: "attic", address: "100.64.10.20:8787" }),
        ],
      }),
      coreMachines: '{"machines":[{"target":"op@192.168.77.2","name":"box"},{"target":"op@attic"},{"target":"op@vps"}]}',
      prompt: "",
    });
    expect(await run(h, [])).toBe(EXIT.STATE);
    // Neither match is a route, so neither row is hidden: both keep a number and say who they may be.
    expect(h.io.stdout.slice(0, 6)).toEqual([
      "Candidate hosts on this machine:",
      "",
      '   1  op@192.168.77.2  herdr-core  may be enrolled as "member"',
      '   2  op@attic         herdr-core  may be enrolled as "attic"',
      "   3  op@vps           herdr-core",
      "",
    ]);
    expect(h.calls).toHaveLength(0);
  });

  test("`all` with only maybe-enrolled rows says so instead of calling the word unknown", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "member", address: "192.168.77.2:8787" })] }),
      coreMachines: '{"machines":[{"target":"op@192.168.77.2"}]}',
      prompt: "all",
    });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(h.io.stderr).toContain("error: `all` has nothing to take: every candidate above may already be a member of this crew.");
    expect(h.calls).toHaveLength(0);
  });

  test("every candidate already enrolled is a refusal, and it says which", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      ops: { nas: { sshHost: "nas-box", path: REMOTE_CHECKOUT, port: 8787, recordedAt: T0 } },
      sshConfig: "Host nas-box",
    });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("every candidate above is already a member of this crew");
    expect(h.calls).toHaveLength(0);
  });

  test("the resolver spawns nothing but `ssh -G`, over a config with ProxyCommand and Include", async () => {
    const h = harness({
      sshConfig: [
        "Host bastion",
        "  HostName bastion.example",
        "Host attic",
        "  ProxyCommand corkscrew proxy 8080 %h %p",
        "Match host attic exec \"corkscrew --probe\"",
        "  ForwardAgent yes",
        "Include work/hosts",
      ].join("\n"),
      extraFiles: { [`${HOME}/.ssh/work/hosts`]: "Host office\n  ProxyJump bastion" },
      machines: "[]",
      resolve: {},
      prompt: "",
    });
    expect(await run(h, [])).toBe(EXIT.STATE);
    // The recorded spawns, in full: the machine list, then one `ssh -G` per alias. No ProxyCommand
    // ran, no connection was made, and no leg script reached the transport.
    expect(h.exec.calls).toEqual([
      "herdr machine list --json",
      "hc machine ls --json",
      "ssh -G -- bastion",
      "ssh -G -- attic",
      "ssh -G -- office",
    ]);
    expect(h.exec.calls.every((c) => !c.startsWith("ssh") || c.startsWith("ssh -G "))).toBe(true);
    expect(h.exec.calls.some((c) => c.includes("corkscrew"))).toBe(false);
    expect(h.calls).toHaveLength(0);
  });

  test("a broken herdr is one warn line and no candidates, never a failure", async () => {
    const h = harness({ sshConfig: "Host attic", machines: "{ not a list }", prompt: "1" });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.io.stderr.filter((l) => l.startsWith("warn: `herdr machine list --json`"))).toHaveLength(1);
    expect(text(h.io)).toContain("probing attic…");
  });

  test("a core source: sandboxes are hidden, a via machine is greyed, and the pick takes the rest", async () => {
    const h = harness({
      coreMachines: JSON.stringify({
        machines: [
          { target: "dev@workshop", name: "workshop", via: false, temporary: false },
          { target: "sbx-1", name: "sandbox", temporary: true },
          { target: "dev@vps", name: "vps", via: true, temporary: false },
        ],
      }),
      prompt: "1",
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.io.stdout.slice(0, 5)).toEqual([
      "Candidate hosts on this machine:",
      "",
      "   1  dev@workshop  herdr-core",
      "      dev@vps       herdr-core  cannot be added: reached through a command of its own, not plain ssh; type an address ssh can reach, or add it to ~/.ssh/config",
      "",
    ]);
    expect(text(h.io)).toContain("probing dev@workshop…");
    expect(text(h.io)).not.toContain("warn:");
  });

  test("a greyed via row reached through an ssh hop says to add the hop first, or type its address", async () => {
    const h = harness({
      coreMachines: JSON.stringify({
        machines: [{ target: "dev@workshop" }, { target: "ssh -p 2222 dev@10.0.0.7", name: "box", via: true }],
      }),
      prompt: "1",
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.io.stdout[3]).toBe(
      "      ssh -p 2222 dev@10.0.0.7  herdr-core  cannot be added: reached through dev@10.0.0.7; add dev@10.0.0.7 first, or type its address",
    );
  });

  test("typing a blocked machine's name is refused with its reason, and nothing runs", async () => {
    const h = harness({
      coreMachines: '{"machines":[{"target":"dev@workshop"},{"target":"vps","via":true}]}',
      prompt: "vps",
    });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain('error: "vps" cannot be added: reached through a command of its own, not plain ssh; type an address ssh can reach, or add it to ~/.ssh/config.');
    expect(h.calls).toHaveLength(0);
  });

  test("a core whose only machines are blocked offers nothing and says so", async () => {
    const h = harness({ coreMachines: '{"machines":[{"target":"vps","via":true}]}' });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("no candidate above can be added");
    expect(h.calls).toHaveLength(0);
  });

  test("a stopped core is silent: no warning and no candidates", async () => {
    const h = harness({
      coreStopped: true,
      sshConfig: "Host attic",
      prompt: "",
    });
    expect(await run(h, [])).toBe(EXIT.STATE);
    expect(h.exec.calls).toContain("hc machine ls --json");
    expect(text(h.io)).not.toContain("warn:");
    expect(h.io.stdout.some((l) => l.includes("attic"))).toBe(true);
  });

  // ── NO SSH ARGUMENT INJECTION FROM THE LIST (M84 hardening) ──────────────────
  // The core's list is another program's JSON. A name that ssh could read as an option, that holds
  // whitespace, shell syntax or a control character is never a row: one refusal line, the rest of
  // the list stays, and no `ssh` of any kind is spawned for it.
  const refusedNames: [what: string, target: string, shown: string][] = [
    ["a leading dash", "-oProxyCommand=touch", "-oProxyCommand=touch"],
    ["whitespace", "attic lan", "attic lan"],
    ["a shell metacharacter", "attic;reboot", "attic;reboot"],
    ["a command substitution", "$(reboot)", "$(reboot)"],
    ["a control character", "attic\u001b[2J", "attic\\x1b[2J"],
  ];
  for (const [what, target, shown] of refusedNames) {
    test(`a Herdr machine name with ${what} is refused, named once, and never reaches ssh`, async () => {
      const h = harness({
        coreMachines: JSON.stringify({ machines: [{ target }, { target: "op@vps" }] }),
        resolve: { "op@vps": "user op\nhostname vps\nport 22" },
        prompt: "1",
      });
      expect(await run(h, [])).toBe(EXIT.OK);
      expect(h.io.stderr).toContain(`refused: Herdr machine name "${shown}" is not a valid host`);
      // The refused name is not on the list, and the good row is number 1.
      expect(h.io.stdout.some((l) => l.includes(target))).toBe(false);
      expect(h.io.stdout.some((l) => l.startsWith("   1  op@vps"))).toBe(true);
      // Nothing was resolved or dialled for it: the only `ssh` spawn is `-G` for the good row.
      expect(h.exec.calls.filter((c) => c.startsWith("ssh "))).toEqual(["ssh -G -- op@vps"]);
      expect(h.calls.every((c) => c.host === "op@vps")).toBe(true);
    });
  }

  test("a Herdr machine name that is refused is silent in the delta that start and doctor print", async () => {
    const h = harness({ coreMachines: JSON.stringify({ machines: [{ target: "-oProxyCommand=touch" }] }), prompt: "" });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    // The whole list was refused, so the verb falls back to its usage line, with the refusal above it.
    expect(h.io.stderr).toContain('refused: Herdr machine name "-oProxyCommand=touch" is not a valid host');
    expect(h.calls).toHaveLength(0);
  });

  test("every ssh the runner starts puts `--` before the destination", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "collie-fake-ssh-"));
    try {
      const log = join(dir, "argv");
      const bin = join(dir, "bin");
      mkdirSync(bin);
      // A stub, not ssh: it records one argument per line and drains stdin.
      writeFileSync(join(bin, "ssh"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\nprintf -- '--end--\\n' >> '${log}'\ncat >/dev/null\n`);
      chmodSync(join(bin, "ssh"), 0o755);
      const runner = sshRunner("-oProxyCommand=touch", { PATH: bin }, dir);
      await runner.run("echo hi\n");
      runner.close();
      const calls = readFileSync(log, "utf8").split("--end--\n").filter((c) => c !== "");
      // The leg itself, then the control socket's `-O exit` when the runner closes.
      expect(calls).toHaveLength(2);
      const [leg, exit] = calls.map((c) => c.split("\n").filter((a) => a !== ""));
      // Every option sits before it, the destination right after it, the remote command last.
      expect(leg!.slice(leg!.indexOf("--"))).toEqual(["--", "-oProxyCommand=touch", "/bin/sh", "-s"]);
      expect(exit!.slice(exit!.indexOf("-O"))).toEqual(["-O", "exit", "--", "-oProxyCommand=touch"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a non-interactive run with candidates refuses rather than picking one", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: null });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain("it would have asked which host to add");
    expect(h.calls).toHaveLength(0);
  });

  test("an answer that names nothing on the list is refused, never guessed at", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "somewhere-else" });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain('error: "somewhere-else" is not one of the candidates above.');
    expect(h.calls).toHaveLength(0);
  });

  // ── Several hosts in one answer (M84/02) ────────────────────────────────────

  const NAS = member({ memberId: "nas", address: "100.64.10.9:8787" });
  const BUILD_BOX = member({ memberId: "build-box", address: "100.64.10.10:8787" });

  test("two picks run two four-leg runs, one confirm each, and end with a summary", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      afterEach: [leadStore({ peers: [NAS] }), leadStore({ peers: [BUILD_BOX] })],
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    const legs = ["probe", "install", "configure", "membership", "enroll"];
    expect(h.calls.map((c) => `${c.host}:${c.leg}`)).toEqual([
      ...legs.map((leg) => `attic:${leg}`),
      ...legs.map((leg) => `build-box:${leg}`),
    ]);
    expect(h.closed).toBe(2);
    // The summary is the last thing printed, one line per host, in the order they were named, and each
    // line names the multiplexer that host runs on: the rich view shows only the last verdict.
    expect(h.io.stdout.slice(-4)).toEqual([
      "",
      'attic      ✓ joined as "nas", runs on herdr',
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 2, declined 0, failed 0",
    ]);
  });

  test("the summary names a failed host's first error line, and the exit code is the worst one", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost vps\nHost build-box",
      prompt: "all",
      broken: { vps: { code: 255, stderr: "ssh: connect to host vps port 22: Connection refused", spawned: true } },
      afterEach: [leadStore({ peers: [NAS] }), leadStore({ peers: [BUILD_BOX] })],
    });
    expect(await run(h, [])).toBe(EXIT.UNREACHABLE);
    // The failed host did not stop the loop: build-box still ran its legs.
    expect(h.calls.filter((c) => c.host === "build-box" && c.leg === "enroll")).toHaveLength(1);
    expect(h.io.stdout.slice(-5)).toEqual([
      "",
      'attic      ✓ joined as "nas", runs on herdr',
      // The reason is the text before the first " — ": the clause that names what went wrong.
      "vps        ✗ ssh could not reach vps",
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 2, declined 0, failed 1",
    ]);
  });

  const REPLACEABLE = { checkout: REMOTE_CHECKOUT, checkoutgit: "yes", commit: "0".repeat(40) } as const;

  test("a warn before the error does not become the summary line", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      dirty: true,
      answers: { install: { code: 1, stderr: "disk full" } },
    });
    expect(await run(h, [])).toBe(EXIT.FAIL);
    // The dirty-checkout warn is the first stderr line of each run, and the install error follows it.
    expect(h.io.stderr[0]).toMatch(/^warn: this checkout has uncommitted changes/u);
    const lines = h.io.stdout.slice(-3, -1);
    expect(h.io.stdout.at(-1)).toBe("joined 0, declined 0, failed 2");
    expect(lines.every((l) => l.includes("✗ ") && !l.includes("warn:"))).toBe(true);
    expect(lines[0]).toMatch(/^attic {6}✗ /u);
  });

  test("a declined confirm on one host moves on to the next, and its line says so", async () => {
    // attic: the pick's own confirm (yes), then the replace confirm (no). build-box: its pick (yes).
    const answers = [true, false, true];
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      probes: { attic: REPLACEABLE },
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    h.deps.confirm = () => answers.shift() ?? false;
    expect(await run(h, [])).toBe(EXIT.STATE);
    expect(h.io.stdout.at(-3)).toBe("attic      ✗ left alone");
    expect(h.io.stdout.at(-2)).toBe('build-box  ✓ joined as "build-box", runs on herdr');
    // The replace confirm was answered No by the operator, but it is not the pick's own confirm: failed.
    expect(h.io.stdout.at(-1)).toBe("joined 1, declined 0, failed 1");
  });

  // ── A picked host gets one confirm after its probe, before anything is written ──────────────

  const PICK_QUESTION = (host: string, id: string, who: string = host): string =>
    `Add ${who} to this crew as "${id}"? It installs Collie on ${host} over ssh and joins it.`;

  /** Record each question with what had been said and which legs had run when it was asked. */
  function recordQuestions(h: Harness, answer: (n: number) => boolean | null): { question: string; said: string[]; legs: string[] }[] {
    const asked: { question: string; said: string[]; legs: string[] }[] = [];
    h.deps.confirm = (question) => {
      asked.push({ question, said: [...h.io.stdout], legs: h.calls.map((c) => `${c.host}:${c.leg}`) });
      return answer(asked.length - 1);
    };
    return asked;
  }

  test("a picked host asks its question after the facts and before the install leg", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1" });
    const asked = recordQuestions(h, () => true);
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(asked.map((a) => a.question)).toEqual([PICK_QUESTION("attic", "attic")]);
    const [first] = asked;
    // The probe ran, nothing else did, and the facts are on screen.
    expect(first!.legs).toEqual(["attic:probe"]);
    expect(first!.said.some((l) => l.includes("(what this lead will dial)"))).toBe(true);
    expect(first!.said.some((l) => l.includes("config"))).toBe(true);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "configure", "membership", "enroll"]);
  });

  test("the question names the row's label as the member id, and --label for a single pick", async () => {
    const row = harness({
      machines: '[{"target":"op@attic.lan:22","label":"Attic Box"}]',
      resolve: { "op@attic.lan:22": "user op\nhostname attic.lan\nport 22" },
      prompt: "1",
    });
    const rowAsked = recordQuestions(row, () => true);
    expect(await run(row, [])).toBe(EXIT.OK);
    expect(rowAsked.map((a) => a.question)).toEqual([
      PICK_QUESTION("op@attic.lan:22", "attic-box", "Attic Box (op@attic.lan)"),
    ]);

    const flagged = harness({ sshConfig: "Host attic", prompt: "1" });
    const flagAsked = recordQuestions(flagged, () => true);
    expect(await run(flagged, ["--label", "desk"])).toBe(EXIT.OK);
    expect(flagAsked.map((a) => a.question)).toEqual([PICK_QUESTION("attic", "desk")]);
  });

  test("a declined pick writes nothing, says so, and the next pick still runs", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    const asked = recordQuestions(h, (n) => n > 0);
    // A decline alone is not a failure: attic was declined and build-box joined, so the run is clean.
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(asked.map((a) => a.question)).toEqual([
      PICK_QUESTION("attic", "attic"),
      PICK_QUESTION("build-box", "build-box"),
    ]);
    // attic got its probe and nothing else: no install, no bind write, no invite, no enroll.
    expect(h.calls.filter((c) => c.host === "attic").map((c) => c.leg)).toEqual(["probe"]);
    expect(h.bundles).toBe(1);
    // build-box alone joined: a join restarts the lead twice, and attic caused none of it.
    expect(h.restarts).toBe(2);
    expect(h.io.stdout).toContain("left alone — nothing was installed or enrolled on attic.");
    expect(h.io.stderr.some((l) => l.startsWith("error:"))).toBe(false);
    expect(h.calls.filter((c) => c.host === "build-box" && c.leg === "enroll")).toHaveLength(1);
    expect(h.closed).toBe(2);
    expect(h.io.stdout.slice(-3)).toEqual([
      "attic      ✗ declined",
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 1, declined 1, failed 0",
    ]);
  });

  test("a single declined pick ends with the state exit code and no write", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1", confirm: false });
    expect(await run(h, [])).toBe(EXIT.STATE);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
    expect(h.bundles).toBe(0);
    expect(h.io.stdout).toContain("left alone — nothing was installed or enrolled on attic.");
  });

  test("a pick nobody can answer for aborts the loop after the first host", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2", confirm: null });
    expect(await run(h, [])).toBe(EXIT.FAIL);
    expect(h.calls.map((c) => `${c.host}:${c.leg}`)).toEqual(["attic:probe"]);
    expect(h.io.stderr).toContain("✗ declined (no terminal to confirm)");
    // The host that was never asked is listed with the same refusal, and the count says all failed.
    expect(h.io.stdout.slice(-3)).toEqual([
      "attic      ✗ declined (no terminal to confirm)",
      "build-box  ✗ declined (no terminal to confirm)",
      "joined 0, declined 0, failed 2",
    ]);
  });

  test("the question names the address ssh really dials, so a name that maps elsewhere is visible", async () => {
    // Herdr calls the machine `workshop`; the address behind that name is not workshop's.
    const mapped = harness({ coreMachines: '{"machines":[{"target":"op@198.51.100.7","name":"workshop"}]}', prompt: "1" });
    const mappedAsked = recordQuestions(mapped, () => true);
    expect(await run(mapped, [])).toBe(EXIT.OK);
    expect(mappedAsked.map((a) => a.question)).toEqual([
      'Add workshop (op@198.51.100.7) to this crew as "workshop"? It installs Collie on op@198.51.100.7 over ssh and joins it.',
    ]);

    // An ssh config alias shows the user, host and port ssh resolves it to (22 is left unsaid).
    const alias = harness({
      sshConfig: "Host attic",
      resolve: { attic: "user op\nhostname attic.lan\nport 2222" },
      prompt: "1",
    });
    const aliasAsked = recordQuestions(alias, () => true);
    expect(await run(alias, [])).toBe(EXIT.OK);
    expect(aliasAsked.map((a) => a.question)).toEqual([PICK_QUESTION("attic", "attic", "attic (op@attic.lan:2222)")]);
  });

  // ── NO TERMINAL: A PICKED HOST READS AS NO (M84 hardening) ───────────────────

  test("with no terminal the list's own question is refused, and nothing is dialled", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1" });
    h.deps.terminal = () => false;
    const asked = recordQuestions(h, () => true);
    expect(await run(h, [])).toBe(EXIT.USAGE);
    // The list's own question is refused first: nobody can answer it either.
    expect(h.calls).toHaveLength(0);
    expect(asked).toEqual([]);
  });

  test("a pick that reaches its confirm with no terminal prints the refusal and fails", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1", confirm: null });
    expect(await run(h, [])).toBe(EXIT.FAIL);
    expect(h.io.stderr).toContain("✗ declined (no terminal to confirm)");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
    expect(h.io.stdout.some((l) => l.includes("joined"))).toBe(false);
  });

  test("a host named on the command line is added with no terminal and no confirm, as before", async () => {
    const h = harness();
    h.deps.terminal = () => false;
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toContain("enroll");
    expect(h.io.stderr).not.toContain("✗ declined (no terminal to confirm)");
  });

  test("with no terminal, picks that reach the run anyway are declined without one ssh byte", async () => {
    // The terminal goes away between the list's question and the picks (the first read says yes).
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2" });
    let calls = 0;
    h.deps.terminal = () => calls++ === 0;
    const asked = recordQuestions(h, () => true);
    expect(await run(h, [])).toBe(EXIT.FAIL);
    expect(h.calls).toHaveLength(0);
    expect(asked).toEqual([]);
    expect(h.io.stdout.slice(-3)).toEqual([
      "attic      ✗ declined (no terminal to confirm)",
      "build-box  ✗ declined (no terminal to confirm)",
      "joined 0, declined 0, failed 2",
    ]);
  });

  test("with no terminal a single listed pick prints the one refusal line", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1" });
    let calls = 0;
    h.deps.terminal = () => calls++ === 0;
    expect(await run(h, [])).toBe(EXIT.FAIL);
    expect(h.calls).toHaveLength(0);
    expect(h.io.stderr).toEqual(["✗ declined (no terminal to confirm)"]);
  });

  // ── MULTI-PICK SUMMARY (M84 hardening) ───────────────────────────────────────

  // One exit rule for one pick and for many: a failure keeps its code, a join with no failure is OK
  // (declines or not), and nothing joined with no failure is STATE, the "Nothing was added" code.
  test("every pick declined ends with STATE, like a single decline and like Enter on the list", async () => {
    const all = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2", confirm: false });
    expect(await run(all, [])).toBe(EXIT.STATE);
    expect(all.io.stdout.slice(-3)).toEqual([
      "attic      ✗ declined",
      "build-box  ✗ declined",
      "joined 0, declined 2, failed 0",
    ]);
    expect(all.calls.map((c) => c.leg)).not.toContain("enroll");

    const single = harness({ sshConfig: "Host attic", prompt: "1", confirm: false });
    expect(await run(single, [])).toBe(EXIT.STATE);

    const blank = harness({ sshConfig: "Host attic", prompt: "" });
    expect(await run(blank, [])).toBe(EXIT.STATE);
  });

  test("a join with declines and no failure is OK, and a failure beside a join keeps its own code", async () => {
    const declined = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    recordQuestions(declined, (n) => n > 0);
    expect(await run(declined, [])).toBe(EXIT.OK);

    const failed = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      broken: { attic: { code: 255, stderr: "ssh: connect to host attic port 22: Connection refused", spawned: true } },
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    expect(await run(failed, [])).toBe(EXIT.UNREACHABLE);
  });

  test("a decline plus a failure ends non-zero, and the count says which was which", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost vps\nHost build-box",
      prompt: "all",
      broken: { vps: { code: 255, stderr: "ssh: connect to host vps port 22: Connection refused", spawned: true } },
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    const asked = recordQuestions(h, (n) => n !== 0);
    expect(await run(h, [])).toBe(EXIT.UNREACHABLE);
    // pick two failing did not stop pick three
    expect(h.calls.filter((c) => c.host === "build-box" && c.leg === "enroll")).toHaveLength(1);
    expect(asked).toHaveLength(2);
    expect(h.io.stdout.slice(-5)).toEqual([
      "",
      "attic      ✗ declined",
      "vps        ✗ ssh could not reach vps",
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 1, declined 1, failed 1",
    ]);
  });

  test("a stale peer in a multi pick is a failure with its reason in the summary", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      probes: { attic: { checkout: REMOTE_CHECKOUT, commit: COMMIT } },
      afterEach: [leadStore({ peers: [BUILD_BOX] })],
    });
    const base = h.deps.remote;
    h.deps.remote = (host) => {
      const runner = base(host);
      return {
        ...runner,
        run: async (script, stdin) =>
          host === "attic" && script.includes("crew status --no-probe")
            ? { code: 0, stdout: "crew   the herd  (crew-1)\nmode   peer\nself   attic  abcd…", stderr: "", spawned: true }
            : runner.run(script, stdin),
      };
    };
    expect(await run(h, [])).toBe(EXIT.STATE);
    expect(h.io.stdout.slice(-3)).toEqual([
      expect.stringMatching(/^attic {6}✗ not joined: attic still answers as a member of this crew, but this lead holds no record of it\./u),
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 1, declined 0, failed 1",
    ]);
  });

  test("a typed host asks nothing", async () => {
    const h = harness();
    const asked = recordQuestions(h, () => true);
    expect(await run(h)).toBe(EXIT.OK);
    expect(asked).toEqual([]);
  });

  test("a confirm nobody can answer stops the loop after the first host", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2", confirm: null, probes: { attic: REPLACEABLE } });
    expect(await run(h, [])).toBe(EXIT.FAIL);
    expect(new Set(h.calls.map((c) => c.host))).toEqual(new Set(["attic"]));
    expect(text(h.io)).toContain("✗ declined (no terminal to confirm)");
  });

  test("--label with two picks is refused before any ssh, and the single pick keeps it", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2" });
    expect(await run(h, ["--label", "desk"])).toBe(EXIT.USAGE);
    expect(h.io.stderr).toContain("error: --label names one machine; pick one host or drop the flag.");
    expect(h.calls).toHaveLength(0);

    const one = harness({ sshConfig: "Host attic\nHost build-box", prompt: "2" });
    expect(await run(one, ["--label", "desk"])).toBe(EXIT.OK);
    expect(one.calls.find((c) => c.leg === "enroll")!.script).toContain("'--label' 'desk'");
    expect(one.io.stdout.some((l) => l.includes("(from"))).toBe(false);
  });

  test("--peer-address with two picks is refused before any ssh; each host gives its own address", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 2" });
    expect(await run(h, ["--peer-address", "192.168.77.2"])).toBe(EXIT.USAGE);
    expect(h.io.stderr).toEqual([
      "error: --peer-address names one machine; drop the flag, and each picked host is asked for its own address.",
    ]);
    expect(h.calls).toHaveLength(0);

    const one = harness({ sshConfig: "Host attic\nHost build-box", prompt: "2" });
    expect(await run(one, ["--peer-address", "192.168.77.2"])).toBe(EXIT.OK);
    expect(text(one.io)).toContain("192.168.77.2:8787 (what this lead will dial)");
  });

  test("a host with no multiplexer decided keeps the line as it was: no mux is named", async () => {
    // attic has no mux set and none running; build-box keeps the herdr its `.env` already names.
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      probes: { attic: { envmux: "" } },
      answers: { "mux-probe": { stdout: muxProbeOut([]) } },
      afterEach: [leadStore({ peers: [NAS] }), leadStore({ peers: [BUILD_BOX] })],
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.io.stdout.slice(-3)).toEqual([
      'attic      ✓ joined as "nas"',
      'build-box  ✓ joined as "build-box", runs on herdr',
      "joined 2, declined 0, failed 0",
    ]);
  });

  test("a wrapped reason ends at its dash, not in the middle of the sentence", async () => {
    const h = harness({
      sshConfig: "Host attic\nHost build-box",
      prompt: "1 2",
      answers: {
        enroll: {
          code: 1,
          stderr:
            "error: refusing to enroll over http:// — the invite token and the crew secret would cross the\n" +
            "       network in the clear.\n",
        },
      },
    });
    expect(await run(h, [])).not.toBe(EXIT.OK);
    expect(h.io.stdout.slice(-3)).toEqual([
      "attic      ✗ refusing to enroll over http://",
      "build-box  ✗ refusing to enroll over http://",
      "joined 0, declined 0, failed 2",
    ]);
  });

  test("one unknown token in a list adds nothing, and the error names the token", async () => {
    const h = harness({ sshConfig: "Host attic\nHost build-box", prompt: "1 nowhere" });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain('error: "nowhere" is not one of the candidates above.');
    expect(h.calls).toHaveLength(0);
  });

  test("a blocked name inside a list is refused with its reason, and nothing runs", async () => {
    const h = harness({
      coreMachines: '{"machines":[{"target":"dev@workshop"},{"target":"vps","via":true}]}',
      prompt: "1 vps",
    });
    expect(await run(h, [])).toBe(EXIT.USAGE);
    expect(text(h.io)).toContain('error: "vps" cannot be added: reached through a command of its own, not plain ssh; type an address ssh can reach, or add it to ~/.ssh/config.');
    expect(h.calls).toHaveLength(0);
  });

  test("a row's name reaches the join as --label, is printed as a fact, and the ops record keeps its source", async () => {
    const h = harness({
      coreMachines: '{"machines":[{"target":"dev@workshop","name":"workshop"}]}',
      prompt: "1",
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.calls.find((c) => c.leg === "enroll")!.script).toContain("'--label' 'workshop'");
    expect(h.io.stdout.some((l) => /^✓ label {6}workshop \(from herdr-core\)$/u.test(l))).toBe(true);
    expect(JSON.parse(h.ops.contents()!).members.nas.source).toBe("herdr-core");
  });

  test("--label beats a row's name, and says nothing about it", async () => {
    const h = harness({
      coreMachines: '{"machines":[{"target":"dev@workshop","name":"workshop"}]}',
      prompt: "1",
    });
    expect(await run(h, ["--label", "desk"])).toBe(EXIT.OK);
    const script = h.calls.find((c) => c.leg === "enroll")!.script;
    expect(script).toContain("'--label' 'desk'");
    expect(script).not.toContain("workshop'");
    expect(h.io.stdout.some((l) => l.includes("(from"))).toBe(false);
  });

  test("a row name the join cannot use is dropped with one line, and the hostname default applies", async () => {
    const h = harness({
      coreMachines: '{"machines":[{"target":"dev@workshop","name":"🖥️ !!"}]}',
      prompt: "1",
    });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.calls.find((c) => c.leg === "enroll")!.script).not.toContain("--label");
    expect(h.io.stdout.filter((l) => l.startsWith("warn: herdr-core names this machine"))).toHaveLength(1);
    expect(h.io.stdout.some((l) => l.startsWith("✓ label "))).toBe(false);
  });

  test("a row with no name, a typed host and an ssh config host pass no --label and record no source", async () => {
    const h = harness({ sshConfig: "Host attic", prompt: "1" });
    expect(await run(h, [])).toBe(EXIT.OK);
    expect(h.calls.find((c) => c.leg === "enroll")!.script).not.toContain("--label");
    const typed = harness();
    expect(await run(typed)).toBe(EXIT.OK);
    expect(typed.calls.find((c) => c.leg === "enroll")!.script).not.toContain("--label");
    expect(JSON.parse(typed.ops.contents()!).members.nas.source).toBeNull();
  });

  test("one pick reads exactly as a single run: no summary, no extra blank line", async () => {
    const one = harness({ sshConfig: "Host attic", prompt: "1" });
    const typed = harness();
    expect(await run(one, [])).toBe(EXIT.OK);
    expect(await run(typed, ["attic"])).toBe(EXIT.OK);
    const runLines = one.io.stdout.slice(one.io.stdout.indexOf("probing attic…"));
    expect(runLines).toEqual(typed.io.stdout.slice(typed.io.stdout.indexOf("probing attic…")));
    expect(runLines.at(-1)).toMatch(/^✓ "nas" is a member/u);
  });

  test("a peer refuses: peers are added from the lead", async () => {
    const h = harness({ store: leadStore({ lead: member({ memberId: "desk", role: "lead" }) }) });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("peers are added from the lead");
  });

  // #248, second half: a lead installed by install.sh has no commit to push, and it no longer stops
  // there. It installs the member from the release it runs itself, over the same ssh.
  test("a binary lead installs the member from its own release, and bundles nothing", async () => {
    const h = releaseHarness();
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "configure", "membership", "enroll"]);
    expect(h.bundles).toBe(0);
    const install = h.calls.find((c) => c.leg === "install")!;
    // The payload IS Collie's own installer, out of this binary — never fetched on the far machine.
    expect(install.stdin!.startsWith("#!/bin/sh\n")).toBe(true);
    expect(install.stdin).toContain("Collie's installer");
    expect(install.stdin).toBe(INSTALLER_SH);
    expect(install.script).toContain(`COLLIE_TAG='v${VERSION}'`);
    expect(install.script).toContain("COLLIE_DIR=\"$DIR\"");
    expect(install.script).toContain(`DIR='${REMOTE_HOME}/.local/share/collie'`);
    expect(text(h.io)).toContain(`installing v${VERSION} from AltanS/collie`);
    expect(text(h.io)).toContain('✓ "nas" is a member of "the herd"');
  });

  test("a packaged lead takes the same route — its members take releases too", async () => {
    const h = releaseHarness({ installKind: { kind: "packaged" } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toContain("install");
    expect(h.bundles).toBe(0);
  });

  test("a peer is told it is a peer before it is told what kind of install it is", async () => {
    const h = harness({
      store: leadStore({ lead: member({ memberId: "desk", role: "lead" }) }),
      installKind: { kind: "binary" },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).not.toContain("binary install");
  });

  test("green-field: four legs, in order, and a non-provisional member at the end", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "configure", "membership", "enroll"]);
    expect(text(h.io)).toContain('✓ "nas" is a member of "the herd"');
    // The bind the lead will dial, written from a value READ off the remote (ADR 0015).
    expect(h.calls[2]!.script).toContain("printf 'COLLIE_HOST=%s\\n' '100.64.10.9'");
    expect(h.calls[4]!.script).toContain("'--address' '100.64.10.9:8787'");
  });

  // Q2: the probe is one `ss -ltn` at one instant. Over a unit that crash-loops on a five-second
  // timer the port is genuinely idle for most of every cycle, so `free` claimed a durable property
  // the probe never observed. It now reports what it saw, and when.
  test("an idle port is reported as an observation, not as a property", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    expect(text(h.io)).toContain("nothing was listening just now");
    expect(text(h.io)).not.toContain("8787 free");
  });

  test("a COLLIE_PUBLIC_URL lead address is used, and named once so it is not a silent steer", async () => {
    const h = harness({ env: { COLLIE_PUBLIC_URL: "https://collie.example.com" } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(text(h.io)).toContain("lead address https://collie.example.com (from COLLIE_PUBLIC_URL)");
    // …and it is what the peer is actually told to dial, not just what was printed.
    expect(h.calls.find((c) => c.leg === "enroll")!.script).toContain("'https://collie.example.com'");
  });

  // Issue 334: the derived front door was the BARE tailnet name, which `collie join` reads as the lead's
  // own listener (`https://<name>:8787`). A lead behind `tailscale serve` is on 127.0.0.1 there, so the
  // peer saw "Unable to connect". The string handed to the remote join must dial 443 on its own.
  test("the lead address handed to the remote join dials 443, not the listener port", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    const script = h.calls.find((c) => c.leg === "enroll")!.script;
    expect(script).toContain("'https://desk.tail.ts.net'");
    expect(script).not.toContain("'desk.tail.ts.net'");
    // What `join` actually dials for that string: no :8787 anywhere.
    expect(enrollUrl("https://desk.tail.ts.net")).toBe("https://desk.tail.ts.net/crew/v1/enroll");
  });

  test("a front door moved off 443 keeps its port, and the scheme stays out of it", async () => {
    const h = harness({ servePort: 8443 });
    expect(await run(h)).toBe(EXIT.OK);
    const script = h.calls.find((c) => c.leg === "enroll")!.script;
    expect(script).toContain("'desk.tail.ts.net:8443'");
    expect(enrollUrl("desk.tail.ts.net:8443")).toBe("https://desk.tail.ts.net:8443/crew/v1/enroll");
  });

  test("the control socket is torn down on every exit path, including a failure", async () => {
    const ok = harness();
    await run(ok);
    expect(ok.closed).toBe(1);
    const bad = harness({ answers: { probe: { spawned: false, code: 127, stderr: "no ssh" } } });
    await run(bad);
    expect(bad.closed).toBe(1);
  });

  test("the minted token appears ONLY in stdin — never in a script, never in the transcript", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    const enroll = h.calls.find((c) => c.leg === "enroll")!;
    const [token, fingerprint] = enroll.stdin!.split(".");
    expect(fingerprint).toBe(fp("desk"));
    expect(token).toBeTruthy();
    for (const call of h.calls) {
      expect(call.script).not.toContain(token!);
      if (call.leg !== "enroll") expect(call.stdin ?? "").not.toContain(token!);
    }
    expect(text(h.io)).not.toContain(token!);
  });

  // F8: `--peer-address 192.168.77.2:8787` was concatenated with `--port`, printed as
  // `192.168.77.2:8787:8787`, and written into the member's COLLIE_HOST — an address `Bun.serve` can
  // never bind. The member was left half-enrolled with a dead service.
  test("a --peer-address that is not a bare host is refused BEFORE any ssh runs", async () => {
    for (const bad of [
      "192.168.77.2:8787",
      "https://192.168.77.2",
      "192.168.77.2/collie",
      "op@192.168.77.2",
      "[fd7a::1]:8787",
      "[fd7a::1]",
      " 192.168.77.2 ",
    ]) {
      const h = harness();
      expect(await run(h, ["nas.example", "--peer-address", bad])).toBe(EXIT.USAGE);
      // The whole point of the finding: nothing was pushed, built, written or restarted.
      expect(h.calls).toHaveLength(0);
      expect(h.restarts).toBe(0);
      expect(text(h.io)).toContain("is not a bind address");
      expect(text(h.io)).toContain("Give a BARE HOST");
      expect(text(h.io)).toContain("--port");
    }
  });

  test("a bare host — name, IPv4 or an unbracketed IPv6 literal — is accepted", async () => {
    for (const good of ["192.168.77.2", "collie-2.tail1234.ts.net", "fd7a::1"]) {
      const h = harness();
      expect(await run(h, ["nas.example", "--peer-address", good])).toBe(EXIT.OK);
      expect(h.calls[2]!.script).toContain(`printf 'COLLIE_HOST=%s\\n' '${good}'`);
    }
  });

  // F9: the refusal came from `collie join` on the FAR machine, after the bundle push, the remote
  // build, the .env write and two lead restarts — and it named `--insecure`, which `crew add` does
  // not accept. Re-running with the flag produced the identical refusal: a closed loop with no exit.
  test("an http:// lead address is refused at parse time, naming a remedy that exists", async () => {
    for (const [args, env] of [
      [["nas.example", "--address", "http://192.168.77.1:8787"], {}],
      [["nas.example"], { COLLIE_PUBLIC_URL: "http://192.168.77.1:8787" }],
    ] as const) {
      const h = harness({ env });
      expect(await run(h, [...args])).toBe(EXIT.USAGE);
      expect(h.calls).toHaveLength(0);
      expect(h.restarts).toBe(0);
      const said = text(h.io);
      expect(said).toContain("in the clear");
      expect(said).toContain("`crew add` has no --insecure and will not get one");
      expect(said).toContain("collie join <lead-address> <token> --insecure` THERE");
      expect(said).toContain("Nothing was pushed, built or restarted.");
    }
  });

  test("https:// and a scheme-less address are untouched", async () => {
    const flagged = harness();
    expect(await run(flagged, ["nas.example", "--address", "https://collie.example.com"])).toBe(EXIT.OK);
    const bare = harness();
    expect(await run(bare, ["nas.example", "--address", "collie.example.com:8787"])).toBe(EXIT.OK);
  });

  test("a value typed at the prompt is held to the same rule", async () => {
    const h = harness({ prompt: "192.168.77.2:8787", answers: { probe: { stdout: probeOut({ address: "" }) } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("is not a bind address");
    // The prompt comes after leg 1, so the probe has run — but nothing was installed or written.
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("the lead is restarted so its running bridge can answer the invite", async () => {
    const h = harness();
    await run(h);
    // Once for the invite, once so the new member takes effect. Both are the same reason the other
    // crew verbs restart: the trust store is read once per process.
    expect(h.restarts).toBe(2);
  });
});

// ── Error families ───────────────────────────────────────────────────────────

describe("the three error families", () => {
  test("ssh never started is UNREACHABLE, and says so", async () => {
    const h = harness({ answers: { probe: { spawned: false, code: 127, stderr: "no `ssh` on this machine" } } });
    expect(await run(h)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("could not start ssh");
  });

  test("ssh's own 255 is UNREACHABLE", async () => {
    const h = harness({ answers: { probe: { code: 255, stderr: "ssh: connect to host nas.example port 22: No route to host" } } });
    expect(await run(h)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("No route to host");
    expect(text(h.io)).not.toContain("ssh-add");
  });

  test("a publickey refusal adds the `ssh-add` hint — keyed off ssh's actual stderr", async () => {
    const h = harness({
      answers: { probe: { code: 255, stderr: "pat@nas.example: Permission denied (publickey,password)." } },
    });
    expect(await run(h)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("`ssh-add`");
  });

  test("an answer this build cannot read is FAIL, not a probe that said no", async () => {
    const h = harness({ answers: { probe: { code: 0, stdout: "sh: 1: Syntax error" } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("something this build cannot read");
  });

  test("a missing prerequisite is FAIL with one install hint each", async () => {
    for (const [tool, needle] of [
      ["git", "no `git`"],
      ["bun", "https://bun.sh"],
      ["herdr", "discussion #67"],
    ] as const) {
      const h = harness({ answers: { probe: { stdout: probeOut({ [tool]: "" }) } } });
      expect(await run(h)).toBe(EXIT.FAIL);
      expect(text(h.io)).toContain(needle);
      expect(h.calls).toHaveLength(1);
    }
  });

  test("Herdr present but no config dir stops legibly, naming what was asked", async () => {
    const h = harness({ answers: { probe: { stdout: probeOut({ configdir: "" }) } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("plugin config-dir herdr.collie");
    expect(text(h.io)).toContain("never invents a path it did not observe");
  });

  test("a failed remote build is FAIL, and the checkout is left in place", async () => {
    const h = harness({ answers: { install: { code: 24, stderr: "error: the build failed on this machine" } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("was left in place");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install"]);
  });

  test("the quoted line is the install script's own verdict, not git's first warning", async () => {
    // The field shape: `git fetch` warns harmlessly on the way in, and the build dies further down.
    // Quoting the first line said "updateshallow is ignored", which is not why anything failed.
    const h = harness({
      answers: {
        install: {
          code: 24,
          stderr: [
            'warning: option "updateshallow" is ignored for a bundle',
            "error: Cannot find package 'commander' from '/home/pat/.collie/cli/main.ts'",
            "error: the build failed on this machine",
          ].join("\n"),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("the install failed on nas.example — error: the build failed on this machine");
    expect(text(h.io)).not.toContain("updateshallow");
  });

  test("a leg that died before its own verdict is still quoted", async () => {
    const h = harness({ answers: { install: { code: 2, stderr: "sh: line 12: syntax error near unexpected token" } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("syntax error near unexpected token");
  });

  test("a port collision stops before anything is installed", async () => {
    const h = harness({ answers: { probe: { stdout: probeOut({ port: "busy" }) } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("--port");
    expect(h.calls).toHaveLength(1);
  });
});

// ── Prompts ──────────────────────────────────────────────────────────────────

describe("prompts", () => {
  const AT_ANOTHER_COMMIT = probeOut({
    checkout: REMOTE_CHECKOUT,
    commit: "0000000000000000000000000000000000000000",
    dirty: "no",
    version: "1.0.0",
  });

  test("y replaces the checkout", async () => {
    const h = harness({ confirm: true, answers: { probe: { stdout: AT_ANOTHER_COMMIT } } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toContain("install");
  });

  test("N stops with STATE and changes nothing", async () => {
    const h = harness({ confirm: false, answers: { probe: { stdout: AT_ANOTHER_COMMIT } } });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("a non-interactive run aborts legibly, naming the question — never defaulting to yes", async () => {
    const h = harness({ confirm: null, answers: { probe: { stdout: AT_ANOTHER_COMMIT } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("this run is not interactive, and it would have asked");
    expect(text(h.io)).toContain("replace it with");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("a dirty remote checkout is REFUSED rather than prompted", async () => {
    const h = harness({
      confirm: true,
      answers: {
        probe: {
          stdout: probeOut({
            checkout: REMOTE_CHECKOUT,
            commit: "0000000000000000000000000000000000000000",
            dirty: "yes",
            dirtyfiles: " M bridge/index.ts",
          }),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("git stash");
    expect(text(h.io)).toContain("will not");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  // ── F23: what an UNSET bind means, and what it does not ───────────────────
  // `collie leave` removes COLLIE_HOST and keeps COLLIE_PORT, so a machine torn down properly reads
  // back `envhost=""`, `envport="8787"`. That used to prompt `configured to bind (unset):8787` and
  // hard-stop every non-interactive run — `ssh -tt` included, since a piped `y` is not a terminal.
  describe("the bind confirmation guards an operator's value, not the absence of one", () => {
    const probed = (over: Record<string, string>): string =>
      probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, ...over });

    test("re-adding a machine that LEFT needs no terminal at all", async () => {
      // `confirm: null` is exactly a run with nowhere to ask — the shape that hard-stopped.
      const h = harness({ confirm: null, answers: { probe: { stdout: probed({ envport: "8787" }) } } });
      expect(await run(h)).toBe(EXIT.OK);
      expect(h.calls.map((c) => c.leg)).toContain("configure");
      const rendered = text(h.io);
      expect(rendered).toContain("no COLLIE_HOST");
      expect(rendered).not.toContain("(unset)");
    });

    test("an operator's own non-loopback bind is still guarded, port agreeing or not", async () => {
      const h = harness({ confirm: null, answers: { probe: { stdout: probed({ envhost: "10.9.9.9", envport: "8787" }) } } });
      expect(await run(h)).toBe(EXIT.FAIL);
      expect(h.calls.map((c) => c.leg)).not.toContain("configure");
    });

    test("the predicate, case by case", () => {
      const probe = (over: Record<string, string>) => parseProbe(probed(over))!;
      // Nothing there to preserve — the post-leave state, and a fresh machine's.
      expect(bindOverwriteConfirmation(probe({ envport: "8787" }), "100.64.10.9", 8787)).toBeNull();
      expect(bindOverwriteConfirmation(probe({}), "100.64.10.9", 8787)).toBeNull();
      // Already where this run would put it: nothing changes, so nothing is asked.
      expect(bindOverwriteConfirmation(probe({ envhost: "100.64.10.9" }), "100.64.10.9", 8787)).toBeNull();
      // A value somebody chose, about to be replaced by a different one.
      expect(bindOverwriteConfirmation(probe({ envhost: "127.0.0.1", envport: "8787" }), "100.64.10.9", 8787)).toBe(
        "127.0.0.1:8787",
      );
      // The port is a decision too, and it is named without a placeholder for the host.
      expect(bindOverwriteConfirmation(probe({ envport: "9000" }), "100.64.10.9", 8787)).toBe("100.64.10.9:9000");
    });
  });

  test("a disagreeing bind is a prompt; N is STATE", async () => {
    const stdout = probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, envhost: "127.0.0.1", envport: "8787" });
    const yes = harness({ confirm: true, answers: { probe: { stdout } } });
    expect(await run(yes)).toBe(EXIT.OK);
    expect(yes.calls.map((c) => c.leg)).toEqual(["probe", "configure", "membership", "enroll"]);
    const no = harness({ confirm: false, answers: { probe: { stdout } } });
    expect(await run(no)).toBe(EXIT.STATE);
    expect(text(no.io)).toContain("stays provisional forever");
  });

  test("no tailnet address and nobody to ask stops rather than guessing", async () => {
    const h = harness({ prompt: null, answers: { probe: { stdout: probeOut({ address: "" }) } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("--peer-address");
  });

  test("no tailnet address, but the operator supplies one", async () => {
    const h = harness({ prompt: "10.0.0.4", answers: { probe: { stdout: probeOut({ address: "" }) } } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls[2]!.script).toContain("'10.0.0.4'");
  });
});

// ── Which multiplexer the member drives (#248) ───────────────────────────────
// A member that ran two multiplexers could not restart itself: `collie join` ends in a
// `collie restart` there, and `chooseMux` refuses a non-interactive run with two sightings. The
// operator at a terminal is the LEAD's operator, so leg 3 decides and writes `COLLIE_MUX`.

describe("the mux decision", () => {
  const report = (names: readonly string[]): MuxProbeReport => ({
    explicit: null,
    found: names.map((mux) => ({ mux, evidence: `a ${mux} thing` })),
  });

  test("the pure decision, branch by branch", () => {
    // `--mux` wins outright: over a name the member already carries, and over what runs there.
    expect(muxChoice({ flag: "tmux", envmux: "herdr", answer: report(["zellij"]), leadMux: "herdr" })).toEqual({
      kind: "flag",
      mux: "tmux",
    });
    // A member that already named one is left alone, and its machine is never read.
    expect(muxChoice({ flag: null, envmux: "zellij", answer: null, leadMux: "herdr" })).toEqual({
      kind: "kept",
      mux: "zellij",
    });
    // Nothing on the lead settles it, so the member has to be asked.
    expect(muxChoice({ flag: null, envmux: "", answer: null, leadMux: "herdr" })).toEqual({ kind: "unread" });
    expect(muxChoice({ flag: null, envmux: "", answer: report([]), leadMux: null })).toEqual({ kind: "none" });
    expect(muxChoice({ flag: null, envmux: "", answer: report(["tmux"]), leadMux: "herdr" })).toEqual({
      kind: "auto",
      mux: "tmux",
    });
    // Two is the standoff. The lead's own multiplexer is carried only when it is one of them.
    expect(muxChoice({ flag: null, envmux: "", answer: report(["herdr", "tmux"]), leadMux: "herdr" })).toEqual({
      kind: "ask",
      found: report(["herdr", "tmux"]).found,
      leadDrives: "herdr",
    });
    expect(muxChoice({ flag: null, envmux: "", answer: report(["herdr", "tmux"]), leadMux: "zellij" })).toEqual({
      kind: "ask",
      found: report(["herdr", "tmux"]).found,
      leadDrives: null,
    });
  });

  test("a --mux this build cannot drive is refused BEFORE any ssh runs", async () => {
    const h = harness();
    expect(await run(h, ["nas.example", "--mux", "screen"])).toBe(EXIT.USAGE);
    expect(h.calls).toHaveLength(0);
    expect(h.restarts).toBe(0);
    expect(text(h.io)).toContain("--mux screen is not a multiplexer this build drives");
    expect(text(h.io)).toContain("durable, herdr, herdr-core, rex, tern, tmux, tuios, zellij");
  });

  test("--mux writes the name, over one the member already carries, without reading its machine", async () => {
    const h = harness();
    expect(await run(h, ["nas.example", "--mux", "tmux"])).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("mux-probe");
    const configure = h.calls.find((c) => c.leg === "configure")!;
    expect(configure.script).toContain("printf 'COLLIE_MUX=%s\\n' 'tmux'");
    // The name that goes away is named: replacing somebody's value is the case they have to see.
    expect(text(h.io)).toContain("mux        tmux (named with --mux, replaces herdr already set there)");
  });

  test("--mux that restates the member's own value does not read as a change", async () => {
    const h = harness();
    expect(await run(h, ["nas.example", "--mux", "herdr"])).toBe(EXIT.OK);
    expect(text(h.io)).toContain("mux        herdr (named with --mux, already set there)");
  });

  test("--mux on a member that named none says only what it named", async () => {
    const h = harness({ answers: { probe: { stdout: probeOut({ envmux: "" }) } } });
    expect(await run(h, ["nas.example", "--mux", "zellij"])).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("mux-probe");
    expect(text(h.io)).toContain("mux        zellij (named with --mux)");
  });

  test("a member that already names one is left alone — nothing read, nothing written", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("mux-probe");
    expect(h.calls.find((c) => c.leg === "configure")!.script).not.toContain("COLLIE_MUX");
    expect(text(h.io)).toContain("mux        herdr (already set there)");
  });

  test("exactly one running multiplexer is named and left for the member's own first start", async () => {
    const h = harness({
      answers: { probe: { stdout: probeOut({ envmux: "" }) }, "mux-probe": { stdout: muxProbeOut(["tmux"]) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toContain("mux-probe");
    expect(h.calls.find((c) => c.leg === "configure")!.script).not.toContain("COLLIE_MUX");
    expect(text(h.io)).toContain("mux        tmux (the only one running there)");
  });

  test("none running is a warning on stdout, not a stop", async () => {
    const h = harness({
      answers: { probe: { stdout: probeOut({ envmux: "" }) }, "mux-probe": { stdout: muxProbeOut([]) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.io.stdout.join("\n")).toContain(
      "warn: no multiplexer is running on nas.example. The restart that ends this run will refuse" +
        " there until one runs, or until `--mux <name>` names one; the member is enrolled either way.",
    );
    expect(h.calls.find((c) => c.leg === "configure")!.script).not.toContain("COLLIE_MUX");
  });

  test("two running is asked at the lead's terminal, and the pick is written", async () => {
    const h = harness({
      prompt: "2",
      env: { COLLIE_MUX: "herdr" },
      answers: {
        probe: { stdout: probeOut({ envmux: "" }) },
        "mux-probe": { stdout: muxProbeOut(["herdr", "tmux"]) },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    const said = text(h.io);
    expect(said).toContain("nas.example runs 2 multiplexers:");
    expect(said).toContain("1) herdr");
    // The lead's own multiplexer is stated as a fact before the question; it is never a default.
    expect(said).toContain("This lead drives herdr. The member does not have to match.");
    expect(h.calls.find((c) => c.leg === "configure")!.script).toContain("printf 'COLLIE_MUX=%s\\n' 'tmux'");
  });

  test("two running with nowhere to ask is STATE, and nothing is written", async () => {
    const h = harness({
      prompt: null,
      answers: {
        probe: { stdout: probeOut({ envmux: "" }) },
        "mux-probe": { stdout: muxProbeOut(["herdr", "tmux"]) },
      },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(h.calls.map((c) => c.leg)).not.toContain("configure");
    const said = text(h.io);
    expect(said).toContain("runs 2 multiplexers (herdr, tmux), and this run is not interactive");
    expect(said).toContain("collie crew add nas.example --mux <name>");
    expect(said).toContain("The member is installed and unchanged otherwise.");
  });

  test("an unreadable answer is the third error family — never a guess", async () => {
    const h = harness({
      answers: {
        probe: { stdout: probeOut({ envmux: "" }) },
        "mux-probe": { stdout: "Traceback: not json at all", stderr: "bad verb" },
      },
    });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(h.calls.map((c) => c.leg)).not.toContain("configure");
    expect(text(h.io)).toContain("could not read which multiplexers run on nas.example");
  });

  // The bind short-circuit used to skip the whole leg, which would now skip a COLLIE_MUX the
  // operator has just named on the command line.
  test("a bind that is already right still gets the mux written", async () => {
    const h = harness({
      answers: {
        probe: {
          stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, envhost: "100.64.10.9", envport: "8787" }),
        },
      },
    });
    expect(await run(h, ["nas.example", "--mux", "zellij"])).toBe(EXIT.OK);
    const configure = h.calls.find((c) => c.leg === "configure")!;
    expect(configure.script).toContain("printf 'COLLIE_MUX=%s\\n' 'zellij'");
    expect(text(h.io)).toContain("✓ bind       COLLIE_MUX=zellij written to");
  });
});

// ── Idempotency ──────────────────────────────────────────────────────────────

describe("re-running against the same host", () => {
  test("already at the lead's commit skips the install entirely", async () => {
    const h = harness({
      answers: { probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, version: VERSION }) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("install");
    expect(text(h.io)).toContain(`already at ${VERSION}`);
  });

  test("an already-correct bind is not rewritten", async () => {
    const h = harness({
      answers: {
        probe: {
          stdout: probeOut({
            checkout: REMOTE_CHECKOUT,
            commit: COMMIT,
            envhost: "100.64.10.9",
            envport: "8787",
          }),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "membership", "enroll"]);
    expect(text(h.io)).toContain("✓ bind       already 100.64.10.9:8787");
  });

  test("a busy port is this collie's OWN listener when a checkout is already configured for it", async () => {
    const h = harness({
      answers: {
        probe: {
          stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, envhost: "100.64.10.9", port: "busy" }),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(text(h.io)).toContain("already carries this collie");
    // An absent COLLIE_PORT is the default, not "unset" — so the bind is not rewritten either.
    expect(h.calls.map((c) => c.leg)).not.toContain("configure");
  });

  test("already a member of THIS crew is a ✓ and exit OK — nothing is minted", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: {
        probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT }) },
        membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(text(h.io)).toContain('✓ already a member of "the herd" as "nas"');
    expect(h.calls.map((c) => c.leg)).not.toContain("enroll");
    expect(h.restarts).toBe(0);
  });

  // ── THE FIELD BUG (2026-08-15) ────────────────────────────────────────────
  // A re-run against an ENROLLED peer whose checkout is behind: the push and the build landed, and
  // the machine kept answering with the old build because nothing restarted it — no `collie join`
  // runs on this path, and a join is the only thing that ever restarted a peer from `crew add`. The
  // operator had just consented to "replace it with 1.2.3"; `crew status` then still said 1.2.2.
  test("re-adding an enrolled peer whose build was replaced RESTARTS it there", async () => {
    const h = harness({
      // The peer is in this lead's roster already — which is what makes the `hello` below the lead's
      // own view of the machine it just rebuilt.
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: {
        probe: {
          stdout: probeOut({
            checkout: REMOTE_CHECKOUT,
            commit: "0000feed0000feed0000feed0000feed0000feed",
            version: "1.2.2",
            envhost: "100.64.10.9",
            dirty: "no",
          }),
        },
        membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "membership", "restart"]);
    const rendered = text(h.io);
    expect(rendered).toContain("restarting Collie on nas.example");
    // And the verdict states what it is running NOW, from the lead's own `hello` — never from the
    // probe it read before the push.
    expect(rendered).toContain(`now running ${VERSION}`);
    // The LEAD is not restarted: nothing in its own roster changed.
    expect(h.restarts).toBe(0);
  });

  // ── NO FALSE GREEN (M84 hardening) ────────────────────────────────────────
  // `crew remove` is local, so the far machine keeps answering with the crew id. Green needs THIS
  // lead's pin.
  const STALE_ANSWERS = {
    probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, envhost: "100.64.10.9" }) },
    membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
  } satisfies LegAnswers;

  test("a peer that answers as a member but has no pin on this lead is NOT green, and the run fails", async () => {
    const h = harness({ answers: STALE_ANSWERS });
    expect(await run(h)).toBe(EXIT.STATE);
    const rendered = text(h.io);
    expect(rendered).toContain(
      "✗ not joined: nas.example still answers as a member of this crew, but this lead holds no record of it. " +
        "Run `collie leave` on nas.example, then add it again.",
    );
    expect(rendered).not.toContain("✓ already a member");
    // Nothing was minted, restarted or remembered for a machine this lead does not pin.
    expect(h.calls.map((c) => c.leg)).not.toContain("enroll");
    expect(h.calls.map((c) => c.leg)).not.toContain("restart");
    expect(await h.ops.get("nas")).toBeNull();
  });

  test("a tombstoned pin is no pin: status unenrolled is not green either", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", status: "unenrolled" })] }),
      answers: STALE_ANSWERS,
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("✗ not joined: nas.example");
  });

  test("a pin for ANOTHER member id does not turn a stale peer green", async () => {
    const h = harness({ store: leadStore({ peers: [member({ memberId: "attic" })] }), answers: STALE_ANSWERS });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("✗ not joined: nas.example");
  });

  test("with a pin the green line stays exactly as it was", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: STALE_ANSWERS,
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(text(h.io)).toContain('✓ already a member of "the herd" as "nas"');
    expect(text(h.io)).not.toContain("not joined");
  });

  test("a restart that fails there is a FAILURE, and says which machine still runs the old build", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: {
        probe: {
          stdout: probeOut({
            checkout: REMOTE_CHECKOUT,
            commit: "0000feed0000feed0000feed0000feed0000feed",
            envhost: "100.64.10.9",
            dirty: "no",
          }),
        },
        membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
        restart: { code: 1, stderr: "error: the unit did not come back" },
      },
    });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("The new build is on disk there and the old one is still running");
  });

  test("round 7, point 5: a restart the member's install lock refuses names the holder, not a failed restart", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: {
        probe: {
          stdout: probeOut({
            checkout: REMOTE_CHECKOUT,
            commit: "0000feed0000feed0000feed0000feed0000feed",
            envhost: "100.64.10.9",
            dirty: "no",
          }),
        },
        membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
        restart: { code: LOCK_HELD_EXIT, stderr: "error: the instance next of this install is updating; nothing was changed" },
      },
    });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("error: Collie on nas.example was not restarted — the instance next of this install is updating.");
    expect(text(h.io)).not.toContain("`collie restart` exited 29");
  });

  test("a host key this machine has not met fails with a hint to connect once by hand", async () => {
    const h = harness({
      broken: { "nas.example": { code: 255, stderr: "Host key verification failed.\n", spawned: true } },
    });
    expect(await run(h)).toBe(EXIT.UNREACHABLE);
    expect(h.io.stderr).toContain("error: ssh could not reach nas.example — Host key verification failed.");
    expect(h.io.stderr).toContain("       connect once by hand (ssh nas.example) to accept its host key, then add it again");
    // Only the one probe went out: no prompt, no retry, no install.
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("an unchanged re-run restarts nothing — a no-op stays a no-op", async () => {
    const h = harness({
      store: leadStore({ peers: [member({ memberId: "nas", address: "100.64.10.9:8787" })] }),
      answers: {
        probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT, envhost: "100.64.10.9" }) },
        membership: { stdout: ["crew   the herd  (crew-1)", "mode   peer", "self   nas  abcd…"].join("\n") },
      },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("restart");
    expect(text(h.io)).toContain('✓ already a member of "the herd" as "nas"');
  });

  test("a member of ANOTHER crew is STATE, naming `collie leave` there — never run for you", async () => {
    const h = harness({
      answers: {
        probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, commit: COMMIT }) },
        membership: { stdout: ["crew   someone else  (crew-99)", "mode   peer", "self   nas  abcd…"].join("\n") },
      },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("`collie leave` THERE first");
    expect(h.calls.map((c) => c.leg)).not.toContain("enroll");
  });
});

// ── The release route (#248) ─────────────────────────────────────────────────
// A lead with no commit installs a member from the release it runs itself. Everything below is
// decided from ONE fact about the lead (its install kind) and ONE about the member (what Collie, if
// any, is already there) — and the member's fact comes from leg 1, never from an assumption.

describe("the release route", () => {
  /** A member that already carries an install.sh layout, at `version`. */
  const installedAt = (version: string): string =>
    probeOut({
      checkout: MEMBER_CURRENT,
      checkoutgit: "no",
      installroot: MEMBER_INSTALL_ROOT,
      version,
    });

  test("a fresh member is installed at install.sh's own default, and told how to link it", async () => {
    const h = releaseHarness();
    expect(await run(h)).toBe(EXIT.OK);
    const rendered = text(h.io);
    expect(rendered).toContain(`herdr plugin link "${MEMBER_CURRENT}"`);
    // Legs 3 and 4 address the binary behind `current`, which is the one that will be running.
    expect(h.calls.find((c) => c.leg === "membership")!.script).toContain(MEMBER_CURRENT);
    expect(h.calls.find((c) => c.leg === "enroll")!.script).toContain(MEMBER_CURRENT);
  });

  test("--path names the install root, and the probe looks behind its `current` too", async () => {
    const h = releaseHarness({ answers: { probe: { stdout: probeOut() } } });
    expect(await run(h, ["nas.example", "--path", "/srv/collie"])).toBe(EXIT.OK);
    expect(h.calls[0]!.script).toContain("for _d in '/srv/collie' '/srv/collie/current'; do");
    expect(h.calls.find((c) => c.leg === "install")!.script).toContain("DIR='/srv/collie'");
  });

  test("a member already at this release is left alone — nothing sent", async () => {
    const h = releaseHarness({ answers: { probe: { stdout: installedAt(VERSION) } } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("install");
    expect(text(h.io)).toContain(`already at ${VERSION} — nothing sent`);
  });

  // A built Collie answers `<version>+<sha>`, and the tag is the version alone.
  test("the build stamp is not a version difference", async () => {
    const h = releaseHarness({ answers: { probe: { stdout: installedAt(`${VERSION}+ab12cd3`) } } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).not.toContain("install");
  });

  test("a member at another release is asked first, then laid down beside what is there", async () => {
    const h = releaseHarness({ confirm: true, answers: { probe: { stdout: installedAt("1.0.0") } } });
    expect(await run(h)).toBe(EXIT.OK);
    const install = h.calls.find((c) => c.leg === "install")!;
    expect(install.script).toContain(`DIR='${MEMBER_INSTALL_ROOT}'`);
    expect(install.script).toContain(`COLLIE_TAG='v${VERSION}'`);
  });

  test("N at that question changes nothing", async () => {
    const h = releaseHarness({ confirm: false, answers: { probe: { stdout: installedAt("1.0.0") } } });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
    expect(text(h.io)).toContain("left alone — nothing was installed, configured or enrolled.");
  });

  test("a run with nowhere to ask aborts, naming the question in full", async () => {
    const h = releaseHarness({ confirm: null, answers: { probe: { stdout: installedAt("1.0.0") } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain(
      `nas.example has Collie 1.0.0 at ${MEMBER_INSTALL_ROOT}; replace it with ${VERSION}?`,
    );
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  // A checkout is somebody's working tree, and the remedy is one command typed there.
  test("a member running a git checkout is refused, and told the command that moves it", async () => {
    const h = releaseHarness({
      answers: { probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, checkoutgit: "yes", version: "1.0.0" }) } },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain(`collie update --to-tag v${VERSION}`);
    expect(text(h.io)).toContain("Nothing was installed, configured or enrolled.");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("a member running a git checkout at this very release is enrolled, not refused", async () => {
    const h = releaseHarness({
      answers: { probe: { stdout: probeOut({ checkout: REMOTE_CHECKOUT, checkoutgit: "yes", version: VERSION }) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "configure", "membership", "enroll"]);
  });

  test("a Collie that is neither shape is left alone and added by hand", async () => {
    const h = releaseHarness({
      answers: { probe: { stdout: probeOut({ checkout: "/opt/collie", checkoutgit: "no", version: "1.0.0" }) } },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    expect(text(h.io)).toContain("neither a git checkout nor an");
    expect(text(h.io)).toContain("`collie crew invite` here");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
  });

  test("a lead that follows a fork sends its own repo, or the member would install upstream", async () => {
    const h = releaseHarness({ env: { COLLIE_UPDATE_REPO: "me/collie" } });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.calls.find((c) => c.leg === "install")!.script).toContain("COLLIE_UPDATE_REPO='me/collie'");
  });

  test("the prerequisites are the installer's three, and git and Bun are not among them", async () => {
    for (const [tool, needle] of [
      ["curl", "no `curl` on nas.example — install curl there"],
      ["tar", "no `tar` on nas.example"],
      ["sha256", "install sha256sum or shasum there"],
    ] as const) {
      const h = releaseHarness({ answers: { probe: { stdout: probeOut({ [tool]: "" }) } } });
      expect(await run(h)).toBe(EXIT.FAIL);
      expect(text(h.io)).toContain(needle);
      expect(h.calls).toHaveLength(1);
    }
    const noToolchain = releaseHarness({ answers: { probe: { stdout: probeOut({ git: "", bun: "" }) } } });
    expect(await run(noToolchain)).toBe(EXIT.OK);
  });

  test("a lead whose own version cannot be read refuses before the first ssh byte", async () => {
    // No manifest seeded: `collieVersionBare` answers `unknown`, which is no release to pin to.
    const h = harness({ installKind: { kind: "binary" } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("there is no release to pin nas.example to");
    expect(h.calls).toHaveLength(0);
    expect(h.closed).toBe(0);
  });

  test("the installer's own diagnosis is what the operator is shown", async () => {
    const h = releaseHarness({
      answers: {
        install: {
          code: 1,
          stderr: [
            "Downloading Collie v1.2.3 for linux-x64…",
            "collie install: release v1.2.3 has no linux-x64 artifact",
          ].join("\n"),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("collie install: release v1.2.3 has no linux-x64 artifact");
    expect(text(h.io)).toContain("runs what it ran before");
  });

  // `crew-ops.json` is how a later `crew update --path` and the probe's candidate list find this
  // machine again, so what is banked is the path the binary really lives behind.
  test("how the member was reached is banked at the path that finds it again", async () => {
    const h = releaseHarness();
    expect(await run(h)).toBe(EXIT.OK);
    // SAFETY: `harness` builds `deps.ops` with `fakeOps` and nothing else ever assigns it, so the
    // `contents()` that fake adds is present on this value.
    const ops = h.deps.ops as ReturnType<typeof fakeOps>;
    expect(ops.contents()).toContain(MEMBER_CURRENT);
  });
});

describe("the bundle route meets a release member", () => {
  // Before the probe could see an install.sh layout, this push cloned a SECOND Collie into
  // `~/.collie` and left the first one running. It is now a refusal, on either side of the version.
  test("a checkout lead refuses a member that takes releases", async () => {
    const h = harness({
      answers: {
        probe: {
          stdout: probeOut({
            checkout: MEMBER_CURRENT,
            checkoutgit: "no",
            installroot: MEMBER_INSTALL_ROOT,
            version: VERSION,
          }),
        },
      },
    });
    expect(await run(h)).toBe(EXIT.STATE);
    const rendered = text(h.io);
    expect(rendered).toContain(`nas.example has a binary install at ${MEMBER_INSTALL_ROOT}`);
    expect(rendered).toContain("add");
    expect(rendered).toContain("from a lead that runs a release");
    expect(h.calls.map((c) => c.leg)).toEqual(["probe"]);
    expect(h.bundles).toBe(0);
  });
});

// ── The last line ────────────────────────────────────────────────────────────

describe("the join's outcome", () => {
  test("a refused token is REFUSED — `collie join`'s own code, passed through", async () => {
    const h = harness({ answers: { enroll: { code: EXIT.REFUSED, stderr: "error: the lead refused the token" } } });
    expect(await run(h)).toBe(EXIT.REFUSED);
    expect(text(h.io)).toContain("the lead refused the token");
  });

  test("a remote that cannot reach the lead is UNREACHABLE, and says whose ingress that is", async () => {
    const h = harness({ answers: { enroll: { code: EXIT.UNREACHABLE, stderr: "error: could not reach desk" } } });
    expect(await run(h)).toBe(EXIT.UNREACHABLE);
    expect(text(h.io)).toContain("That is the lead's ingress, not the peer's");
    // The escape hatch: an address the peer itself cannot dial (reverse proxy, one-way tailnet ACL)
    // is recoverable by re-running with an address the PEER can reach, not the lead's own view of itself.
    expect(text(h.io)).toContain("--address <an-address-the-peer-CAN-dial>");
  });

  test("joined but still provisional is FAIL, and names `collie doctor` on the remote", async () => {
    const h = harness({ reachable: false });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("still PROVISIONAL");
    expect(text(h.io)).toContain("collie doctor");
  });

  test("a join that reported success but left no member in the roster is FAIL", async () => {
    const h = harness({ after: leadStore() });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(text(h.io)).toContain("does not name a new member");
  });
});

// ── Dispatch ─────────────────────────────────────────────────────────────────

describe("dispatch", () => {
  test("`collie crew add` routes here, and the help lists it", async () => {
    const h = harness();
    expect(await cmdCrew(h.deps, ["add", "nas.example"])).toBe(EXIT.OK);
    expect(h.calls.map((c) => c.leg)).toContain("enroll");
    const usage = harness();
    await cmdCrew(usage.deps, ["nonsense"]);
    expect(text(usage.io)).toContain("add      install and enroll a peer over SSH");
  });

  test("the crew it joins is the one this lead already leads", () => {
    expect(CREW.crewId).toBe("crew-1");
  });
});

// ── `crewAddDeps().gitBundle` against a REAL git ─────────────────────────────
// The fakes above stub `gitBundle` entirely, which is exactly how the field bug (a bare commit sha
// is not a REF, so `git bundle create - <sha>` refuses with "Refusing to create empty bundle")
// survived. This suite spawns a real `git` against a throwaway repo instead.

/** {@link CrewDeps} whose `io` is the recording one, so a failure can print what the verb said. */
interface RepoCrewDeps extends CrewDeps {
  io: ReturnType<typeof capture>;
}

/** A repo-scoped env with no `PATH` surprises and no inherited `GIT_*` — see collie-cli.test.sh. */
function gitEnv(): Environment {
  return { PATH: process.env.PATH, LC_ALL: "C" };
}

function minimalCrewDeps(root: string): RepoCrewDeps {
  const storeIo: TrustStoreIo = { read: async () => null, write: async () => {} };
  return {
    host: hostFor("linux"),
    ctx: context(gitEnv(), { root }),
    io: capture(),
    exec: realExec(gitEnv(), root),
    files: fakeFiles(),
    store: new TrustStore("/state", storeIo),
    ops: fakeOps(),
    audit: null,
    fetch: () => Promise.reject(new Error("not used by gitBundle")),
    now: () => T0,
    random: () => "r",
    mintIdentity: () => Promise.reject(new Error("not used by gitBundle")),
    readStdin: () => Promise.resolve(""),
    restart: () => Promise.resolve(EXIT.OK),
    serve: () => Promise.resolve(EXIT.OK),
    unserve: () => EXIT.OK,
    clearNotifications: () => Promise.resolve(),
  };
}

describe("crewAddDeps().gitBundle, against a real repo", () => {
  test("bundles HEAD when the commit given is still HEAD, and refuses when it has moved", async () => {
    const root = mkdtempSync(join(tmpdir(), "collie-gitbundle-"));
    try {
      const env = gitEnv();
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      writeFileSync(join(root, "file.txt"), "one\n");
      git("add", "file.txt");
      git("commit", "-q", "-m", "first");
      const first = git("rev-parse", "HEAD").trim();

      writeFileSync(join(root, "file.txt"), "two\n");
      git("add", "file.txt");
      git("commit", "-q", "-m", "second");
      const second = git("rev-parse", "HEAD").trim();

      const staleDeps = minimalCrewDeps(root);
      const staleBundle = await crewAddDeps(staleDeps).gitBundle(first, staleDeps.io);
      expect(staleBundle).toBeNull();

      const freshDeps = minimalCrewDeps(root);
      const encoded = await crewAddDeps(freshDeps).gitBundle(second, freshDeps.io);
      if (encoded === null) {
        throw new Error(`gitBundle returned null; stderr: ${freshDeps.io.stderr.join("\n")}`);
      }
      const bundlePath = join(root, "bundle.out");
      writeFileSync(bundlePath, Buffer.from(encoded, "base64"));
      // `bundle verify` exits 0 (throws on non-zero) — the bundle is well-formed and self-contained.
      expect(() => execFileSync("git", ["-C", root, "bundle", "verify", bundlePath], { env })).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // Field bug: `git bundle verify` refuses outside a repository ("need a repository to verify a
  // bundle"), and `installScript`'s leg runs over `ssh host /bin/sh -s`, whose cwd is the remote
  // user's $HOME — not generally a repo. This pins that a bare `-C`-less verify from a non-repo cwd
  // fails, and that `installScript`'s actual remedy — `git init -q` a scratch repo, then verify with
  // `-C` into it — succeeds against the very same complete bundle.
  test("bundle verify needs a repository; a scratch `git init` under $WORK supplies one", async () => {
    const root = mkdtempSync(join(tmpdir(), "collie-gitbundle-src-"));
    const nonRepoCwd = mkdtempSync(join(tmpdir(), "collie-gitbundle-nonrepo-"));
    try {
      const env = gitEnv();
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" });
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      writeFileSync(join(root, "file.txt"), "one\n");
      git("add", "file.txt");
      git("commit", "-q", "-m", "first");
      const head = git("rev-parse", "HEAD").trim();

      const deps = minimalCrewDeps(root);
      const encoded = await crewAddDeps(deps).gitBundle(head, deps.io);
      if (encoded === null) {
        throw new Error(`gitBundle returned null; stderr: ${deps.io.stderr.join("\n")}`);
      }
      const bundlePath = join(nonRepoCwd, "bundle.part");
      writeFileSync(bundlePath, Buffer.from(encoded, "base64"));

      // Bare verify, run with cwd = a non-repo directory (as the field bug had it): refuses.
      expect(() =>
        execFileSync("git", ["bundle", "verify", bundlePath], { env, cwd: nonRepoCwd }),
      ).toThrow(/need a repository/);

      // installScript's remedy: init an empty scratch repo, verify `-C` into it. Succeeds, because
      // the bundle pushed by `crew add` is complete (bundle of HEAD, no prerequisites).
      const scratch = join(nonRepoCwd, "verify");
      execFileSync("git", ["init", "-q", scratch], { env });
      expect(() =>
        execFileSync("git", ["-C", scratch, "bundle", "verify", bundlePath], { env }),
      ).not.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(nonRepoCwd, { recursive: true, force: true });
    }
  });
});

// The bundle route from a SHALLOW lead, which every Herdr-managed install is (ADR 0006): the lead's
// commit reaches the member without its parent, and a bundle carries no shallow marker. The leg runs
// for real here, with real git and a stand-in `bun` that writes the binary the build would.
describe.skipIf(process.platform === "win32")("installScript from a shallow lead, run for real", () => {
  const BUILT_VERSION = "9.9.9";

  async function shallowLeadFixture() {
    const dir = mkdtempSync(join(tmpdir(), "collie-shallow-lead-"));
    const fakeBin = join(dir, "fakebin");
    mkdirSync(fakeBin);
    writeFileSync(
      join(fakeBin, "bun"),
      `#!/bin/sh\n[ "$*" = "run cli/main.ts build" ] || exit 9\nmkdir -p bin\nprintf '#!/bin/sh\\necho ${BUILT_VERSION}+test\\n' > bin/collie\nchmod +x bin/collie\n`,
    );
    chmodSync(join(fakeBin, "bun"), 0o755);
    const home = join(dir, "home");
    mkdirSync(home);
    const env = { ...gitEnv(), PATH: `${fakeBin}:${process.env.PATH ?? ""}`, HOME: home };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], { env, encoding: "utf8" }).trim();
    const src = join(dir, "src");
    mkdirSync(src);
    git(src, "init", "-q");
    git(src, "config", "user.email", "test@example.com");
    git(src, "config", "user.name", "Test");
    const commit = (n: number) => {
      writeFileSync(join(src, "file.txt"), `${n}\n`);
      git(src, "add", "file.txt");
      git(src, "commit", "-q", "-m", `commit ${n}`);
      return git(src, "rev-parse", "HEAD");
    };
    commit(1);
    // A member that took release 1 and has not fetched since: it never saw commit 2.
    execFileSync("git", ["clone", "-q", src, join(home, "behind")], { env });
    const parent = commit(2);
    // A member that already holds the parent of the lead's commit.
    execFileSync("git", ["clone", "-q", src, join(home, "current")], { env });
    const tip = commit(3);
    // The lead, shallow the way `herdr plugin install` leaves it: commit 3 and nothing behind it.
    const leadRoot = join(dir, "lead");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${src}`, leadRoot], { env });
    const deps = minimalCrewDeps(leadRoot);
    const bundle = await crewAddDeps(deps).gitBundle(tip, deps.io);
    if (bundle === null) throw new Error(`gitBundle returned null; stderr: ${deps.io.stderr.join("\n")}`);

    /** Run the leg against `root`, and check it ends on the lead's commit with the built binary. */
    const install = (root: string) => {
      const out = execFileSync("/bin/sh", ["-s"], {
        input: composeStdin(installScript({ root, commit: tip, version: BUILT_VERSION }), bundle),
        env,
        cwd: home,
        encoding: "utf8",
      });
      expect(out).toContain(`collie-install:version=${BUILT_VERSION}+test`);
      expect(git(root, "rev-parse", "HEAD")).toBe(tip);
    };
    const connected = (root: string) => {
      try {
        git(root, "fsck", "--connectivity-only");
        return true;
      } catch {
        return false;
      }
    };
    const shallowFile = (root: string) => {
      const path = join(root, ".git", "shallow");
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    };
    const cleanup = () => rmSync(dir, { recursive: true, force: true });
    return { home, git, parent, tip, install, connected, shallowFile, cleanup };
  }

  test("a member that lacks the parent takes the commit, and records it as a shallow boundary", async () => {
    const lead = await shallowLeadFixture();
    try {
      const root = join(lead.home, "behind");
      lead.install(root);
      expect(lead.connected(root)).toBe(true);
      expect(lead.shallowFile(root)).toBe(`${lead.tip}\n`);
    } finally {
      lead.cleanup();
    }
  });

  test("a member that has the parent fetches as before, and its history is not cut", async () => {
    const lead = await shallowLeadFixture();
    try {
      const root = join(lead.home, "current");
      lead.install(root);
      expect(lead.git(root, "rev-parse", "HEAD^")).toBe(lead.parent);
      expect(lead.shallowFile(root)).toBeNull();
    } finally {
      lead.cleanup();
    }
  });

  test("a fresh install from the bundle is a connected checkout and repairs a temp-bundle origin", async () => {
    const lead = await shallowLeadFixture();
    try {
      const root = join(lead.home, ".collie");
      lead.install(root);
      expect(lead.connected(root)).toBe(true);
      expect(lead.shallowFile(root)).toBe(`${lead.tip}\n`);
      expect(lead.git(root, "remote", "get-url", "origin")).toBe("https://github.com/AltanS/collie.git");

      const behind = join(lead.home, "behind");
      lead.git(behind, "remote", "set-url", "origin", "/var/folders/4f/x/T//collie-add.frYLZF/bundle");
      lead.install(behind);
      expect(lead.git(behind, "remote", "get-url", "origin")).toBe("https://github.com/AltanS/collie.git");

      const current = join(lead.home, "current");
      lead.git(current, "remote", "set-url", "origin", "git@example.com:pat/collie.git");
      lead.install(current);
      expect(lead.git(current, "remote", "get-url", "origin")).toBe("git@example.com:pat/collie.git");
    } finally {
      lead.cleanup();
    }
  });
});

// ── A member with the Herdr core and no Herdr TUI (M84/03) ───────────────────
// `hc` and no `herdr`: the shape `hc machine add --install` leaves. The precondition takes either,
// the config dir comes from the binary install's own rule, and the member's `_mux-probe` names the
// core. A host WITH `herdr` reads exactly as it did — the defaults above carry no `hc`.

describe("a member with the Herdr core and no Herdr TUI", () => {
  const HC = `${REMOTE_HOME}/.local/bin/hc`;
  const OWN_CONFIG = `${REMOTE_HOME}/.config/collie`;
  const coreOnly = (over: Partial<Record<ProbeField, string>> = {}): string =>
    probeOut({
      herdr: "",
      hc: HC,
      hcversion: "hc 0.1.14",
      hccore: "live",
      configdir: OWN_CONFIG,
      configsource: "default",
      // A member never started: nothing named a multiplexer there yet, so leg 3 asks the member.
      envmux: "",
      ...over,
    });

  test("the probe reads hc, and falls back to Collie's own config dir only where herdr is absent", () => {
    const probe = probeScript({ path: null, port: 8787 });
    expect(probe).toContain('HC=$(collie_tool hc) || HC=""');
    expect(probe).toContain('say hc "$HC"');
    expect(probe).toContain('say hcversion "$HCVERSION"');
    expect(probe).toContain('say hccore "$HCCORE"');
    // The socket file decides, as `defaultHcSocket` places it. `hc server status` STARTS a stopped
    // core on Linux, so the probe never runs it.
    expect(probe).toContain('if [ -e "$HCSOCK" ]; then HCCORE=live; else HCCORE=down; fi');
    expect(probe).toContain('elif [ -n "${XDG_RUNTIME_DIR:-}" ]; then HCSOCK="$XDG_RUNTIME_DIR/herdr-core/$_hs.sock"');
    expect(probe).not.toContain("server status");
    expect(probe).toContain('say configsource "$CFGSOURCE"');
    // Herdr is asked first; the binary install's rule answers only on a host with no `herdr`.
    const asked = probe.indexOf('if [ -n "$HERDR" ]; then\n  CFG=$("$HERDR" plugin config-dir');
    const fallback = probe.indexOf('elif [ -n "$HC" ]; then\n  CFGSOURCE=default');
    expect(asked).toBeGreaterThan(-1);
    expect(fallback).toBeGreaterThan(asked);
    // `resolveConfigDir`'s chain with no Herdr answer: the injected dir, Herdr's conventional dir
    // when it holds a `.env`, then `~/.config/collie`.
    expect(probe).toContain('if [ -n "${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then CFG=$HERDR_PLUGIN_CONFIG_DIR');
    expect(probe).toContain('elif [ -f "$HOME/.config/herdr/plugins/config/herdr.collie/.env" ]');
    expect(probe).toContain('else CFG="$HOME/.config/collie"; fi');
  });

  test("parseProbe reads the three hc facts and the config source", () => {
    const probe = parseProbe(coreOnly())!;
    expect([probe.hc, probe.hcversion, probe.hccore, probe.configsource]).toEqual([HC, "hc 0.1.14", "live", "default"]);
    const bare = parseProbe("collie-probe:probe=ok")!;
    expect([bare.hc, bare.hcversion, bare.hccore, bare.configsource]).toEqual(["", "", "", ""]);
  });

  test("the hc fact names the version and whether a core answered", () => {
    expect(hcFact({ hc: HC, hcversion: "hc 0.1.14", hccore: "live" })).toBe(`${HC} (0.1.14, core running)`);
    expect(hcFact({ hc: HC, hcversion: "hc 0.1.14", hccore: "down" })).toBe(`${HC} (0.1.14, core not running)`);
    expect(hcFact({ hc: HC, hcversion: "", hccore: "down" })).toBe(`${HC} (version not reported, core not running)`);
  });

  test("an hc-only host passes, takes Collie's own config dir, and joins on herdr-core", async () => {
    const h = harness({
      answers: { probe: { stdout: coreOnly() }, "mux-probe": { stdout: muxProbeOut(["herdr-core"]) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    const said = text(h.io);
    expect(said).not.toContain("no herdr and no hc");
    // No `herdr plugin link` hint: there is no Herdr TUI there to register with.
    expect(said).not.toContain("herdr plugin link");
    expect(said).toMatch(new RegExp(`hc +${HC} \\(0\\.1\\.14, core running\\)`));
    expect(said).toMatch(new RegExp(`config +${OWN_CONFIG} \\(Collie's own, no herdr there\\)`));
    expect(said).toContain("mux        herdr-core (the only one running there)");
    // The bind goes into the dir the member's bridge reads, and no mux name is written for it.
    const configure = h.calls.find((c) => c.leg === "configure")!.script;
    expect(configure).toContain(`CFG='${OWN_CONFIG}'`);
    expect(configure).not.toContain("COLLIE_MUX");
    expect(said).toContain('"nas" is a member of "the herd" and answered at 100.64.10.9:8787, and runs on herdr-core');
    expect(h.calls.map((c) => c.leg)).toEqual(["probe", "install", "mux-probe", "configure", "membership", "enroll"]);
  });

  test("the same host from a binary lead takes the release route and joins on herdr-core", async () => {
    const h = releaseHarness({
      answers: { probe: { stdout: coreOnly() }, "mux-probe": { stdout: muxProbeOut(["herdr-core"]) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    expect(h.bundles).toBe(0);
    expect(text(h.io)).toContain("and runs on herdr-core");
  });

  test("a stopped core is a fact, not a stop: leg 3's caveat says the member starts once one runs", async () => {
    const h = harness({
      answers: { probe: { stdout: coreOnly({ hccore: "down" }) }, "mux-probe": { stdout: muxProbeOut([]) } },
    });
    expect(await run(h)).toBe(EXIT.OK);
    const said = text(h.io);
    expect(said).toMatch(new RegExp(`hc +${HC} \\(0\\.1\\.14, core not running\\)`));
    expect(said).toContain("warn: no multiplexer is running on nas.example.");
    // No multiplexer runs there, so the last line names none.
    expect(said).toContain('"nas" is a member of "the herd" and answered at 100.64.10.9:8787');
    expect(said).not.toContain("runs on");
  });

  test("a host with no herdr and no hc is refused with one line naming both", async () => {
    const h = harness({ answers: { probe: { stdout: probeOut({ herdr: "", configdir: "", configsource: "" }) } } });
    expect(await run(h)).toBe(EXIT.FAIL);
    expect(h.io.stderr).toContain(
      "error: no herdr and no hc on nas.example — Collie reads a Herdr. Install Herdr or the Herdr core there first.",
    );
    expect(text(h.io)).toContain("discussion #67");
    expect(h.calls).toHaveLength(1);
  });

  test("a herdr host prints no hc fact and no config source, as before", async () => {
    const h = harness();
    expect(await run(h)).toBe(EXIT.OK);
    const said = text(h.io);
    expect(said).not.toMatch(/^\s*\S*\s*hc\s/m);
    expect(said).not.toContain("Collie's own");
    expect(said).toMatch(/config +\/home\/pat\/\.config\/herdr\/plugins\/config\/herdr\.collie$/m);
  });

  test("a host with both prints both facts and asks Herdr for the config dir", async () => {
    const h = harness({ answers: { probe: { stdout: probeOut({ hc: HC, hcversion: "hc 0.1.14", hccore: "live" }) } } });
    expect(await run(h)).toBe(EXIT.OK);
    const said = text(h.io);
    expect(said).toMatch(/herdr +\/usr\/local\/bin\/herdr/);
    expect(said).toMatch(new RegExp(`hc +${HC} \\(0\\.1\\.14, core running\\)`));
    expect(said).not.toContain("Collie's own");
  });

  // The script itself, run by `sh` against a scratch `$HOME` with a stand-in `hc`. Read-only like
  // every probe, and it reaches no network: the stand-in answers `--version` and fails on anything
  // else, so a probe that asked it to start or report a core would show up as a missing fact.
  const herdrOnThisBox = ["/usr/local/bin/herdr", "/opt/homebrew/bin/herdr", "/usr/bin/herdr", "/bin/herdr"].some((p) =>
    existsSync(p),
  );
  test.skipIf(process.platform === "win32" || herdrOnThisBox)(
    "the real probe on an hc-only home reports the core and Collie's own config dir",
    () => {
      const home = mkdtempSync(join(tmpdir(), "collie-hc-probe-"));
      try {
        mkdirSync(join(home, ".local", "bin"), { recursive: true });
        const stub = join(home, ".local", "bin", "hc");
        writeFileSync(
          stub,
          [
            "#!/bin/sh",
            'case "$1" in',
            '  --version) echo "hc 0.1.14" ;;',
            '  *) echo "unexpected: hc $*" >&2; exit 2 ;;',
            "esac",
            "",
          ].join("\n"),
        );
        chmodSync(stub, 0o755);
        const probe = (): ReturnType<typeof parseProbe> =>
          parseProbe(
            execFileSync("/bin/sh", ["-s"], {
              input: probeScript({ path: null, port: 8787 }),
              env: {
                HOME: home,
                PATH: `${join(home, ".local", "bin")}:/usr/bin:/bin`,
                XDG_RUNTIME_DIR: join(home, "run"),
              },
              encoding: "utf8",
            }),
          );
        const down = probe()!;
        expect([down.herdr, down.hc, down.hcversion, down.hccore]).toEqual(["", stub, "hc 0.1.14", "down"]);
        expect([down.configdir, down.configsource]).toEqual([join(home, ".config", "collie"), "default"]);
        // The core's socket where `hc` dials: `$XDG_RUNTIME_DIR/herdr-core/default.sock`.
        mkdirSync(join(home, "run", "herdr-core"), { recursive: true });
        writeFileSync(join(home, "run", "herdr-core", "default.sock"), "");
        // A `.env` in Herdr's conventional dir wins over Collie's own, as `resolveConfigDir` has it.
        const conventional = join(home, ".config", "herdr", "plugins", "config", "herdr.collie");
        mkdirSync(conventional, { recursive: true });
        writeFileSync(join(conventional, ".env"), "COLLIE_MUX=herdr-core\n");
        const live = probe()!;
        expect(live.hccore).toBe("live");
        expect([live.configdir, live.envmux]).toEqual([conventional, "herdr-core"]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

// A checkout at `~/.collie` shares its folder with the machine config `~/.collie/config.toml`.
// That file is untracked, and `checkout --detach` keeps it, so it is no reason to refuse the member.
describe.skipIf(process.platform === "win32")("the probe's dirty check, run for real", () => {
  function memberCheckout() {
    const home = mkdtempSync(join(tmpdir(), "collie-probe-dirty-"));
    const root = join(home, ".collie");
    mkdirSync(root);
    const env = { ...gitEnv(), HOME: home };
    const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { env, encoding: "utf8" });
    git("init", "-q");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(root, "herdr-plugin.toml"), 'id = "herdr.collie"\n');
    git("add", "herdr-plugin.toml");
    git("commit", "-q", "-m", "init");
    const probe = () => {
      const out = execFileSync("/bin/sh", ["-s"], {
        input: probeScript({ path: null, port: 8787 }),
        env,
        cwd: home,
        encoding: "utf8",
      });
      const parsed = parseProbe(out);
      if (parsed === null) throw new Error(`no probe answer in:\n${out}`);
      return parsed;
    };
    return { home, root, probe, cleanup: () => rmSync(home, { recursive: true, force: true }) };
  }

  test("an untracked machine config in the checkout does not make it dirty", () => {
    const m = memberCheckout();
    try {
      writeFileSync(join(m.root, "config.toml"), "[bridge]\nwalky_pair_limit = 20\n");
      const p = m.probe();
      expect(p.checkout).toBe(m.root);
      expect([p.dirty, p.dirtyfiles]).toEqual(["no", ""]);
    } finally {
      m.cleanup();
    }
  });

  test("a change to a tracked file still makes it dirty", () => {
    const m = memberCheckout();
    try {
      writeFileSync(join(m.root, "herdr-plugin.toml"), 'id = "herdr.collie"\n# edited\n');
      const p = m.probe();
      expect(p.dirty).toBe("yes");
      expect(p.dirtyfiles).toContain("herdr-plugin.toml");
    } finally {
      m.cleanup();
    }
  });
});
